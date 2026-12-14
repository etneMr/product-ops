import { createReadStream, existsSync } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

type HaltState = { open: number; since: string };

/** A stop click covers a turn that had already started and never closed. */
export function coveredByHalt(openSince: string, haltAt: string | undefined): boolean {
  return haltAt !== undefined && openSince !== "" && openSince <= haltAt;
}

export function noteTurn(state: HaltState, type: string | undefined, at: string | undefined): void {
  if (type === "turn.started") {
    state.open += 1;
    if (typeof at === "string" && at !== "") state.since = at;
    return;
  }
  if (type === "turn.completed" || type === "turn.failed") {
    state.open = Math.max(0, state.open - 1);
    if (state.open === 0) state.since = "";
    return;
  }
  if (type === "session.waiting" || type === "session.completed" || type === "session.failed") {
    state.open = 0;
    state.since = "";
  }
}

export async function readHaltAt(eventsFile: string): Promise<string | undefined> {
  try {
    const raw = await readFile(path.join(path.dirname(eventsFile), "halt.json"), "utf8");
    const parsed = JSON.parse(raw) as { at?: unknown };
    return typeof parsed.at === "string" && parsed.at !== "" ? parsed.at : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The in-memory turn is already gone, but the log still has an open
 * `turn.started` from a dead owner. Mark the session stopped so the desk
 * stops saying it is running, and drop the leftover RUNNING row.
 */
async function sessionsDir(): Promise<string | undefined> {
  const base = fileURLToPath(new URL("../../.agent-serve", import.meta.url));
  if (!existsSync(base)) return undefined;
  for (const name of await readdir(base)) {
    const dir = path.join(base, name, "sessions");
    if (existsSync(dir)) return dir;
  }
  return undefined;
}

export async function haltOpenSession(sessionId: string, sessionsDirectory?: string): Promise<boolean> {
  if (!/^ses_[A-Za-z0-9]+$/.test(sessionId)) return false;
  const dir = sessionsDirectory ?? await sessionsDir();
  if (dir === undefined) return false;
  const eventsFile = path.join(dir, sessionId, "events.ndjson");
  const since = await openSince(eventsFile);
  if (since === "") return false;
  if (await ownerAlive(path.join(dir, "..", "runner", "index.db"), sessionId)) return false;
  const at = new Date().toISOString();
  await writeFile(path.join(dir, sessionId, "halt.json"), `${JSON.stringify({ at })}\n`, "utf8");
  releaseDeadRun(path.join(dir, "..", "runner", "index.db"), sessionId, at);
  return true;
}

async function openSince(eventsFile: string): Promise<string> {
  const state: HaltState = { open: 0, since: "" };
  const lines = readline.createInterface({
    input: createReadStream(eventsFile, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  try {
    for await (const line of lines) {
      if (!line.includes("turn.started") && !line.includes("turn.completed") && !line.includes("turn.failed") && !line.includes("session.waiting") && !line.includes("session.completed") && !line.includes("session.failed")) continue;
      let event: { type?: string; at?: string };
      try {
        event = JSON.parse(line) as { type?: string; at?: string };
      } catch {
        continue;
      }
      noteTurn(state, event.type, event.at);
    }
  } catch {
    return "";
  } finally {
    lines.close();
  }
  return state.open > 0 ? state.since : "";
}

type AgentRow = { status: string; active_run_id: string | null; metadata_json: string };

function ownerPid(metadata: string): number | undefined {
  try {
    const parsed = JSON.parse(metadata) as { localRunOwner?: { pid?: unknown } };
    const pid = parsed.localRunOwner?.pid;
    return typeof pid === "number" && Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : "";
    return code !== "ESRCH" && code !== "EINVAL";
  }
}

async function ownerAlive(dbFile: string, sessionId: string): Promise<boolean> {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbFile, { readOnly: true });
    const row = db.prepare("SELECT metadata_json FROM agents WHERE agent_id = ?").get(sessionId) as { metadata_json?: string } | undefined;
    const pid = row?.metadata_json === undefined ? undefined : ownerPid(row.metadata_json);
    return pid !== undefined && pidAlive(pid);
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

function releaseDeadRun(dbFile: string, sessionId: string, at: string): void {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbFile);
    db.exec("PRAGMA busy_timeout = 2000");
    const row = db.prepare("SELECT status, active_run_id, metadata_json FROM agents WHERE agent_id = ?").get(sessionId) as AgentRow | undefined;
    if (row === undefined || row.active_run_id === null || row.active_run_id === "") return;
    const pid = ownerPid(row.metadata_json);
    if (pid !== undefined && pidAlive(pid)) return;
    let metadata = row.metadata_json;
    try {
      const parsed = JSON.parse(metadata) as Record<string, unknown>;
      delete parsed.localRunOwner;
      metadata = JSON.stringify(parsed);
    } catch {
      return;
    }
    db.exec("BEGIN");
    db.prepare(
      "UPDATE runs SET status = 'CANCELLED', error_code = 'orphaned_process', cancelled_at = ?, updated_at = ? WHERE run_id = ? AND status = 'RUNNING'",
    ).run(at, at, row.active_run_id);
    db.prepare(
      "UPDATE agents SET status = 'IDLE', active_run_id = NULL, metadata_json = ?, updated_at = ? WHERE agent_id = ?",
    ).run(metadata, at, sessionId);
    db.exec("COMMIT");
  } catch {
    try {
      db?.exec("ROLLBACK");
    } catch {
      /* no transaction open */
    }
  } finally {
    db?.close();
  }
}
