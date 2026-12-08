import { createReadStream, existsSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { relayStatus } from "./relay-runner";

/** A session quiet for this long is not still running a bot. */
const FRESH_MS = 15 * 60 * 1000;

export const BOTS = [
  { id: "find-bug", label: "find-bug" },
  { id: "check-bug", label: "check-bug" },
  { id: "summarize-report", label: "summarize-report" },
  { id: "prd-digest", label: "prd-digest" },
  { id: "lark-relay", label: "lark-relay" },
] as const;

const IDS = new Set<string>(BOTS.map((bot) => bot.id));

export type BotSnapshot = { id: string; label: string; state: "running" | "free" };

type TraceEvent = {
  type?: string;
  turnId?: string;
  data?: { callId?: string; name?: string };
};

let cached: { at: number; rows: BotSnapshot[] } | undefined;

export async function readBotRoster(): Promise<BotSnapshot[]> {
  if (cached !== undefined && Date.now() - cached.at < 2000) return cached.rows;
  const running = new Set<string>();
  const phase = relayStatus().phase;
  if (phase === "starting" || phase === "ready") running.add("lark-relay");
  const dir = await sessionsDir();
  if (dir !== undefined) {
    const now = Date.now();
    const names = await readdir(dir);
    const found = await Promise.all(names.map((name) => openBotIds(path.join(dir, name, "events.ndjson"), now)));
    for (const ids of found) for (const id of ids) running.add(id);
  }
  const rows = BOTS.map((bot) => ({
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

async function openBotIds(file: string, now: number): Promise<string[]> {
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
      if (event.type === "subagent.called" && callId && event.data?.name && IDS.has(event.data.name)) {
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
