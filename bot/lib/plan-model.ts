import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as z from "zod/v4";
import { ClaudeLimitError, isClaudeLimit } from "./claude-limit";
import { isRoomRoute } from "./department";

/**
 * Model riêng cho từng subagent, cấu hình ở `bot/subagents/<id>/model.dev.local.json`.
 * Thiếu file hoặc `enabled: false` thì subagent dùng model Cursor như cũ.
 *
 * - `claude-plan`: gọi `claude -p` đã đăng nhập bằng gói Claude, trừ quota gói.
 * - `codex-plan`: gọi `codex exec` đã đăng nhập bằng ChatGPT, trừ quota gói.
 * - `openai-api`: endpoint Chat Completions với API key, tính tiền theo token.
 */

const subagentsDir = new URL("../subagents/", import.meta.url);
const CONFIG_NAME = "model.dev.local.json";
const AGENT_ID = /^[a-z][a-z0-9-]*$/;

const endpointSchema = z.url().refine((value) => {
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  return (url.protocol === "https:" || (loopback && url.protocol === "http:"))
    && !url.username && !url.password && !url.search && !url.hash;
});
const modelSchema = z.string().trim().min(1);

const configSchema = z.discriminatedUnion("provider", [
  z.strictObject({ enabled: z.literal(true).optional(), provider: z.literal("claude-plan"), model: modelSchema }),
  z.strictObject({ enabled: z.literal(true).optional(), provider: z.literal("codex-plan"), model: modelSchema.optional() }),
  z.strictObject({
    enabled: z.literal(true).optional(),
    provider: z.literal("openai-api"),
    endpoint: endpointSchema,
    model: modelSchema,
    apiKey: z.string().trim().min(1),
  }),
]);
export type PlanModelConfig = z.infer<typeof configSchema>;

/** Dạng cũ của classify: không có `provider`, luôn là API tương thích OpenAI. */
const legacySchema = z.strictObject({
  enabled: z.literal(true),
  endpoint: endpointSchema,
  model: modelSchema,
  apiKey: z.string().trim().min(1),
});

export function planModelFile(agent: string): URL {
  if (!AGENT_ID.test(agent)) throw new Error(`Tên agent không hợp lệ: ${agent}`);
  return new URL(`${agent}/${CONFIG_NAME}`, subagentsDir);
}

export function loadPlanModel(agent: string, file = planModelFile(agent)): PlanModelConfig | undefined {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`Không đọc được ${CONFIG_NAME} của ${agent}.`);
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error(`${CONFIG_NAME} của ${agent} phải là JSON hợp lệ.`);
  }
  if (z.object({ enabled: z.literal(false) }).safeParse(value).success) return undefined;
  const legacy = legacySchema.safeParse(value);
  if (legacy.success) return { ...legacy.data, provider: "openai-api" };
  const config = configSchema.safeParse(value);
  if (!config.success) {
    throw new Error(`Kiểm tra ${CONFIG_NAME} của ${agent}: provider là claude-plan, codex-plan hoặc openai-api, kèm model (openai-api cần thêm endpoint và apiKey).`);
  }
  return config.data;
}

/** Nhãn ngắn cho trace, không chứa key. */
export function planModelLabel(config: PlanModelConfig): string {
  return `${config.provider}:${config.model ?? "default"}`;
}

function agentInstructions(agent: string): string {
  const file = new URL(`${agent}/instructions.md`, subagentsDir);
  if (!existsSync(file)) throw new Error(`Không thấy instructions.md của ${agent}.`);
  return readFileSync(file, "utf8");
}

/** Bỏ biến có thể đẩy CLI sang tính tiền API hoặc sang host khác. */
function planEnv(drop: RegExp): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!drop.test(key)) env[key] = value;
  }
  return env;
}

type CliRun = { command: string; args: string[]; input: string; cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number };

export async function runCli({ command, args, input, cwd, env, timeoutMs }: CliRun): Promise<string> {
  return await new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    child.on("error", (error) => {
      clearTimeout(timer);
      const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
      reject(new Error(missing ? `Không tìm thấy lệnh ${command} trên PATH.` : `Không chạy được ${command}.`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error(`${command} quá ${timeoutMs} ms.`));
      if (code !== 0) {
        const said = resultText(stdout);
        if (said && isClaudeLimit(said)) return reject(new ClaudeLimitError(said));
        const detail = (stderr.trim() || said || stdout.trim()).split("\n").slice(-3).join(" ").slice(0, 300);
        return reject(new Error(`${command} thoát mã ${code}${detail ? `: ${detail}` : ""}.`));
      }
      resolve(stdout);
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
  });
}

const claudeResultSchema = z.object({ is_error: z.boolean(), result: z.string() });

/** Câu lỗi trong JSON của `claude -p`: khi hỏng, CLI ghi nó ở stdout chứ không ở stderr. */
function resultText(stdout: string): string | undefined {
  try {
    return claudeResultSchema.safeParse(JSON.parse(stdout)).data?.result;
  } catch {
    return undefined;
  }
}

async function requestClaude(model: string, system: string, request: string, cwd: string, timeoutMs: number): Promise<string> {
  const stdout = await runCli({
    command: "claude",
    args: [
      "-p",
      "--model", model,
      "--system-prompt", system,
      "--tools", "",
      "--setting-sources", "",
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--no-session-persistence",
      "--output-format", "json",
    ],
    input: request,
    cwd,
    env: planEnv(/^(ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDECODE$)/),
    timeoutMs,
  });
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error("claude không trả JSON.");
  }
  const result = claudeResultSchema.safeParse(parsed);
  if (!result.success) throw new Error("claude trả JSON thiếu result.");
  if (result.data.is_error && isClaudeLimit(result.data.result)) throw new ClaudeLimitError(result.data.result);
  if (result.data.is_error) throw new Error(`claude báo lỗi: ${result.data.result.slice(0, 300)}`);
  return result.data.result;
}

async function requestCodex(model: string | undefined, system: string, request: string, cwd: string, timeoutMs: number): Promise<string> {
  const out = join(cwd, "last-message.txt");
  await runCli({
    command: "codex",
    args: [
      "exec",
      ...(model ? ["-m", model] : []),
      "-s", "read-only",
      "--skip-git-repo-check",
      "--ephemeral",
      "-C", cwd,
      "-o", out,
      "-",
    ],
    input: `${system}\n\n---\n\n${request}`,
    cwd,
    env: planEnv(/^OPENAI_/),
    timeoutMs,
  });
  try {
    return await readFile(out, "utf8");
  } catch {
    throw new Error("codex không ghi câu trả lời cuối.");
  }
}

const chatResponseSchema = z.object({
  choices: z.tuple([z.object({ message: z.object({ content: z.string() }) })]).rest(z.unknown()),
});

async function requestOpenAi(config: Extract<PlanModelConfig, { provider: "openai-api" }>, system: string, request: string, timeoutMs: number): Promise<string> {
  let response: Response;
  try {
    response = await fetch(config.endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { authorization: `Bearer ${config.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: config.model,
        messages: [{ role: "system", content: system }, { role: "user", content: request }],
      }),
    });
  } catch {
    throw new Error("Không kết nối được endpoint hoặc đã quá thời gian chờ.");
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`Endpoint trả HTTP ${response.status}.`);
  }
  const data = chatResponseSchema.safeParse(await response.json().catch(() => undefined));
  const text = data.success ? data.data.choices[0].message.content : "";
  if (text.includes(config.apiKey)) throw new Error("Câu trả lời chứa apiKey.");
  return text;
}

/** Kiểm tra định dạng riêng theo agent. Agent không có ở đây được trả nguyên văn. */
const OUTPUT_CHECKS: Record<string, (text: string) => void> = {
  classify(text) {
    const lines = text.split(/\r?\n/);
    const route = lines[0]?.match(/^route: (\S+)$/)?.[1];
    if (route === undefined || !isRoomRoute(route) || lines.length !== 5
      || !/^title: \S/.test(lines[1]) || !/^ask: \S/.test(lines[2])
      || !/^known: \S/.test(lines[3]) || !/^missing: \S/.test(lines[4])) {
      throw new Error(`Model classify trả kết quả sai định dạng năm dòng: ${JSON.stringify(text.slice(0, 160))}`);
    }
  },
};

export const DEFAULT_PLAN_TIMEOUT_MS = 120_000;

export async function requestPlanModel(
  agent: string,
  config: PlanModelConfig,
  request: string,
  timeoutMs = DEFAULT_PLAN_TIMEOUT_MS,
): Promise<string> {
  return requestModelWith(agent, config, agentInstructions(agent), request, timeoutMs);
}

/**
 * Same transport as `requestPlanModel`, with the system prompt given by the
 * caller. For host code that is not a subagent (`bot/lib/` steps such as
 * triage). `label` names the caller in logs and picks the output check.
 */
export async function requestModelWith(
  label: string,
  config: PlanModelConfig,
  system: string,
  request: string,
  timeoutMs = DEFAULT_PLAN_TIMEOUT_MS,
): Promise<string> {
  const agent = label;
  let text: string;
  if (config.provider === "openai-api") {
    text = await requestOpenAi(config, system, request, timeoutMs);
  } else {
    // Thư mục trống để CLI không nạp CLAUDE.md/AGENTS.md hay repo của dự án.
    const cwd = await mkdtemp(join(tmpdir(), `product-ops-${agent}-`));
    try {
      text = config.provider === "claude-plan"
        ? await requestClaude(config.model, system, request, cwd, timeoutMs)
        : await requestCodex(config.model, system, request, cwd, timeoutMs);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }
  text = text.trim();
  if (text === "") throw new Error(`Model của ${agent} trả rỗng.`);
  OUTPUT_CHECKS[agent]?.(text);
  return text;
}
