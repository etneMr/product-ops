import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { coveredByHalt, haltOpenSession, noteTurn } from "./session-halt";

test("a stop covers only the turn that was already open", () => {
  assert.equal(coveredByHalt("2026-12-11T08:37:40.000Z", "2026-12-11T09:00:00.000Z"), true);
  assert.equal(coveredByHalt("2026-12-11T09:05:00.000Z", "2026-12-11T09:00:00.000Z"), false);
  assert.equal(coveredByHalt("", "2026-12-11T09:00:00.000Z"), false);
  assert.equal(coveredByHalt("2026-12-11T08:37:40.000Z", undefined), false);
});

test("a later turn stays open after an older one closed", () => {
  const state = { open: 0, since: "" };
  noteTurn(state, "turn.started", "2026-12-11T08:00:00.000Z");
  noteTurn(state, "turn.failed", "2026-12-11T08:01:00.000Z");
  noteTurn(state, "turn.started", "2026-12-11T08:02:00.000Z");
  assert.equal(state.open, 1);
  assert.equal(state.since, "2026-12-11T08:02:00.000Z");
  noteTurn(state, "session.waiting", "2026-12-11T08:03:00.000Z");
  assert.equal(state.open, 0);
  assert.equal(state.since, "");
});

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "session-halt-"));
  await mkdir(path.join(root, "sessions"), { recursive: true });
  await mkdir(path.join(root, "runner"), { recursive: true });
  const db = new DatabaseSync(path.join(root, "runner", "index.db"));
  db.exec(`
    CREATE TABLE agents (
      agent_id TEXT PRIMARY KEY,
      status TEXT,
      active_run_id TEXT,
      metadata_json TEXT,
      updated_at TEXT
    );
    CREATE TABLE runs (
      run_id TEXT PRIMARY KEY,
      status TEXT,
      error_code TEXT,
      cancelled_at TEXT,
      updated_at TEXT
    );
  `);
  db.close();
  return path.join(root, "sessions");
}

async function writeOpenSession(sessions: string, sessionId: string, startedAt: string): Promise<void> {
  const dir = path.join(sessions, sessionId);
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "events.ndjson"),
    `${JSON.stringify({ type: "turn.started", at: startedAt })}\n`,
    "utf8",
  );
}

function seedRun(sessions: string, sessionId: string, pid: number | undefined, runId: string): void {
  const db = new DatabaseSync(path.join(sessions, "..", "runner", "index.db"));
  const metadata = pid === undefined ? {} : { localRunOwner: { pid } };
  db.prepare(
    "INSERT INTO agents (agent_id, status, active_run_id, metadata_json, updated_at) VALUES (?, 'RUNNING', ?, ?, ?)",
  ).run(sessionId, runId, JSON.stringify(metadata), new Date().toISOString());
  db.prepare(
    "INSERT INTO runs (run_id, status, error_code, cancelled_at, updated_at) VALUES (?, 'RUNNING', NULL, NULL, ?)",
  ).run(runId, new Date().toISOString());
  db.close();
}

function readRun(sessions: string, sessionId: string): { status: string; active_run_id: string | null; runStatus: string | null } {
  const db = new DatabaseSync(path.join(sessions, "..", "runner", "index.db"), { readOnly: true });
  const agent = db.prepare("SELECT status, active_run_id FROM agents WHERE agent_id = ?").get(sessionId) as {
    status: string;
    active_run_id: string | null;
  };
  const run = agent.active_run_id === null
    ? db.prepare("SELECT status FROM runs WHERE run_id = ?").get("run_dead") as { status: string } | undefined
    : db.prepare("SELECT status FROM runs WHERE run_id = ?").get(agent.active_run_id) as { status: string } | undefined;
  const dead = db.prepare("SELECT status FROM runs WHERE run_id = ?").get("run_dead") as { status: string } | undefined;
  db.close();
  return {
    status: agent.status,
    active_run_id: agent.active_run_id,
    runStatus: dead?.status ?? run?.status ?? null,
  };
}

test("orphan open session is halted and the dead runner row is released", async () => {
  const sessions = await makeRoot();
  const sessionId = "ses_deadowner01";
  await writeOpenSession(sessions, sessionId, "2026-12-13T10:00:00.000Z");
  seedRun(sessions, sessionId, 999_999_999, "run_dead");
  assert.equal(await haltOpenSession(sessionId, sessions), true);
  const halt = JSON.parse(await readFile(path.join(sessions, sessionId, "halt.json"), "utf8")) as { at?: string };
  assert.equal(typeof halt.at, "string");
  const row = readRun(sessions, sessionId);
  assert.equal(row.status, "IDLE");
  assert.equal(row.active_run_id, null);
  assert.equal(row.runStatus, "CANCELLED");
});

test("live owner is left running", async () => {
  const sessions = await makeRoot();
  const sessionId = "ses_liveowner01";
  await writeOpenSession(sessions, sessionId, "2026-12-13T10:00:00.000Z");
  seedRun(sessions, sessionId, process.pid, "run_live");
  assert.equal(await haltOpenSession(sessionId, sessions), false);
  const db = new DatabaseSync(path.join(sessions, "..", "runner", "index.db"), { readOnly: true });
  const agent = db.prepare("SELECT status, active_run_id FROM agents WHERE agent_id = ?").get(sessionId) as {
    status: string;
    active_run_id: string | null;
  };
  db.close();
  assert.equal(agent.status, "RUNNING");
  assert.equal(agent.active_run_id, "run_live");
});

test("closed session is not halted", async () => {
  const sessions = await makeRoot();
  const sessionId = "ses_closed0001";
  const dir = path.join(sessions, sessionId);
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "events.ndjson"),
    [
      JSON.stringify({ type: "turn.started", at: "2026-12-13T10:00:00.000Z" }),
      JSON.stringify({ type: "turn.completed", at: "2026-12-13T10:01:00.000Z" }),
    ].join("\n") + "\n",
    "utf8",
  );
  assert.equal(await haltOpenSession(sessionId, sessions), false);
});

test("invalid session id is rejected", async () => {
  const sessions = await makeRoot();
  assert.equal(await haltOpenSession("../etc/passwd", sessions), false);
  assert.equal(await haltOpenSession("ses_bad/id", sessions), false);
});

test("second halt of the same orphan stays safe", async () => {
  const sessions = await makeRoot();
  const sessionId = "ses_deadowner02";
  await writeOpenSession(sessions, sessionId, "2026-12-13T10:00:00.000Z");
  seedRun(sessions, sessionId, 999_999_998, "run_dead");
  assert.equal(await haltOpenSession(sessionId, sessions), true);
  assert.equal(await haltOpenSession(sessionId, sessions), true);
  const row = readRun(sessions, sessionId);
  assert.equal(row.status, "IDLE");
  assert.equal(row.active_run_id, null);
});
