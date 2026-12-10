import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sessionsDir } from "./bot-roster";

export type TraceTool = { name: string; detail: string };

export type TraceAgent = {
  id: string;
  input: string;
  output: string;
  tools: TraceTool[];
  /** Các bước từ lúc nhận việc đến kết quả, dạng chữ để đọc và chép. */
  log: string;
};

export type TraceTurn = {
  index: number;
  preview: string;
  gateway: TraceTool[];
  agents: TraceAgent[];
  /** Cả lượt: tin, cửa ngõ, rồi log từng agent. */
  log: string;
};

export type SessionTrace = { id: string; turns: TraceTurn[] };

const CLIP = 4000;
const PASS = new Set(["classify", "judge", "output", "lark-relay", "tuner"]);

type CallArgs = Record<string, unknown>;

type RawCall = { callId?: string; toolName?: string; parentCallId?: string; args?: CallArgs };

type RawEvent = {
  type?: string;
  data?: {
    text?: string;
    callId?: string;
    name?: string;
    description?: string;
    parentCallId?: string;
    toolName?: string;
    calls?: RawCall[];
    output?: unknown;
  };
};

type Step =
  | { kind: "think"; text: string }
  | { kind: "say"; text: string }
  | { kind: "tool"; name: string; args: string; result: string };

type Slice = { description: string; output: string; tools: TraceTool[]; steps: Step[] };

const emptySlice = (): Slice => ({ description: "", output: "", tools: [], steps: [] });

type Draft = {
  user: string;
  order: string[];
  agents: Map<string, Slice>;
  gateway: TraceTool[];
  names: Map<string, string>;
};

export async function readSessionTrace(sessionId: string): Promise<SessionTrace | undefined> {
  if (!/^ses_[A-Za-z0-9]+$/.test(sessionId)) return undefined;
  const dir = await sessionsDir();
  if (dir === undefined) return undefined;
  let raw = "";
  try {
    raw = await readFile(path.join(dir, sessionId, "events.ndjson"), "utf8");
  } catch {
    return undefined;
  }
  const turns: TraceTurn[] = [];
  let draft: Draft | undefined;
  const flush = () => {
    if (draft === undefined) return;
    turns.push(finishTurn(turns.length + 1, draft));
    draft = undefined;
  };
  for (const line of raw.split("\n")) {
    if (!line.includes("message.received") && !line.includes("subagent.called") && !line.includes("actions.requested") && !line.includes("action.result")) continue;
    let event: RawEvent;
    try {
      event = JSON.parse(line) as RawEvent;
    } catch {
      continue;
    }
    if (event.type === "message.received") {
      flush();
      draft = { user: event.data?.text ?? "", order: [], agents: new Map(), gateway: [], names: new Map() };
      continue;
    }
    if (draft === undefined) continue;
    if (event.type === "subagent.called" && event.data?.name) {
      const name = event.data.name;
      if (event.data.callId) draft.names.set(event.data.callId, name);
      if (!draft.order.includes(name)) draft.order.push(name);
      const prior = draft.agents.get(name);
      draft.agents.set(name, {
        description: event.data.description?.trim() || prior?.description || "",
        output: prior?.output ?? "",
        tools: prior?.tools ?? [],
        steps: prior?.steps ?? [],
      });
      continue;
    }
    if (event.type === "actions.requested") {
      for (const call of event.data?.calls ?? []) noteCall(draft, call);
      continue;
    }
    if (event.type === "action.result" && event.data?.toolName === "task" && event.data.callId) {
      const name = draft.names.get(event.data.callId);
      if (name === undefined) continue;
      const text = lastAssistant(event.data.output);
      const steps = readSteps(event.data.output);
      if (text === "" && steps.length === 0) continue;
      const prior = draft.agents.get(name);
      draft.agents.set(name, {
        description: prior?.description ?? "",
        output: text || prior?.output || "",
        tools: prior?.tools ?? [],
        steps: steps.length > 0 ? steps : prior?.steps ?? [],
      });
    }
  }
  flush();
  return { id: sessionId, turns };
}

export function renderCase(input: {
  scope: "agent" | "session";
  agent: string;
  sessionId: string;
  turn: TraceTurn;
  grade: number;
  note: string;
  wish: string;
}): string {
  const slug = caseSlug(input.sessionId, input.turn.index);
  const id = input.scope === "session" ? `session/${slug}` : `${input.agent}/${slug}`;
  const lines = [
    "---",
    `id: ${id}`,
    `agent: ${input.scope === "session" ? "" : input.agent}`,
    `scope: ${input.scope}`,
    "source: session",
    `session: ${input.sessionId}`,
    `turn: ${input.turn.index}`,
    `grade: ${input.grade}`,
    "---",
    "",
    "# Input",
    "",
    input.scope === "session" ? clip(input.turn.preview) : agentOf(input.turn, input.agent)?.input || "Không có input.",
    "",
  ];
  if (input.scope === "session") {
    lines.push("# Từng agent", "");
    if (input.turn.gateway.length > 0) {
      lines.push("## Cửa ngõ", "", toolLines(input.turn.gateway), "");
    }
    for (const agent of input.turn.agents) {
      lines.push(`## ${agent.id}`, "", "### Input", "", agent.input || "Không có input.", "", "### Trace", "", toolLines(agent.tools), "", "### Đáp đã thấy", "", agent.output || "Chưa có câu trả lời.", "");
    }
  } else {
    const agent = agentOf(input.turn, input.agent);
    lines.push("# Trace", "", toolLines(agent?.tools ?? []), "", "# Đáp đã thấy", "", agent?.output || "Chưa có câu trả lời.", "");
  }
  lines.push(
    "# Điểm sai",
    "",
    input.note.trim(),
    "",
    "# Kỳ vọng",
    "",
    "",
    "# Output mong muốn",
    "",
    input.wish.trim(),
    "",
  );
  return lines.join("\n");
}

export function caseFile(scope: "agent" | "session", agent: string, sessionId: string, turn: number, now = new Date()): string {
  const folder = scope === "session" ? "session" : agent;
  return path.join("cases", folder, `${dayStamp(now)}-${sessionId.slice(-6)}-t${turn}.md`);
}

export async function saveCase(input: {
  scope: "agent" | "session";
  agent: string;
  sessionId: string;
  turn: number;
  grade: number;
  note: string;
  wish: string;
}): Promise<{ path: string } | { error: string }> {
  const trace = await readSessionTrace(input.sessionId);
  const turn = trace?.turns.find((row) => row.index === input.turn);
  if (trace === undefined || turn === undefined) return { error: "Không có lượt này." };
  if (input.scope === "agent" && !turn.agents.some((agent) => agent.id === input.agent)) {
    return { error: "Agent này không có trong lượt." };
  }
  const relative = caseFile(input.scope, input.agent, input.sessionId, input.turn);
  const absolute = path.join(repoRoot(), relative);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, renderCase({ ...input, turn }), "utf8");
  return { path: relative };
}

function finishTurn(index: number, draft: Draft): TraceTurn {
  const agents = draft.order.map((id) => {
    const slice = draft.agents.get(id);
    const input = composeInput(id, draft, slice?.description ?? "");
    const output = slice?.output.trim() ?? "";
    const tools = slice?.tools ?? [];
    return {
      id,
      input: clip(input),
      output: clip(output),
      tools,
      log: renderAgentLog(input, output, tools, slice?.steps ?? []),
    };
  });
  return {
    index,
    preview: clipPreview(draft.user),
    gateway: draft.gateway,
    agents,
    log: renderTurnLog(index, draft.user, draft.gateway, agents),
  };
}

function noteCall(draft: Draft, call: RawCall): void {
  if (!call.toolName || call.toolName === "task") {
    if (call.toolName === "task" && call.callId) {
      const name = stringOf(call.args?.subagentType);
      if (name !== "") draft.names.set(call.callId, name);
    }
    return;
  }
  const tool = summarizeTool(call.toolName, call.args ?? {});
  if (call.parentCallId) {
    const name = draft.names.get(call.parentCallId);
    if (name === undefined) return;
    const prior = draft.agents.get(name) ?? emptySlice();
    prior.tools.push(tool);
    draft.agents.set(name, prior);
    return;
  }
  draft.gateway.push(tool);
}

function composeInput(agent: string, draft: Draft, description: string): string {
  const parts: string[] = [];
  if (draft.user.trim() !== "") parts.push(`Tin:\n${draft.user.trim()}`);
  const classify = draft.agents.get("classify")?.output.trim() ?? "";
  if (agent !== "classify" && classify !== "") parts.push(`Phân loại:\n${classify}`);
  const specialist = [...draft.agents.entries()].reverse().find(([name, slice]) => !PASS.has(name) && slice.output.trim() !== "");
  if ((agent === "judge" || agent === "output") && specialist !== undefined) {
    parts.push(`Bản chuyên môn (${specialist[0]}):\n${specialist[1].output.trim()}`);
  }
  const judge = draft.agents.get("judge")?.output.trim() ?? "";
  if (agent === "output" && judge !== "") parts.push(`Kiểm tra:\n${judge}`);
  if (description !== "") parts.push(`Lệnh giao: ${description}`);
  return parts.join("\n\n");
}

function summarizeTool(name: string, args: CallArgs): TraceTool {
  if (name === "room" && args.action === "map") return { name: "room", detail: "map" };
  if (name === "room" && args.action === "mark") {
    return { name: "room", detail: ["mark", args.stage, args.route, args.verdict].map(stringOf).filter(Boolean).join(" ") };
  }
  if (name === "read") return { name: "read", detail: path.basename(stringOf(args.path)) };
  if (name === "glob") return { name: "glob", detail: clipPreview(stringOf(args.globPattern ?? args.pattern), 80) };
  if (name === "relay-forward") return { name: "relay-forward", detail: stringOf(args.messageId) };
  if (name === "lark") return { name: "lark", detail: stringOf(args.action) };
  if (name === "trace-repo") return { name: "trace-repo", detail: clipPreview(stringOf(args.path ?? args.mention), 80) };
  if (name === "prd-table" || name === "projects") return { name, detail: stringOf(args.action) };
  if (name === "save-plan") return { name, detail: stringOf(args.file) };
  return { name, detail: "" };
}

const LOG_TEXT = 12000;
const LOG_RESULT = 4000;
const LOG_WHOLE = 80000;

function renderAgentLog(input: string, output: string, tools: TraceTool[], steps: Step[]): string {
  const lines = ["# Tiếp nhận", "", logClip(input, LOG_TEXT) || "Không có input.", ""];
  const lastSay = [...steps].reverse().find((step) => step.kind === "say");
  const resultShown = lastSay !== undefined && lastSay.text.trim() === output.trim() && output.trim() !== "";
  steps.forEach((step, index) => {
    const n = index + 1;
    if (step.kind === "think") {
      lines.push(`# Bước ${n} · Suy nghĩ`, "", logClip(step.text, LOG_TEXT), "");
      return;
    }
    if (step.kind === "say") {
      const title = resultShown && step === lastSay ? "Kết quả" : "Nói";
      lines.push(`# Bước ${n} · ${title}`, "", logClip(step.text, LOG_TEXT), "");
      return;
    }
    lines.push(`# Bước ${n} · ${step.name}`, "");
    if (step.args !== "") lines.push(step.args, "");
    lines.push("Kết quả:", logClip(step.result, LOG_RESULT) || "(không có kết quả)", "");
  });
  if (steps.length === 0 && tools.length > 0) lines.push("# Tool", "", toolLines(tools), "");
  if (!resultShown) lines.push("# Kết quả", "", logClip(output, LOG_TEXT) || "Chưa có câu trả lời.", "");
  return clipWhole(lines.join("\n").trim());
}

function renderTurnLog(index: number, user: string, gateway: TraceTool[], agents: TraceAgent[]): string {
  const lines = [`# Cả phiên · lượt ${index}`, "", "# Tin", "", logClip(user.trim(), LOG_TEXT) || "Không có chữ.", ""];
  if (gateway.length > 0) lines.push("# Cửa ngõ", "", toolLines(gateway), "");
  for (const agent of agents) lines.push(`# ${agent.id}`, "", agent.log, "");
  return clipWhole(lines.join("\n").trim());
}

function readSteps(output: unknown): Step[] {
  if (!isRecord(output) || !Array.isArray(output.conversationSteps)) return [];
  const steps: Step[] = [];
  for (const step of output.conversationSteps) {
    if (!isRecord(step)) continue;
    const think = step.thinkingMessage;
    if (isRecord(think) && stringOf(think.text).trim() !== "") {
      steps.push({ kind: "think", text: stringOf(think.text).trim() });
      continue;
    }
    const say = step.assistantMessage;
    if (isRecord(say) && stringOf(say.text).trim() !== "") {
      steps.push({ kind: "say", text: stringOf(say.text).trim() });
      continue;
    }
    if (!isRecord(step.toolCall)) continue;
    const tool = readTool(step.toolCall);
    if (tool !== undefined) steps.push({ kind: "tool", ...tool });
  }
  return steps;
}

function readTool(call: Record<string, unknown>): { name: string; args: string; result: string } | undefined {
  for (const [key, value] of Object.entries(call)) {
    if (key === "toolCallId" || key.endsWith("AtMs") || !isRecord(value)) continue;
    return { name: toolLabel(key, value.args), args: formatArgs(value.args), result: formatResult(value.result) };
  }
  return undefined;
}

function toolLabel(key: string, args: unknown): string {
  if (isRecord(args)) {
    const named = stringOf(args.toolName);
    if (named !== "") return named;
    const name = stringOf(args.name);
    if (name.startsWith("custom-")) {
      const tail = name.split("-").pop() ?? "";
      if (tail !== "") return tail;
    }
    if (name !== "") return name;
  }
  return key.replace(/ToolCall$/, "") || "tool";
}

function formatArgs(args: unknown): string {
  if (!isRecord(args)) return "";
  const inner = isRecord(args.args) ? args.args : args;
  const skip = new Set(["toolCallId", "providerIdentifier", "serverIdentifier", "server"]);
  if (isRecord(args.args)) skip.add("name");
  const lines: string[] = [];
  for (const [key, value] of Object.entries(inner)) {
    if (skip.has(key) || value === undefined || value === "") continue;
    lines.push(`${key}: ${inline(value)}`);
  }
  return lines.join("\n");
}

function formatResult(result: unknown, depth = 0): string {
  if (result == null) return "";
  if (typeof result === "string") return presentText(result);
  if (!isRecord(result)) return inline(result);
  if (result.structuredContent !== undefined) return pretty(result.structuredContent);
  if (typeof result.content === "string") return presentText(result.content);
  const text = textsOf(result.content);
  if (text !== "") return presentText(text);
  if ("success" in result && depth < 2) return formatResult(result.success, depth + 1);
  if ("error" in result) return pretty(result.error);
  return pretty(result);
}

function presentText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return text;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (isRecord(parsed) && parsed.inputSchema !== undefined && typeof parsed.description === "string") {
      const name = stringOf(parsed.tool);
      return name === "" ? parsed.description : `${name}: ${parsed.description}`;
    }
    return pretty(parsed);
  } catch {
    return text;
  }
}

function textsOf(content: unknown): string {
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const item of content) {
    if (typeof item === "string") parts.push(item);
    else if (isRecord(item) && typeof item.text === "string") parts.push(item.text);
    else if (isRecord(item) && isRecord(item.text) && typeof item.text.text === "string") parts.push(item.text.text);
  }
  return parts.join("\n");
}

function pretty(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? "";
  } catch {
    return "";
  }
}

function inline(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return pretty(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function logClip(text: string, max: number): string {
  const value = text.trim();
  return value.length <= max ? value : `${value.slice(0, max - 1)}…\n… (cắt bớt)`;
}

function clipWhole(text: string): string {
  return text.length <= LOG_WHOLE ? text : `${text.slice(0, LOG_WHOLE - 1)}…\n… (cắt bớt)`;
}

function lastAssistant(output: unknown): string {
  if (typeof output !== "object" || output === null || !("conversationSteps" in output)) return "";
  const steps = output.conversationSteps;
  if (!Array.isArray(steps)) return "";
  let last = "";
  for (const step of steps) {
    if (typeof step !== "object" || step === null || !("assistantMessage" in step)) continue;
    const message = step.assistantMessage;
    if (typeof message !== "object" || message === null || !("text" in message)) continue;
    if (typeof message.text === "string" && message.text.trim() !== "") last = message.text;
  }
  return last;
}

function agentOf(turn: TraceTurn, id: string): TraceAgent | undefined {
  return turn.agents.find((agent) => agent.id === id);
}

function toolLines(tools: TraceTool[]): string {
  if (tools.length === 0) return "Không gọi tool.";
  return tools.map((tool) => (tool.detail === "" ? `- ${tool.name}` : `- ${tool.name} · ${tool.detail}`)).join("\n");
}

function caseSlug(sessionId: string, turn: number): string {
  return `${dayStamp()}-${sessionId.slice(-6)}-t${turn}`;
}

function dayStamp(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function repoRoot(): string {
  return path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
}

function clip(text: string): string {
  const value = text.trim();
  return value.length <= CLIP ? value : `${value.slice(0, CLIP - 1)}…`;
}

function clipPreview(text: string, max = 88): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}
