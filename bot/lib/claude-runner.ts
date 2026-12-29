import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { agentSpec, claudeOnly, GATEWAY, loadClaudeRuntime, type ClaudeRuntime, type RoleSpec } from "./claude-models";
import { afterReport, withListener, withReport } from "./claude-handoff";
import { isClaudeLimit } from "./claude-limit";
import { ClaudeMcpHost, type HostTool } from "./claude-mcp-host";
import { ClaudeStream, mcpToolName, type ClaudeEvent, type ClaudeUsage, type RunnerUpdate } from "./claude-stream";

/**
 * Runner Claude thay `CursorSdkRunner` của SDK. Mọi lượt (DM, web, listener, lịch, API, `run`, `eval`)
 * đi qua `runTurn`, nên thay ở đây thì không còn lượt nào gọi Cursor.
 * `scripts/patch-claude-runner.mjs` nối nó vào SDK.
 */
type TurnRequest = {
  sessionId: string;
  workspaceDir: string;
  runnerStateDir: string;
  prompt: string;
  isFirstTurn: boolean;
  images?: { data: string; mimeType: string }[];
  instructions?: string;
  customTools: Record<string, HostTool>;
  subagents: { name: string; description: string; prompt: string }[];
  onUpdate(update: RunnerUpdate): void | Promise<void>;
  onRequestId?(requestId: string): void | Promise<void>;
  signal?: AbortSignal;
};
type TurnOutcome = {
  status: "finished" | "error" | "cancelled";
  result?: string;
  errorMessage?: string;
  errorCode?: string;
  cancellationReason?: "signal";
  usage?: ClaudeUsage;
};
type Options = { logger?: (line: string) => void; command?: string; cwd?: string; maxTurns?: number };

/** `PRODUCT_OPS_MAX_TURNS`: số lượt phòng chính chạy cùng lúc, mặc định 3. */
const maxTurns = (): number => {
  const value = Number(process.env.PRODUCT_OPS_MAX_TURNS);
  return Number.isInteger(value) && value >= 1 ? value : 3;
};

const SKILLS_URL = new URL("../skills/", import.meta.url);
const BUILTIN_AGENTS = ["claude", "claude-code-guide", "Explore", "general-purpose", "Plan", "statusline-setup", "web-fetch"];
const GIT_READ = ["log", "show", "diff", "blame", "grep", "tag", "branch", "describe", "merge-base", "rev-parse", "ls-tree", "ls-files", "status"];
const SHELL_RULES = [
  ...GIT_READ.flatMap((name) => [`Bash(git ${name} *)`, `Bash(git -C * ${name} *)`]),
  ...["cd", "echo", "printf", "base64", "jq", "head", "tail", "wc", "sort", "uniq", "grep"].map((name) => `Bash(${name} *)`),
];
const ANNOUNCE_WAIT_MS = 5_000;
const KILL_AFTER_MS = 5_000;
const CARRY_CHARS = 12_000;

/** `undefined` khi đã hết hạn chỉ dùng Claude: SDK dựng runner Cursor như cũ. */
export function claudeRunnerInWindow(options: Options = {}): ClaudeRunner | undefined {
  if (!claudeOnly()) return undefined;
  options.logger?.(`[claude] mọi lượt chạy bằng Claude tới ${loadClaudeRuntime().until}; không gọi Cursor`);
  return new ClaudeRunner(options);
}

export class ClaudeRunner {
  private readonly host = new ClaudeMcpHost();
  private readonly children = new Set<ChildProcess>();
  private readonly waiting: (() => void)[] = [];
  private running = 0;

  constructor(private readonly options: Options = {}) {}

  /** Nhiều tin tới cùng lúc thì xếp hàng: mỗi lượt là một tiến trình Claude và ăn chung một hạn mức. */
  async runTurn(request: TurnRequest): Promise<TurnOutcome> {
    if (!(await this.enter(request.signal))) return { status: "cancelled", cancellationReason: "signal" };
    try {
      return await this.runNow(request);
    } finally {
      this.running -= 1;
      this.waiting.shift()?.();
    }
  }

  private async enter(signal?: AbortSignal): Promise<boolean> {
    const max = this.options.maxTurns ?? maxTurns();
    while (this.running >= max) {
      if (signal?.aborted) return false;
      await new Promise<void>((resolve) => {
        const go = () => {
          signal?.removeEventListener("abort", stop);
          resolve();
        };
        const stop = () => {
          const at = this.waiting.indexOf(go);
          if (at >= 0) this.waiting.splice(at, 1);
          resolve();
        };
        signal?.addEventListener("abort", stop, { once: true });
        this.waiting.push(go);
      });
    }
    this.running += 1;
    return true;
  }

  private async runNow(request: TurnRequest): Promise<TurnOutcome> {
    const saved = request.isFirstTurn ? undefined : await readSession(request);
    if (saved !== undefined) {
      const resumed = await this.attempt(request, saved, true);
      if (!resumed.missing) return resumed.outcome;
      this.options.logger?.(`[claude] ${request.sessionId}: không còn phiên Claude ${saved}, mở phiên mới`);
    }
    return (await this.attempt(request, randomUUID(), false)).outcome;
  }

  async dispose(): Promise<void> {
    for (const child of this.children) child.kill("SIGTERM");
    await this.host.dispose();
  }

  private async attempt(request: TurnRequest, claudeSession: string, resume: boolean): Promise<{ outcome: TurnOutcome; missing?: boolean }> {
    if (request.signal?.aborted) return { outcome: { status: "cancelled", cancellationReason: "signal" } };
    const runtime = loadClaudeRuntime();
    const announcer = new Announcer();
    const stream = new ClaudeStream();
    const turn = await this.host.open({
      sessionId: request.sessionId,
      roles: roleTools(runtime, request),
      announced: (callId) => announcer.wait(callId),
      handoff: (agent, prompt) => {
        const reported = withReport(agent, prompt, stream.reports);
        return withListener(agent, reported ?? prompt, request.prompt) ?? reported;
      },
      reported: afterReport,
    });
    const dir = await mkdtemp(path.join(tmpdir(), "product-ops-claude-"));
    try {
      const agents = path.join(dir, "agents.json");
      const mcp = path.join(dir, "mcp.json");
      const settings = path.join(dir, "settings.json");
      await writeFile(agents, JSON.stringify(await agentDefinitions(runtime, request, turn.servers)), { mode: 0o600 });
      await writeFile(mcp, JSON.stringify({ mcpServers: turn.servers(GATEWAY) }), { mode: 0o600 });
      await writeFile(settings, JSON.stringify(turn.settings), { mode: 0o600 });
      const cwd = this.options.cwd ?? path.join(homedir(), ".product-ops", "claude-room");
      await mkdir(cwd, { recursive: true });
      const args = [
        ...claudeArgs(runtime, request, await systemPrompt(runtime, request)),
        "--agents", agents,
        "--mcp-config", mcp,
        "--settings", settings,
        ...(resume ? ["--resume", claudeSession] : ["--session-id", claudeSession]),
      ];
      // Đường dẫn riêng của phiên nằm ở tin đầu, không ở system prompt, để các phiên dùng chung cache prompt.
      const journal = `Journal của phiên này: ${path.join(request.workspaceDir, "memory/journal.jsonl")}`;
      const prompt = resume ? request.prompt : `${journal}\n\n${request.isFirstTurn ? request.prompt : await withPriorTalk(request)}`;
      const child = spawn(this.options.command ?? "claude", args, { cwd, env: childEnv(process.env), stdio: ["pipe", "pipe", "pipe"] });
      this.children.add(child);
      const exit = await this.follow(child, request, prompt, async (event) => {
        if (event.type === "system" && event.subtype === "init") {
          await saveSession(request, claudeSession);
          await request.onRequestId?.(`claude:${claudeSession}`);
        }
        for (const update of stream.read(event)) {
          await request.onUpdate(update);
          announcer.note(update);
        }
      }).finally(() => this.children.delete(child));

      if (request.signal?.aborted) return { outcome: { status: "cancelled", cancellationReason: "signal", usage: stream.result?.usage } };
      const result = stream.result;
      if (result?.ok) return { outcome: { status: "finished", result: result.text, usage: result.usage } };
      const detail = result?.text ?? exit;
      if (resume && /no conversation found/i.test(`${detail} ${exit}`)) return { outcome: failed(detail), missing: true };
      return { outcome: { ...failed(detail), usage: result?.usage } };
    } finally {
      announcer.close();
      turn.close();
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Gửi tin, đọc từng event đúng thứ tự, chờ tiến trình thoát. Trả lý do thoát để báo lỗi. */
  private async follow(child: ChildProcess, request: TurnRequest, prompt: string, onEvent: (event: ClaudeEvent) => Promise<void>): Promise<string> {
    let stderr = "";
    let spawnError: Error | undefined;
    child.stderr!.setEncoding("utf8").on("data", (chunk: string) => (stderr = (stderr + chunk).slice(-4_000)));
    const closed = new Promise<number | null>((resolve) => {
      child.once("error", (error) => {
        spawnError = error;
        resolve(null);
      });
      child.once("close", resolve);
    });
    let force: NodeJS.Timeout | undefined;
    const stop = () => {
      child.kill("SIGTERM");
      force = setTimeout(() => child.kill("SIGKILL"), KILL_AFTER_MS);
    };
    request.signal?.addEventListener("abort", stop, { once: true });
    try {
      child.stdin!.on("error", () => undefined);
      const images = (request.images ?? []).map((image) => ({ type: "image", source: { type: "base64", media_type: image.mimeType, data: image.data } }));
      child.stdin!.end(`${JSON.stringify({ type: "user", message: { role: "user", content: [...images, { type: "text", text: prompt }] } })}\n`);
      for await (const line of createInterface({ input: child.stdout! })) {
        if (!line.startsWith("{")) continue;
        await onEvent(JSON.parse(line) as ClaudeEvent);
      }
      const code = await closed;
      if ((spawnError as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return "không thấy lệnh claude trên máy này";
      return spawnError?.message ?? (stderr.trim().split("\n").slice(-3).join(" ") || `claude thoát mã ${code}`);
    } finally {
      clearTimeout(force);
      request.signal?.removeEventListener("abort", stop);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    }
  }
}

/** Lỗi luôn nói rõ là của Claude, để không nhầm với hạn mức Cursor. */
function failed(detail: string): TurnOutcome {
  if (isClaudeLimit(detail)) {
    return { status: "error", errorCode: "claude_limit", errorMessage: `Gói Claude hết hạn mức: ${detail}` };
  }
  if (/\/login|authenticat|invalid api key|oauth/i.test(detail)) {
    return { status: "error", errorCode: "claude_auth", errorMessage: `Claude CLI cần đăng nhập lại (chạy claude rồi /login): ${detail}` };
  }
  return { status: "error", errorCode: "claude_error", errorMessage: `Claude lỗi: ${detail}` };
}

/** Lời gọi MCP và dòng stream đi hai đường: tool chỉ chạy sau khi event của lời gọi đó đã ghi. */
class Announcer {
  private readonly seen = new Set<string>();
  private readonly waiting = new Map<string, () => void>();

  note(update: RunnerUpdate): void {
    const inner = update.type === "tool-call-delta" ? (update.taskUpdate as RunnerUpdate) : update;
    if (inner.type !== "tool-call-started") return;
    this.seen.add(String(inner.callId));
    this.waiting.get(String(inner.callId))?.();
  }

  async wait(callId: string): Promise<void> {
    if (this.seen.has(callId)) return;
    let timer: NodeJS.Timeout | undefined;
    await new Promise<void>((resolve) => {
      this.waiting.set(callId, resolve);
      timer = setTimeout(resolve, ANNOUNCE_WAIT_MS);
    });
    clearTimeout(timer);
    this.waiting.delete(callId);
  }

  close(): void {
    for (const resolve of this.waiting.values()) resolve();
  }
}

// ===== vai, tool, prompt =====

function roleTools(runtime: ClaudeRuntime, request: TurnRequest): Map<string, Record<string, HostTool>> {
  const hidden = new Set(runtime.gateway.hide ?? []);
  const roles = new Map<string, Record<string, HostTool>>();
  roles.set(GATEWAY, Object.fromEntries(Object.entries(request.customTools).filter(([name]) => !hidden.has(name))));
  for (const { name } of request.subagents) {
    const own = (agentSpec(runtime, name).tools ?? []).filter((tool) => request.customTools[tool] !== undefined);
    if (own.length > 0) roles.set(name, Object.fromEntries(own.map((tool) => [tool, request.customTools[tool]!])));
  }
  return roles;
}

const builtins = (spec: RoleSpec) => [...(spec.builtin ?? []), ...(spec.shell ? ["Bash"] : [])];

async function skillText(names: string[] = []): Promise<string> {
  const parts = await Promise.all(names.map(async (name) => {
    const text = await readFile(new URL(`${name}.md`, SKILLS_URL), "utf8");
    return `# Skill ${name}\n\n${text.replace(/^---\n[\s\S]*?\n---\n/, "").trim()}`;
  }));
  return parts.join("\n\n");
}

async function agentDefinitions(runtime: ClaudeRuntime, request: TurnRequest, servers: (role: string) => Record<string, unknown>): Promise<Record<string, unknown>> {
  const agents: Record<string, unknown> = {};
  for (const agent of request.subagents) {
    const spec = agentSpec(runtime, agent.name);
    const tools = (spec.tools ?? []).filter((tool) => request.customTools[tool] !== undefined);
    const own = builtins(spec);
    const env = [
      tools.length === 0
        ? "Bạn không có tool product-ops. Chỉ dùng nội dung trong bản giao."
        : `Tool product-ops của bạn: ${tools.map((tool) => `\`${tool}\` gọi bằng \`${mcpToolName(agent.name, tool)}\``).join(", ")}.`,
      own.length === 0 ? "" : `Tool đọc source: ${own.join(", ")}. \`read\`, \`grep\`, \`glob\`, \`shell\` trong prompt là Read, Grep, Glob, Bash. Luôn dùng đường dẫn tuyệt đối.`,
      spec.shell ? "Bash chỉ chạy được lệnh git chỉ đọc (ví dụ `git -C <repo> log …`) và lệnh giải mã như `base64`, `jq`. Lệnh khác bị từ chối." : "",
      "Không có tool nào khác ngoài danh sách này.",
    ].filter(Boolean).join(" ");
    agents[agent.name] = {
      description: agent.description,
      prompt: [agent.prompt.trim(), `## Môi trường chạy\n\n${env}`, await skillText(spec.skills)].filter(Boolean).join("\n\n"),
      model: spec.model,
      ...(spec.effort === undefined ? {} : { effort: spec.effort }),
      tools: [...tools.map((tool) => mcpToolName(agent.name, tool)), ...own],
      ...(tools.length === 0 ? {} : { mcpServers: [servers(agent.name)] }),
    };
  }
  return agents;
}

async function systemPrompt(runtime: ClaudeRuntime, request: TurnRequest): Promise<string> {
  const names = request.subagents.map((agent) => `\`${agent.name}\``).join(", ");
  const env = `## Môi trường chạy

- \`task\` agent X nghĩa là gọi tool Agent với \`subagent_type\` đúng X, \`prompt\` là toàn bộ bản giao. Agent hợp lệ: ${names}. Không dùng agent nào khác.
- Agent con chỉ thấy bản giao, không thấy hội thoại. Đưa đủ nguyên văn vào \`prompt\`.
- Mọi tool của cửa ngõ, kể cả tool kết nối \`meegle\` và \`prd\`, có tên \`${mcpToolName(GATEWAY, "<tên>")}\`, ví dụ \`room\` là \`${mcpToolName(GATEWAY, "room")}\`. Tool không có trong danh sách nghĩa là kết nối đó không dùng được.
- "Đọc skill X" nghĩa là làm theo mục Skill X bên dưới, không cần gọi tool.
- Cửa ngõ không dùng Bash, Grep, Glob. Read chỉ dùng cho journal khi người dùng nhắc việc cũ, theo đường dẫn ở đầu hội thoại.
- Gọi Agent tuần tự, không chạy nền: mỗi lần một lời gọi, chờ kết quả rồi mới quyết bước tiếp. Agent đã trả kết quả thì không gọi lại cho cùng bản giao, trừ lần làm lại khi \`judge\` trả \`retry\`.
- Câu trả lời cuối của bạn là câu người dùng thấy. Khi \`output\`, hoặc agent ở dòng \`agent:\` của tin bench, đã trả thì câu cuối là nguyên văn phần agent đó trả: không lời dẫn, không viết lại, không thêm mục.`;
  return [(request.instructions ?? "").trim(), env, await skillText(runtime.gateway.skills)].filter(Boolean).join("\n\n");
}

export function claudeArgs(runtime: ClaudeRuntime, request: Pick<TurnRequest, "subagents">, system: string): string[] {
  const specs = request.subagents.map((agent) => agentSpec(runtime, agent.name));
  // --tools giới hạn tool có sẵn cho cả agent con, nên phải gồm mọi tool agent con khai báo.
  const shared = [...new Set(["Read", ...specs.flatMap(builtins)])];
  return [
    "-p",
    "--model", runtime.gateway.model,
    ...(runtime.gateway.effort === undefined ? [] : ["--effort", runtime.gateway.effort]),
    "--system-prompt", system,
    "--system-prompt-snapshot", "off",
    "--tools", ["Agent", ...shared].join(","),
    // dontAsk: tool ngoài danh sách bị từ chối, không treo chờ người bấm.
    "--permission-mode", "dontAsk",
    "--allowedTools", [
      "Agent",
      ...shared.filter((tool) => tool !== "Bash"),
      ...(shared.includes("Bash") ? SHELL_RULES : []),
      ...[GATEWAY, ...request.subagents.map((agent) => agent.name)].map((role) => `mcp__po-${role}`),
    ].join(","),
    "--disallowedTools", BUILTIN_AGENTS.map((name) => `Agent(${name})`).join(","),
    "--strict-mcp-config",
    "--setting-sources", "",
    "--disable-slash-commands",
    "--input-format", "stream-json",
    "--output-format", "stream-json",
    "--include-partial-messages",
    "--forward-subagent-text",
    "--verbose",
  ];
}

/** Giữ quota gói Claude (bỏ API key, Bedrock…) và không đưa token của product-ops cho tiến trình có Bash. */
export function childEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (/^(ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDECODE$)/.test(key)) continue;
    if (key !== "CLAUDE_CODE_OAUTH_TOKEN" && /TOKEN|SECRET|API_KEY|PASSWORD/i.test(key)) continue;
    env[key] = value;
  }
  return {
    ...env,
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    // Lượt im lặng lâu thì CLI tự chèn "say in a few words what you're doing", và cửa ngõ viết câu đó vào đầu câu trả lời.
    CLAUDE_CODE_SILENT_TURN_REMINDER_TURNS: "100000",
    CLAUDE_CODE_SILENT_TURN_REMINDER_SECONDS: "86400",
    ENABLE_TOOL_SEARCH: "false",
    MAX_MCP_OUTPUT_TOKENS: "100000",
    MCP_TOOL_TIMEOUT: String(60 * 60_000),
  };
}

// ===== phiên =====

const sessionFile = (request: TurnRequest) => path.join(request.runnerStateDir, "claude", `${request.sessionId}.json`);

async function readSession(request: TurnRequest): Promise<string | undefined> {
  try {
    return (JSON.parse(await readFile(sessionFile(request), "utf8")) as { claudeSession?: string }).claudeSession;
  } catch {
    return undefined;
  }
}

async function saveSession(request: TurnRequest, claudeSession: string): Promise<void> {
  const file = sessionFile(request);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ claudeSession }));
}

/** Hội thoại bắt đầu trên Cursor (hoặc mất phiên Claude): chép các tin gần nhất từ event của phiên. */
async function withPriorTalk(request: TurnRequest): Promise<string> {
  const file = path.join(path.dirname(request.runnerStateDir), "sessions", request.sessionId, "events.ndjson");
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    return request.prompt;
  }
  const talk = priorTalk(raw);
  if (talk === "") return request.prompt;
  return `Phần đầu hội thoại này, chép lại để bạn nắm ngữ cảnh. Đây là lịch sử, không phải yêu cầu mới.\n---\n${talk}\n---\n\nTin mới:\n\n${request.prompt}`;
}

export function priorTalk(raw: string, max = CARRY_CHARS): string {
  const lines: string[] = [];
  for (const line of raw.split("\n")) {
    if (!line.includes('"message.received"') && !line.includes('"turn.completed"')) continue;
    let event: { type?: string; data?: { text?: unknown; result?: unknown } };
    try {
      event = JSON.parse(line) as typeof event;
    } catch {
      continue;
    }
    if (event.type === "message.received" && typeof event.data?.text === "string") lines.push(`Người dùng: ${event.data.text}`);
    if (event.type === "turn.completed" && typeof event.data?.result === "string") lines.push(`Bạn: ${event.data.result}`);
  }
  // Tin cuối là tin của lượt đang chạy.
  if (lines.at(-1)?.startsWith("Người dùng: ")) lines.pop();
  return lines.join("\n\n").slice(-max);
}
