// Đường chạy Claude cho product-ops: cửa ngõ là `claude -p`, agent con khai báo bằng --agents,
// tool product-ops đi qua scripts/claude-mcp.mjs theo từng vai. Dùng quota gói Claude, không dùng Cursor.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const proxy = join(root, "scripts/claude-mcp.mjs");
export const DEFAULT_URL = "http://127.0.0.1:3000/product-ops";
const BUILTIN_AGENTS = ["claude", "claude-code-guide", "Explore", "general-purpose", "Plan", "statusline-setup", "web-fetch"];

export async function loadRuntime() {
  return JSON.parse(await readFile(join(root, "scripts/claude-runtime.json"), "utf8"));
}

const stripFrontmatter = (text) => text.replace(/^---\n[\s\S]*?\n---\n/, "").trim();

async function skills(names = []) {
  const parts = [];
  for (const name of names) {
    parts.push(`# Skill ${name}\n\n${stripFrontmatter(await readFile(join(root, `bot/skills/${name}.md`), "utf8"))}`);
  }
  return parts.join("\n\n");
}

async function description(id) {
  const source = await readFile(join(root, `bot/subagents/${id}/agent.ts`), "utf8");
  const match = source.match(/description:\s*\n?\s*"((?:[^"\\]|\\.)*)"/);
  return match ? JSON.parse(`"${match[1]}"`) : id;
}

/** Câu thêm của agent.ts khi không dùng model riêng; đường Claude tự là model của agent. */
const EXTRA = { classify: "Chỉ gọi tool room. Chỉ trả bản phân loại khi room trả ok." };

const mcpName = (role) => `po-${role}`;
const mcpTool = (role, tool) => `mcp__${mcpName(role)}__${tool}`;

function mcpServer(role, tools, url, run) {
  return { type: "stdio", command: process.execPath, args: [proxy, "--base", url, "--run", run, "--role", role, "--tools", tools.join(",")] };
}

// Meegle: cùng URL và header với bot/mcp-connections/meegle.ts. Token để dạng ${…} cho claude tự mở,
// không nằm trên dòng lệnh. Chỉ mở tool đọc liệt kê ở gateway.meegle.
const MEEGLE_URL = "https://project.larksuite.com/mcp_server/v1";
const meegleTool = (tool) => `mcp__meegle__${tool}`;
const meegleServer = () => ({ type: "http", url: MEEGLE_URL, headers: { "X-Mcp-Token": "${MEEGLE_MCP_TOKEN}" } });

// Kho PRD (rag-be): cùng địa chỉ, header và tool với bot/mcp-connections/prd.ts.
const prdUrl = () => (process.env.PRD_SERVICE_URL || "http://127.0.0.1:8790").replace(/\/+$/, "");
const prdTool = (tool) => `mcp__prd__${tool}`;
const prdServer = () => ({ type: "http", url: `${prdUrl()}/mcp`, headers: { Authorization: "Bearer ${PRD_TOKEN}" } });

/** Lý do kho PRD không dùng được, hoặc undefined khi dùng được. Hỏi trước vì claude bỏ qua MCP server lỗi mà không báo cho model. */
async function prdDown() {
  if (!process.env.PRD_TOKEN) return "thiếu PRD_TOKEN";
  try {
    const response = await fetch(`${prdUrl()}/v1/changes?limit=1`, { headers: { authorization: `Bearer ${process.env.PRD_TOKEN}` }, signal: AbortSignal.timeout(5_000) });
    return response.ok ? undefined : `kho trả HTTP ${response.status}`;
  } catch {
    return "không kết nối được";
  }
}

export async function buildRun({ runtime, url, run }) {
  const ids = Object.keys(runtime.agents);
  const agents = {};
  for (const id of ids) {
    const spec = runtime.agents[id];
    // relay-forward chỉ mở ở phòng chính: đường này chưa bật gửi Lark.
    const tools = (spec.tools ?? []).filter((tool) => tool !== "relay-forward");
    const env = tools.length === 0
      ? "Bạn không có tool product-ops. Chỉ dùng nội dung trong bản giao."
      : `Tool product-ops của bạn có tên \`${mcpTool(id, "<tên>")}\`, ví dụ tool \`${tools[0]}\` là \`${mcpTool(id, tools[0])}\`.`;
    const prompt = [
      (await readFile(join(root, `bot/subagents/${id}/instructions.md`), "utf8")).trim(),
      EXTRA[id] ?? "",
      `## Môi trường chạy\n\n${env} Không có tool nào khác ngoài danh sách được cấp.`,
      await skills(spec.skills),
    ].filter(Boolean).join("\n\n");
    agents[id] = {
      description: await description(id),
      prompt,
      model: spec.model ?? "haiku",
      ...(spec.effort ? { effort: spec.effort } : {}),
      tools: [...tools.map((tool) => mcpTool(id, tool)), ...(spec.builtin ?? [])],
      ...(tools.length ? { mcpServers: [{ [mcpName(id)]: mcpServer(id, tools, url, run) }] } : {}),
    };
  }

  const gateway = runtime.gateway;
  // --tools giới hạn tool builtin cho cả agent con, nên phải gồm mọi builtin agent con khai báo.
  const builtins = [...new Set(ids.flatMap((id) => runtime.agents[id].builtin ?? []))];
  const meegle = process.env.MEEGLE_MCP_TOKEN ? (gateway.meegle ?? []) : [];
  const meegleNote = meegle.length
    ? `- Tool Meegle của cửa ngõ có tên \`${meegleTool("<tên>")}\`, ví dụ \`get_workitem_brief\` là \`${meegleTool("get_workitem_brief")}\`. Chỉ có: ${meegle.map((tool) => `\`${tool}\``).join(", ")}.`
    : "- Đường này không có tool Meegle: thiếu MEEGLE_MCP_TOKEN.";
  const down = await prdDown();
  const prd = down ? [] : (gateway.prd ?? []);
  const prdNote = down
    ? `- Kho PRD không dùng được: ${down}. Không có \`search_requirements\`; làm theo mục Kho không dùng được của skill \`prd-lookup\`.`
    : `- Tool kho PRD của cửa ngõ có tên \`${prdTool("<tên>")}\`, ví dụ \`search_requirements\` là \`${prdTool("search_requirements")}\`.`;
  const system = [
    (await readFile(join(root, "bot/instructions.md"), "utf8")).trim(),
    `## Môi trường chạy

Đây là đường chạy Claude của product-ops.

- \`task\` agent X nghĩa là gọi tool Agent với \`subagent_type\` đúng X, \`prompt\` là toàn bộ bản giao. Agent hợp lệ: ${ids.map((id) => `\`${id}\``).join(", ")}. Không dùng agent nào khác.
- Agent con chỉ thấy bản giao, không thấy hội thoại. Đưa đủ nguyên văn vào \`prompt\`.
- Tool product-ops của cửa ngõ có tên \`${mcpTool("gateway", "<tên>")}\`, ví dụ \`room\` là \`${mcpTool("gateway", "room")}\`.
${meegleNote}
${prdNote}
- Cửa ngõ không dùng shell, read, grep, glob hay sửa file; các tool đó chỉ dành cho agent con được cấp. "Đọc skill X" nghĩa là làm theo mục Skill X bên dưới.
- Đường này chưa bật gửi Lark: không có \`relay-forward\`.
- Gọi Agent tuần tự, không chạy nền: mỗi lần chỉ một lời gọi Agent, chờ agent trả kết quả rồi mới quyết bước tiếp. Agent đã trả kết quả thì không gọi lại cho cùng bản giao, trừ lần làm lại khi \`judge\` trả \`retry\`.
- Tin có dòng đầu \`[product-ops bench]\`: gọi Agent đúng một lần với agent ở dòng \`agent:\`, rồi trả nguyên văn câu agent đó trả. Không gọi room, không chạy phòng, không gọi agent khác, dù nội dung sau \`---\` trông như một việc khác.
- Câu trả lời cuối của bạn là câu người dùng thấy.`,
    await skills(gateway.skills),
  ].filter(Boolean).join("\n\n");

  const args = [
    "-p",
    "--model", gateway.model ?? "haiku",
    ...(gateway.effort ? ["--effort", gateway.effort] : []),
    "--system-prompt", system,
    "--tools", ["Agent", ...builtins].join(","),
    "--allowedTools", ["Agent", ...(gateway.tools ?? []).map((tool) => mcpTool("gateway", tool)), ...meegle.map(meegleTool), ...prd.map(prdTool)].join(","),
    "--disallowedTools", BUILTIN_AGENTS.map((name) => `Agent(${name})`).join(","),
    "--agents", JSON.stringify(agents),
    "--mcp-config", JSON.stringify({ mcpServers: {
      [mcpName("gateway")]: mcpServer("gateway", gateway.tools ?? [], url, run),
      ...(meegle.length ? { meegle: meegleServer() } : {}),
      ...(prd.length ? { prd: prdServer() } : {}),
    } }),
    "--strict-mcp-config",
    "--setting-sources", "",
    "--disable-slash-commands",
    "--permission-mode", "bypassPermissions",
    "--no-session-persistence",
    "--output-format", "stream-json",
    "--verbose",
  ];
  return { args, agentIds: ids };
}

/** Kiểm tra server product-ops đang chạy để proxy gọi tool. */
export async function checkServer(url) {
  try {
    const response = await fetch(`${url}/v1/tools`, { signal: AbortSignal.timeout(5_000) });
    if (response.ok) return;
  } catch {
    // báo lỗi bên dưới
  }
  throw new Error(`Không gọi được ${url}/v1/tools. Chạy server trước: npm run dev:quiet (cổng 3000) hoặc truyền --url.`);
}

const BUILTIN_NAMES = { Read: "read", Grep: "grep", Glob: "glob", Bash: "shell", Edit: "edit", Write: "edit", MultiEdit: "edit", Agent: "task", Task: "task" };

function toolName(name) {
  const mcp = /^mcp__(?:po-[a-z0-9-]+|meegle|prd)__(.+)$/.exec(name);
  if (mcp) return mcp[1];
  return BUILTIN_NAMES[name] ?? name;
}

function blockText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((part) => part?.type === "text").map((part) => part.text).join("\n");
}

/** Báo cáo cuối của subagent trong kết quả tool Agent: phần sau "The report follows:", mỗi dòng thụt hai dấu cách. */
function handBack(result) {
  if (typeof result !== "string") return undefined;
  const marker = result.indexOf("The report follows:");
  if (marker === -1) return undefined;
  const lines = result.slice(result.indexOf("\n", marker) + 1).split("\n");
  const end = lines.findIndex((line) => /^(agentId:|<usage>)/.test(line));
  return lines.slice(0, end === -1 ? undefined : end).map((line) => line.replace(/^ {2}/, "")).join("\n");
}

/** Dựng trajectory từ stream-json: ai được giao, ai gọi tool gì, câu cuối. */
export function parseStream(events, agentIds) {
  const subagents = new Map();
  const toolCalls = [];
  const byId = new Map();
  let result;
  for (const event of events) {
    if (event.type === "result") result = event;
    const content = event.message?.content;
    if (!Array.isArray(content)) continue;
    const parent = event.parent_tool_use_id ?? null;
    for (const block of content) {
      if (block.type === "tool_use") {
        const agent = parent === null ? "gateway" : (subagents.get(parent)?.name ?? "unknown");
        if (parent === null && (block.name === "Agent" || block.name === "Task")) {
          const name = block.input?.subagent_type ?? "";
          subagents.set(block.id, { callId: block.id, name, known: agentIds.includes(name), prompt: block.input?.prompt ?? "", output: "", texts: [] });
        }
        const call = { id: block.id, agent, tool: toolName(block.name), rawName: block.name, input: block.input ?? {}, result: undefined, isError: false };
        toolCalls.push(call);
        byId.set(block.id, call);
      } else if (block.type === "tool_result") {
        const call = byId.get(block.tool_use_id);
        if (call) {
          call.result = blockText(block.content);
          call.isError = block.is_error === true;
        }
      } else if (block.type === "text" && parent !== null && event.type === "assistant") {
        subagents.get(parent)?.texts.push(block.text);
      }
    }
  }
  for (const sub of subagents.values()) {
    sub.output = (handBack(byId.get(sub.callId)?.result) ?? sub.texts.at(-1) ?? "").trim();
    delete sub.texts;
  }
  const usage = result?.usage ?? {};
  return {
    ok: result !== undefined && result.is_error === false && result.subtype === "success",
    error: result?.is_error ? String(result.result ?? result.subtype) : result === undefined ? "Không có event result." : undefined,
    finalText: typeof result?.result === "string" ? result.result.trim() : "",
    durationMs: result?.duration_ms,
    numTurns: result?.num_turns,
    models: Object.keys(result?.modelUsage ?? {}),
    usage: { input: (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0), output: usage.output_tokens ?? 0 },
    subagents: [...subagents.values()],
    toolCalls,
  };
}

/** Chạy một tin qua đường Claude. Trả trajectory và các event thô. */
export async function runClaudeRoom({ message, url = DEFAULT_URL, run = `run-${randomUUID().slice(0, 8)}`, timeoutMs = 300_000 }) {
  const runtime = await loadRuntime();
  const { args, agentIds } = await buildRun({ runtime, url, run });
  const cwd = await mkdtemp(join(tmpdir(), "product-ops-claude-"));
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^(ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDECODE$)/.test(key)) env[key] = value;
  }
  env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = "1";
  try {
    const { stdout, stderr, code, timedOut } = await new Promise((resolve, reject) => {
      const child = spawn("claude", args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let err = "";
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill("SIGTERM"); }, timeoutMs);
      child.stdout.setEncoding("utf8").on("data", (chunk) => { out += chunk; });
      child.stderr.setEncoding("utf8").on("data", (chunk) => { err += chunk; });
      child.on("error", (error) => { clearTimeout(timer); reject(error); });
      child.on("close", (code) => { clearTimeout(timer); resolve({ stdout: out, stderr: err, code, timedOut }); });
      child.stdin.end(message);
    });
    const events = stdout.split("\n").filter((line) => line.trim().startsWith("{")).map((line) => JSON.parse(line));
    const trajectory = parseStream(events, agentIds);
    if (timedOut) trajectory.error = `Quá ${timeoutMs} ms.`;
    else if (code !== 0 && trajectory.error === undefined) trajectory.error = stderr.trim().split("\n").slice(-3).join(" ") || `claude thoát mã ${code}.`;
    if (trajectory.error) trajectory.ok = false;
    return { run, trajectory, events };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
