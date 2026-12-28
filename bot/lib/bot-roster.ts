import { createReadStream, existsSync, readdirSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { OUTSIDE_NODES, ROOM_NODES } from "./department";
import { relayStatus } from "./relay-runner";
import { coveredByHalt, noteTurn, readHaltAt } from "./session-halt";
import { addClaude, cursorCharge, type UsageTotals } from "./usage-index";

/** A session quiet for this long is not still running a bot. */
const FRESH_MS = 15 * 60 * 1000;

export type BotRef = { id: string; label: string };

/** Room nodes, then agents that only exist as folders. */
export function listBots(): BotRef[] {
  const labels = new Map<string, string>();
  for (const node of ROOM_NODES) labels.set(node.id, node.label);
  for (const node of OUTSIDE_NODES) labels.set(node.id, node.label);
  const ids = [...ROOM_NODES.map((node) => node.id), ...OUTSIDE_NODES.map((node) => node.id)];
  for (const id of subagentIds()) {
    if (!ids.includes(id)) ids.push(id);
  }
  return ids.map((id) => ({ id, label: labels.get(id) ?? id }));
}

export type BotSnapshot = { id: string; label: string; state: "running" | "free" };

type TraceEvent = {
  at?: string;
  type?: string;
  turnId?: string;
  data?: {
    callId?: string;
    name?: string;
    text?: string;
    calls?: { toolName?: string; args?: { action?: string; route?: string; verdict?: string } }[];
  };
};

let cached: { at: number; rows: BotSnapshot[] } | undefined;

export async function readBotRoster(): Promise<BotSnapshot[]> {
  if (cached !== undefined && Date.now() - cached.at < 2000) return cached.rows;
  const bots = listBots();
  const ids = new Set(bots.map((bot) => bot.id));
  const running = new Set<string>();
  const phase = relayStatus().phase;
  if (phase === "starting" || phase === "ready") running.add("lark-relay");
  const dir = await sessionsDir();
  if (dir !== undefined) {
    const now = Date.now();
    const names = await readdir(dir);
    const found = await Promise.all(names.map((name) => openBotIds(path.join(dir, name, "events.ndjson"), now, ids)));
    for (const open of found) for (const id of open) running.add(id);
  }
  const rows = bots.map((bot) => ({
    id: bot.id,
    label: bot.label,
    state: running.has(bot.id) ? ("running" as const) : ("free" as const),
  }));
  cached = { at: Date.now(), rows };
  return rows;
}

export async function sessionsDir(): Promise<string | undefined> {
  const base = fileURLToPath(new URL("../../.agent-serve", import.meta.url));
  if (!existsSync(base)) return undefined;
  for (const name of await readdir(base)) {
    const dir = path.join(base, name, "sessions");
    if (existsSync(dir)) return dir;
  }
  return undefined;
}

export type SessionTrail = {
  id: string;
  at: number;
  preview: string;
  names: string[];
  running: boolean;
  /** Latest turn asked the user and is not still running. */
  confirm: boolean;
};

const TRAIL_LIMIT = 12;
let trailCache: { at: number; rows: SessionTrail[] } | undefined;

/** Newest sessions, each with the subagent path of its latest user turn. */
export async function readSessionTrails(): Promise<SessionTrail[]> {
  if (trailCache !== undefined && Date.now() - trailCache.at < 3000) return trailCache.rows;
  const dir = await sessionsDir();
  if (dir === undefined) return [];
  const ranked = (
    await Promise.all(
      (await readdir(dir)).map(async (id) => {
        const file = path.join(dir, id, "events.ndjson");
        try {
          return { id, file, at: (await stat(file)).mtimeMs };
        } catch {
          return undefined;
        }
      }),
    )
  ).filter((row): row is { id: string; file: string; at: number } => row !== undefined);
  ranked.sort((a, b) => b.at - a.at);
  const rows = await Promise.all(
    ranked.slice(0, TRAIL_LIMIT).map(async (row) => {
      const turn = await readTurn(row.file);
      return {
        id: row.id,
        at: row.at,
        preview: turn.preview,
        names: turn.names,
        running: turn.running,
        confirm: !turn.running && turn.confirm,
      };
    }),
  );
  trailCache = { at: Date.now(), rows };
  return rows;
}

async function readTurn(file: string): Promise<{ preview: string; names: string[]; running: boolean; confirm: boolean }> {
  let preview = "";
  let open = 0;
  let openSince = "";
  let confirm = false;
  const names: string[] = [];
  const lines = readline.createInterface({
    input: createReadStream(file, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  try {
    for await (const line of lines) {
      if (!line.includes("message.received") && !line.includes("subagent.called") && !line.includes("turn.started") && !line.includes("turn.completed") && !line.includes("turn.failed") && !line.includes("session.waiting") && !line.includes("session.completed") && !line.includes("session.failed") && !line.includes('"toolName":"room"')) continue;
      let event: TraceEvent;
      try {
        event = JSON.parse(line) as TraceEvent;
      } catch {
        continue;
      }
      if (event.type === "message.received") {
        names.length = 0;
        confirm = false;
        const text = event.data?.text;
        if (typeof text === "string" && text.trim() !== "") preview = clipPreview(presentUserText(text));
      } else if (event.type === "actions.requested") {
        for (const call of event.data?.calls ?? []) {
          if (call.toolName !== "room" || call.args?.action !== "mark") continue;
          const ask = call.args.route === "need-input" || call.args.verdict === "ask";
          if (ask || call.args.route !== undefined || call.args.verdict === "pass") confirm = ask;
        }
      } else if (event.type === "subagent.called" && event.data?.name) {
        names.push(event.data.name);
      } else if (event.type === "turn.started" || event.type === "turn.completed" || event.type === "turn.failed" || event.type === "session.waiting" || event.type === "session.completed" || event.type === "session.failed") {
        const state = { open, since: openSince };
        noteTurn(state, event.type, event.at);
        open = state.open;
        openSince = state.since;
      }
    }
  } finally {
    lines.close();
  }
  if (open > 0 && coveredByHalt(openSince, await readHaltAt(file))) open = 0;
  return { preview, names, running: open > 0, confirm };
}

function clipPreview(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= 240 ? line : `${line.slice(0, 239)}…`;
}

export type AgentResult = {
  kind: "lines" | "absent";
  lines: string[];
  input: string;
  route: string | null;
};

const emptyResult = (lines: string[]): AgentResult => ({ kind: "absent", lines, input: "", route: null });

/** Input handed to one agent, and its reply, for the session's latest user turn. */
export async function readAgentResult(sessionId: string, agent: string): Promise<AgentResult> {
  if (!/^ses_[A-Za-z0-9]+$/.test(sessionId)) return emptyResult(["Không có phiên này."]);
  const dir = await sessionsDir();
  const file = dir === undefined ? undefined : path.join(dir, sessionId, "events.ndjson");
  if (file === undefined || !existsSync(file)) return emptyResult(["Không có phiên này."]);
  const turn = await readAgentTurn(file);
  if (turn === undefined) return emptyResult(["Không đọc được phiên."]);
  const mine = turn.agents.get(agent);
  const input = composeInput(agent, turn, mine?.description ?? "");
  const route = routeOf(turn.agents.get("classify")?.output ?? "");
  if (!turn.order.includes(agent)) {
    return { kind: "absent", lines: [skipReason(agent, turn.order)], input, route };
  }
  const text = mine?.output?.trim() ?? "";
  if (text === "") {
    return { kind: "absent", lines: ["Agent này đang chạy, chưa có câu trả lời."], input, route };
  }
  if (agent !== "classify" && agent !== "judge") {
    return { kind: "lines", lines: [clipResult(text)], input, route };
  }
  const fields = agent === "classify" ? CLASSIFY_FIELDS : JUDGE_FIELDS;
  const lines = fields.flatMap(([key, label]) => {
    const match = text.match(new RegExp(`^${key}:\\s*(.*)$`, "im"));
    return match === null ? [] : [`${label}: ${match[1].trim()}`];
  });
  return {
    kind: "lines",
    lines: lines.length > 0 ? lines : [clipResult(text)],
    input,
    route,
  };
}

type AgentSlice = { description: string; output: string };

type AgentTurn = {
  user: string;
  order: string[];
  agents: Map<string, AgentSlice>;
};

type TaskLine = {
  type?: string;
  data?: {
    text?: string;
    callId?: string;
    name?: string;
    description?: string;
    toolName?: string;
    calls?: { callId?: string; toolName?: string; args?: { subagentType?: string; description?: string } }[];
    output?: { conversationSteps?: { assistantMessage?: { text?: string } }[] };
  };
};

async function readAgentTurn(file: string): Promise<AgentTurn | undefined> {
  let user = "";
  let order: string[] = [];
  let agents = new Map<string, AgentSlice>();
  const names = new Map<string, string>();
  const lines = readline.createInterface({
    input: createReadStream(file, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  try {
    for await (const line of lines) {
      if (line.includes("action.result") && !line.includes('"toolName":"task"')) continue;
      if (!line.includes("message.received") && !line.includes("actions.requested") && !line.includes("subagent.called") && !line.includes("action.result")) continue;
      let event: TaskLine;
      try {
        event = JSON.parse(line) as TaskLine;
      } catch {
        continue;
      }
      if (event.type === "message.received") {
        user = typeof event.data?.text === "string" ? event.data.text : "";
        order = [];
        agents = new Map();
        names.clear();
        continue;
      }
      if (event.type === "actions.requested") {
        for (const call of event.data?.calls ?? []) {
          const name = call.args?.subagentType;
          if (call.toolName !== "task" || !call.callId || !name) continue;
          names.set(call.callId, name);
          const prior = agents.get(name);
          agents.set(name, { description: call.args?.description?.trim() || prior?.description || "", output: prior?.output ?? "" });
        }
        continue;
      }
      if (event.type === "subagent.called" && event.data?.name) {
        if (event.data.callId) names.set(event.data.callId, event.data.name);
        order.push(event.data.name);
        const prior = agents.get(event.data.name);
        const description = event.data.description?.trim() || prior?.description || "";
        agents.set(event.data.name, { description, output: prior?.output ?? "" });
        continue;
      }
      if (event.type !== "action.result" || event.data?.toolName !== "task" || !event.data.callId) continue;
      const name = names.get(event.data.callId);
      if (name === undefined) continue;
      let last = "";
      for (const step of event.data.output?.conversationSteps ?? []) {
        const value = step.assistantMessage?.text;
        if (typeof value === "string" && value.trim() !== "") last = value;
      }
      if (last === "") continue;
      const prior = agents.get(name);
      agents.set(name, { description: prior?.description ?? "", output: last });
    }
  } catch {
    return undefined;
  } finally {
    lines.close();
  }
  return { user, order, agents };
}

function composeInput(agent: string, turn: AgentTurn, description: string): string {
  const parts: string[] = [];
  if (turn.user.trim() !== "") parts.push(`Tin:\n${clipResult(turn.user.trim())}`);
  const classify = turn.agents.get("classify")?.output?.trim() ?? "";
  if (agent !== "classify" && classify !== "") parts.push(`Phân loại:\n${clipResult(classify)}`);
  const specialist = [...turn.agents.entries()].reverse().find(([name]) => !PASS_AGENTS.has(name));
  if ((agent === "judge" || agent === "output") && specialist !== undefined && specialist[1].output.trim() !== "") {
    parts.push(`Bản chuyên môn (${specialist[0]}):\n${clipResult(specialist[1].output.trim())}`);
  }
  const judge = turn.agents.get("judge")?.output?.trim() ?? "";
  if (agent === "output" && judge !== "") parts.push(`Kiểm tra:\n${clipResult(judge)}`);
  if (description !== "") parts.push(`Lệnh giao: ${description}`);
  return parts.join("\n\n");
}

const CLASSIFY_FIELDS: [string, string][] = [
  ["title", "tiêu đề"],
  ["ask", "việc cần làm"],
  ["known", "dữ kiện đã có"],
  ["missing", "phần còn thiếu"],
  ["route", "route"],
];

const JUDGE_FIELDS: [string, string][] = [
  ["verdict", "verdict"],
  ["note", "note"],
];

const PASS_AGENTS = new Set(["classify", "judge", "output", "lark-relay", "tuner"]);

function routeOf(text: string): string | null {
  const match = text.match(/^route:\s*(.*)$/im);
  const route = match?.[1]?.trim() ?? "";
  return route === "" ? null : route;
}

function skipReason(agent: string, order: string[]): string {
  if (order.length === 0) return "Cửa ngõ trả lời câu này, không giao phòng.";
  if (order.every((name) => name === "lark-relay")) return "Phiên chỉ chạy lark-relay, ngoài phòng.";
  if (agent === "output") return `Đường dừng ở ${order.join(" → ")}. Chưa tới đầu ra.`;
  return `Đường là ${order.join(" → ")}.`;
}

function clipResult(text: string): string {
  return text.length <= 2000 ? text : `${text.slice(0, 1999)}…`;
}

function subagentIds(): string[] {
  const dir = fileURLToPath(new URL("../subagents", import.meta.url));
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(path.join(dir, entry.name, "agent.ts")))
    .map((entry) => entry.name)
    .sort();
}

async function openBotIds(file: string, now: number, ids: Set<string>): Promise<string[]> {
  let mtime = 0;
  try {
    mtime = (await stat(file)).mtimeMs;
  } catch {
    return [];
  }
  if (now - mtime > FRESH_MS) return [];
  const open = new Map<string, { name: string; turnId: string }>();
  const doneTurns = new Set<string>();
  const lines = readline.createInterface({
    input: createReadStream(file, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  try {
    for await (const line of lines) {
      if (!line.includes("subagent.") && !line.includes('"type":"turn.completed"') && !line.includes('"type":"turn.failed"')) continue;
      let event: TraceEvent;
      try {
        event = JSON.parse(line) as TraceEvent;
      } catch {
        continue;
      }
      const callId = event.data?.callId;
      if (event.type === "subagent.called" && callId && event.data?.name && ids.has(event.data.name)) {
        open.set(callId, { name: event.data.name, turnId: event.turnId ?? "" });
      } else if (event.type === "subagent.completed" && callId) {
        open.delete(callId);
      } else if ((event.type === "turn.completed" || event.type === "turn.failed") && event.turnId) {
        doneTurns.add(event.turnId);
      }
    }
  } finally {
    lines.close();
  }
  const names: string[] = [];
  for (const call of open.values()) {
    if (call.turnId !== "" && doneTurns.has(call.turnId)) continue;
    names.push(call.name);
  }
  return names;
}

export type TalkItem = {
  kind: "user" | "thought" | "run" | "say";
  text: string;
  name: string;
};

export type TalkStatus = "running" | "done" | "cancelled" | "failed";

export type TalkStep = {
  at: string;
  name: string;
  detail: string;
  ms: number;
  open: boolean;
};

export type TalkMeter = {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  reasoningTokens: number;
  usd: number;
};

export type TalkTranscript = {
  id: string;
  items: TalkItem[];
  waiting: boolean;
  status: TalkStatus;
  startedAt: string;
  endedAt: string;
  meter: TalkMeter;
  steps: TalkStep[];
};

type TalkCall = { callId?: string; toolName?: string; args?: Record<string, unknown> };

type TalkLine = {
  at?: string;
  type?: string;
  data?: {
    text?: string;
    name?: string;
    description?: string;
    finishReason?: string;
    status?: string;
    callId?: string;
    toolName?: string;
    calls?: TalkCall[];
    output?: unknown;
    usage?: {
      inputTokens?: number;
      outputTokens?: number;
      cacheReadTokens?: number;
      reasoningTokens?: number;
      provider?: string;
    };
  };
};

type OpenStep = TalkStep & { callId: string };

/** User lines, thoughts, specialist runs, spoken replies, and the work spine. */
export async function readTalk(sessionId: string): Promise<TalkTranscript | undefined> {
  if (!/^ses_[A-Za-z0-9]+$/.test(sessionId)) return undefined;
  const dir = await sessionsDir();
  const file = dir === undefined ? undefined : path.join(dir, sessionId, "events.ndjson");
  if (file === undefined || !existsSync(file)) return undefined;
  const items: TalkItem[] = [];
  const steps: OpenStep[] = [];
  const pendingMs = new Map<string, number>();
  const meter = { calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, reasoningTokens: 0, usd: 0 };
  let claude: UsageTotals | undefined;
  let thought = "";
  let open = 0;
  let openSince = "";
  let status: TalkStatus = "done";
  let startedAt = "";
  let endedAt = "";
  const lines = readline.createInterface({
    input: createReadStream(file, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  try {
    for await (const line of lines) {
      if (!talkLine(line)) continue;
      let event: TalkLine;
      try {
        event = JSON.parse(line) as TalkLine;
      } catch {
        continue;
      }
      if (startedAt === "" && typeof event.at === "string") startedAt = event.at;
      if (typeof event.at === "string") endedAt = event.at;
      if (event.type === "message.received" && event.data?.text) {
        items.push({ kind: "user", text: clipTalk(presentUserText(event.data.text), 4000), name: "" });
      } else if (event.type === "turn.started") {
        const state = { open, since: openSince };
        noteTurn(state, event.type, event.at);
        open = state.open;
        openSince = state.since;
        status = "running";
      } else if (event.type === "reasoning.appended" && typeof event.data?.text === "string") {
        thought = event.data.text;
      } else if (event.type === "reasoning.completed") {
        if (thought.trim() !== "") items.push({ kind: "thought", text: clipTalk(thought.trim(), 1200), name: "" });
        thought = "";
      } else if (event.type === "actions.requested") {
        for (const call of event.data?.calls ?? []) {
          if (call.toolName === "task" || call.toolName === undefined) continue;
          steps.push({ at: event.at ?? "", name: toolName(call), detail: toolDetail(call), ms: 0, open: false, callId: call.callId ?? "" });
        }
      } else if (event.type === "subagent.called" && event.data?.name) {
        const callId = event.data.callId ?? "";
        const step: OpenStep = {
          at: event.at ?? "",
          name: event.data.name,
          detail: event.data.description?.trim() || "",
          ms: pendingMs.get(callId) ?? 0,
          open: true,
          callId,
        };
        steps.push(step);
        items.push({ kind: "run", text: step.detail || step.name, name: step.name });
      } else if (event.type === "action.result" && event.data?.toolName === "task") {
        const ms = durationOf(event.data.output);
        const callId = event.data.callId ?? "";
        const step = [...steps].reverse().find((row) => row.callId !== "" && row.callId === callId);
        if (step === undefined) pendingMs.set(callId, ms);
        else {
          step.ms = ms;
          step.open = false;
        }
      } else if (event.type === "subagent.completed") {
        const callId = event.data?.callId ?? "";
        const step = [...steps].reverse().find((row) => row.callId !== "" && row.callId === callId);
        if (step !== undefined) step.open = false;
      } else if (event.type === "model_call.completed" && event.data?.usage) {
        meter.calls += 1;
        meter.inputTokens += countOf(event.data.usage.inputTokens);
        meter.outputTokens += countOf(event.data.usage.outputTokens);
        meter.cacheReadTokens += countOf(event.data.usage.cacheReadTokens);
        meter.reasoningTokens += countOf(event.data.usage.reasoningTokens);
        claude = addClaude(claude, event.data.usage);
      } else if (event.type === "message.completed" && event.data?.finishReason === "stop" && event.data.text) {
        const text = clipTalk(event.data.text, 4000);
        if (!items.some((item) => item.kind === "say" && item.text === text)) items.push({ kind: "say", text, name: "" });
      } else if (event.type === "turn.completed" || event.type === "turn.failed" || event.type === "session.waiting" || event.type === "session.completed" || event.type === "session.failed") {
        const state = { open, since: openSince };
        noteTurn(state, event.type, event.at);
        open = state.open;
        openSince = state.since;
        if (open === 0 && event.type === "turn.failed") status = event.data?.status === "cancelled" ? "cancelled" : "failed";
        else if (open === 0 && event.type === "session.failed") status = "failed";
        else if (open === 0 && status === "running") status = "done";
      }
    }
  } catch {
    return undefined;
  } finally {
    lines.close();
  }
  if (open > 0) status = "running";
  if (open > 0 && coveredByHalt(openSince, await readHaltAt(file))) {
    open = 0;
    status = "cancelled";
  }
  for (const step of steps) {
    if (status !== "running") step.open = false;
  }
  const charge = cursorCharge({
    inputTokens: meter.inputTokens,
    outputTokens: meter.outputTokens,
    cacheReadTokens: meter.cacheReadTokens,
    cacheWriteTokens: 0,
    reasoningTokens: meter.reasoningTokens,
    claude,
  });
  return {
    id: sessionId,
    items: items.slice(-200),
    waiting: status === "running",
    status,
    startedAt,
    endedAt,
    meter: { ...meter, usd: charge.usd },
    steps: steps.slice(-40).map(({ callId: _callId, ...step }) => step),
  };
}

function talkLine(line: string): boolean {
  return line.includes("message.received") || line.includes("turn.started") || line.includes("turn.completed") || line.includes("turn.failed") || line.includes("reasoning.") || line.includes("subagent.") || line.includes("message.completed") || line.includes("session.waiting") || line.includes("session.completed") || line.includes("session.failed") || line.includes("actions.requested") || line.includes("action.result") || line.includes("model_call.completed");
}

function toolName(call: TalkCall): string {
  const args = call.args ?? {};
  if (call.toolName === "read") return readLabel(stringOf(args.path));
  if (call.toolName === "room" && args.action === "map") return "Sơ đồ phòng";
  if (call.toolName === "room" && args.action === "mark") return "Ghi route";
  if (call.toolName === "glob") return "Tìm file";
  if (call.toolName === "relay-forward") return "Gửi Lark";
  return call.toolName ?? "Tool";
}

function toolDetail(call: TalkCall): string {
  const args = call.args ?? {};
  if (call.toolName === "room" && args.action === "mark") return stringOf(args.route);
  if (call.toolName === "glob") return clipTalk(stringOf(args.globPattern ?? args.pattern), 80);
  return "";
}

function readLabel(filePath: string): string {
  const parts = filePath.split("/");
  const file = parts.at(-1) ?? "";
  if (file === "SKILL.md") {
    const folder = parts.at(-2);
    return folder === undefined || folder === "" ? "Đọc skill" : `Đọc ${folder}`;
  }
  return file === "" ? "Đọc file" : `Đọc ${file}`;
}

function durationOf(output: unknown): number {
  if (typeof output !== "object" || output === null || !("durationMs" in output)) return 0;
  const ms = output.durationMs;
  return typeof ms === "number" && Number.isFinite(ms) ? ms : 0;
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function countOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** HTTP follow-up token for a chat session. Stays on the server. */
export async function readContinuationToken(sessionId: string): Promise<string | undefined> {
  if (!/^ses_[A-Za-z0-9]+$/.test(sessionId)) return undefined;
  const dir = await sessionsDir();
  if (dir === undefined) return undefined;
  let raw = "";
  try {
    raw = await readFile(path.join(dir, sessionId, "session.json"), "utf8");
  } catch {
    return undefined;
  }
  let file: { channelId?: string; continuationKey?: string; httpContinuationKey?: string; mode?: string };
  try {
    file = JSON.parse(raw) as { channelId?: string; continuationKey?: string; httpContinuationKey?: string; mode?: string };
  } catch {
    return undefined;
  }
  if (file.mode === "task") return undefined;
  if (typeof file.httpContinuationKey === "string" && file.httpContinuationKey !== "") return `http:${file.httpContinuationKey}`;
  if (typeof file.channelId === "string" && file.channelId !== "" && typeof file.continuationKey === "string" && file.continuationKey !== "") {
    return `${file.channelId}:${file.continuationKey}`;
  }
  return undefined;
}

function clipTalk(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

const IMAGE_MARK = "Ảnh đã tải lên từ khung playground.";
const FILE_MARK = "File đã đính kèm.";
const USER_PLACEHOLDERS = new Set(["Ảnh đính kèm.", "File đính kèm.", "Ảnh và file đính kèm."]);

/** Hide the machine attachment block. The model still receives the full message. */
function presentUserText(text: string): string {
  const imageAt = text.indexOf(IMAGE_MARK);
  const fileAt = text.indexOf(FILE_MARK);
  const points = [imageAt, fileAt].filter((at) => at >= 0);
  if (points.length === 0) return text;
  const cut = Math.min(...points);
  const head = text.slice(0, cut).trim();
  const tail = text.slice(cut);
  const names: string[] = [];
  for (const match of tail.matchAll(/path\s+(\S+)/g)) {
    const base = match[1]?.split(/[/\\]/).pop();
    if (base) names.push(base);
  }
  for (const match of tail.matchAll(/^###\s+(.+)$/gm)) {
    const name = match[1]?.trim();
    if (name) names.push(name);
  }
  const body = USER_PLACEHOLDERS.has(head) ? "" : head;
  if (names.length === 0) return body;
  const line = `Đính kèm: ${names.join(", ")}`;
  return body === "" ? line : `${body}\n\n${line}`;
}
