import { createReadStream, existsSync, readdirSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { OUTSIDE_NODES, ROOM_NODES } from "./department";
import { relayStatus } from "./relay-runner";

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
  type?: string;
  turnId?: string;
  data?: { callId?: string; name?: string; text?: string };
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

async function sessionsDir(): Promise<string | undefined> {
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
      return { id: row.id, at: row.at, preview: turn.preview, names: turn.names };
    }),
  );
  trailCache = { at: Date.now(), rows };
  return rows;
}

async function readTurn(file: string): Promise<{ preview: string; names: string[] }> {
  let preview = "";
  const names: string[] = [];
  const lines = readline.createInterface({
    input: createReadStream(file, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  try {
    for await (const line of lines) {
      if (!line.includes("message.received") && !line.includes("subagent.called")) continue;
      let event: TraceEvent;
      try {
        event = JSON.parse(line) as TraceEvent;
      } catch {
        continue;
      }
      if (event.type === "message.received") {
        names.length = 0;
        const text = event.data?.text;
        if (typeof text === "string" && text.trim() !== "") preview = clipPreview(text);
      } else if (event.type === "subagent.called" && event.data?.name) {
        names.push(event.data.name);
      }
    }
  } finally {
    lines.close();
  }
  return { preview, names };
}

function clipPreview(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= 88 ? line : `${line.slice(0, 87)}…`;
}

export type AgentResult = {
  kind: "lines" | "absent" | "static";
  lines: string[];
  route: string | null;
};

const RESULT_AGENTS = new Set(["classify", "judge", "output"]);

/** Closing lines of classify, judge, or output for the session's latest user turn. */
export async function readAgentResult(sessionId: string, agent: string): Promise<AgentResult> {
  if (!RESULT_AGENTS.has(agent)) return { kind: "static", lines: [], route: null };
  if (!/^ses_[A-Za-z0-9]+$/.test(sessionId)) return { kind: "absent", lines: [], route: null };
  const dir = await sessionsDir();
  const file = dir === undefined ? undefined : path.join(dir, sessionId, "events.ndjson");
  const text = file === undefined || !existsSync(file) ? undefined : await lastTaskText(file, agent);
  if (text === undefined || text.trim() === "") return { kind: "absent", lines: [], route: null };
  if (agent === "output") return { kind: "lines", lines: [clipResult(text.trim())], route: null };
  const keys = agent === "classify" ? ["route", "missing"] : ["verdict", "note"];
  const lines = keys.flatMap((key) => {
    const match = text.match(new RegExp(`^${key}:\\s*(.*)$`, "im"));
    return match === null ? [] : [`${key}: ${match[1].trim()}`];
  });
  const routeLine = lines.find((line) => line.startsWith("route:"));
  const route = routeLine === undefined ? null : routeLine.slice("route:".length).trim();
  return { kind: "lines", lines: lines.length > 0 ? lines : [clipResult(text.trim())], route: route === "" ? null : route };
}

type TaskLine = {
  type?: string;
  data?: {
    callId?: string;
    name?: string;
    toolName?: string;
    calls?: { callId?: string; toolName?: string; args?: { subagentType?: string } }[];
    output?: { conversationSteps?: { assistantMessage?: { text?: string } }[] };
  };
};

async function lastTaskText(file: string, agent: string): Promise<string | undefined> {
  const names = new Map<string, string>();
  const texts = new Map<string, string>();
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
        names.clear();
        texts.clear();
        continue;
      }
      if (event.type === "actions.requested") {
        for (const call of event.data?.calls ?? []) {
          const name = call.args?.subagentType;
          if (call.toolName === "task" && call.callId && name) names.set(call.callId, name);
        }
        continue;
      }
      if (event.type === "subagent.called" && event.data?.callId && event.data.name) {
        names.set(event.data.callId, event.data.name);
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
      if (last !== "") texts.set(name, last);
    }
  } catch {
    return undefined;
  } finally {
    lines.close();
  }
  return texts.get(agent);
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

export type TalkTranscript = {
  id: string;
  items: TalkItem[];
  waiting: boolean;
};

type TalkLine = {
  type?: string;
  data?: { text?: string; name?: string; description?: string; finishReason?: string };
};

/** User lines, thoughts, specialist runs, and spoken replies for one session. */
export async function readTalk(sessionId: string): Promise<TalkTranscript | undefined> {
  if (!/^ses_[A-Za-z0-9]+$/.test(sessionId)) return undefined;
  const dir = await sessionsDir();
  const file = dir === undefined ? undefined : path.join(dir, sessionId, "events.ndjson");
  if (file === undefined || !existsSync(file)) return undefined;
  const items: TalkItem[] = [];
  let thought = "";
  let open = 0;
  const lines = readline.createInterface({
    input: createReadStream(file, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  try {
    for await (const line of lines) {
      if (!line.includes("message.received") && !line.includes("turn.started") && !line.includes("turn.completed") && !line.includes("reasoning.") && !line.includes("subagent.called") && !line.includes("message.completed") && !line.includes("session.waiting")) continue;
      let event: TalkLine;
      try {
        event = JSON.parse(line) as TalkLine;
      } catch {
        continue;
      }
      if (event.type === "message.received" && event.data?.text) {
        items.push({ kind: "user", text: clipTalk(event.data.text, 4000), name: "" });
      } else if (event.type === "turn.started") {
        open += 1;
      } else if (event.type === "reasoning.appended" && typeof event.data?.text === "string") {
        thought = event.data.text;
      } else if (event.type === "reasoning.completed") {
        if (thought.trim() !== "") items.push({ kind: "thought", text: clipTalk(thought.trim(), 1200), name: "" });
        thought = "";
      } else if (event.type === "subagent.called" && event.data?.name) {
        items.push({ kind: "run", text: event.data.description?.trim() || event.data.name, name: event.data.name });
      } else if (event.type === "message.completed" && event.data?.finishReason === "stop" && event.data.text) {
        const text = clipTalk(event.data.text, 4000);
        if (!items.some((item) => item.kind === "say" && item.text === text)) items.push({ kind: "say", text, name: "" });
      } else if (event.type === "turn.completed") {
        open = Math.max(0, open - 1);
      } else if (event.type === "session.waiting") {
        open = 0;
      }
    }
  } catch {
    return undefined;
  } finally {
    lines.close();
  }
  return { id: sessionId, items: items.slice(-200), waiting: open > 0 };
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
