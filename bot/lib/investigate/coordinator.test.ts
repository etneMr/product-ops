import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryKv } from "@grok/agent-sdk/kv";
import { createIncidentStore } from "../incident-store";
import type { IncomingMessage } from "../contracts";
import type { Branch } from "./branch";
import { runBranch } from "./branch";
import { investigate, type CoordinatorDeps } from "./coordinator";
import { planBranches } from "./plan";

const CHAT = "oc_chat1";
const NOW = () => new Date("2026-12-15T03:00:00.000Z");

function msg(id: string, content: string): IncomingMessage {
  return {
    schemaVersion: 1, chatId: CHAT, messageId: id, sender: { id: "ou_a", name: "A", type: "user" },
    createdAt: "2026-12-15T01:00:00.000Z", messageType: "text", content, resources: [], deleted: false, edited: false,
    ingestedAt: "2026-12-15T02:00:00.000Z",
  };
}

async function setup(content: string, resolved = true) {
  const kv = createMemoryKv();
  const store = createIncidentStore({ kv, holder: "boot1", now: NOW });
  const m = msg("om_1", content);
  const ing = await store.ingest(m);
  let { incident } = await store.openIncident(ing.conversationKey, { actor: "host", reason: "bug", inputIds: ["om_1"] });
  if (resolved) incident = await store.setProject(incident.incidentId, { status: "resolved", project: "web" }, incident.stateVersion);
  incident = (await store.transition(incident.incidentId, { to: "triaged", actor: "host", reason: "t", expectedVersion: incident.stateVersion })).incident;
  return { kv, store, incidentId: incident.incidentId, messages: [m] };
}

const ok = (id: Branch["id"]): Branch => ({ id, run: async () => [{ source: id, excerpt: `${id} ok`, provenance: `${id} adapter`, status: "success" }] });
const failing = (id: Branch["id"], message: string): Branch => ({ id, retries: 1, run: async () => { throw new Error(message); } });

function deps(s: Awaited<ReturnType<typeof setup>>, branches: CoordinatorDeps["branches"], extra: Partial<CoordinatorDeps> = {}): CoordinatorDeps {
  return { store: s.store, branches, loadMessages: async () => s.messages, prdMapped: () => true, sourceReady: () => true, now: NOW, ...extra };
}

test("plan picks branches only the data can justify", () => {
  const base = { incident: { project: { status: "resolved", project: "web" } } as never, prdMapped: false, sourceReady: false };
  assert.deepEqual(planBranches({ ...base, messages: [msg("a", "checkout broke")] }).map((p) => p.branch), ["lark"]);
  const full = planBranches({
    ...base, prdMapped: true, sourceReady: true,
    messages: [msg("a", "see https://project.larksuite.com/onjs37/story/detail/42\n  at Foo.bar (app.js:1:2)")],
  });
  assert.deepEqual(full.map((p) => p.branch), ["lark", "meegle", "prd", "source", "log"]);
  const unresolved = planBranches({ ...base, incident: { project: { status: "unresolved" } } as never, prdMapped: true, sourceReady: true, messages: [msg("a", "x")] });
  assert.deepEqual(unresolved.map((p) => p.branch), ["lark"]);
});

test("without a project the source branch still runs when it can pick repositories", async () => {
  const s = await setup("không gửi được ảnh", false);
  const seen: (string | undefined)[] = [];
  const source: Branch = { id: "source", run: async ({ project }) => (seen.push(project), [{ source: "repo:x", excerpt: "x", provenance: "map", status: "success" }]) };
  const out = await investigate(s.incidentId, deps(s, { lark: ok("lark"), source }, { sourceWithoutProject: true, resolveProject: async () => undefined }));
  assert.deepEqual(seen, [undefined]);
  assert.equal(out.state, "reported");

  const none = await setup("không gửi được ảnh", false);
  const empty = await investigate(none.incidentId, deps(none, { lark: ok("lark"), source: failing("source", "boom") }, { sourceWithoutProject: true }));
  assert.equal(empty.state, "needs_input");

  const off = await setup("không gửi được ảnh", false);
  assert.ok(!(await investigate(off.incidentId, deps(off, { lark: ok("lark"), source }))).ran.includes("source"));
});

test("timeout and unauthorized become missing evidence, not conclusions", async () => {
  const s = await setup("TypeError: x\n  at Foo.bar (a.js:1:1)\nhttps://project.larksuite.com/onjs37/story/detail/7");
  const slow: Branch = { id: "meegle", timeoutMs: 20, retries: 0, run: () => new Promise(() => undefined) };
  const out = await investigate(s.incidentId, deps(s, { lark: ok("lark"), meegle: slow, prd: failing("prd", "401 Unauthorized"), source: failing("source", "graph exploded"), log: ok("log") }));
  const items = await Promise.all(out.evidenceIds.map((id) => s.store.getEvidence(id)));
  const status = Object.fromEntries(items.map((e) => [e!.type, e!.status]));
  assert.equal(status.meegle, "missing");
  assert.equal(status.prd, "missing");
  assert.equal(status.source, "error");
  assert.match(items.find((e) => e!.type === "meegle")!.excerpt, /timeout/);
  assert.match(items.find((e) => e!.type === "prd")!.excerpt, /unauthorized/);
  assert.equal(out.state, "reported");
  assert.deepEqual(out.gaps.sort(), ["meegle", "prd", "source"]);
  assert.ok(out.evidenceIds.some((e) => e.includes(":lark:")) && out.evidenceIds.some((e) => e.includes(":log:")));
});

test("a failing branch keeps the evidence other branches saved", async () => {
  const s = await setup("TypeError: x\n  at Foo.bar (a.js:1:1)");
  const out = await investigate(s.incidentId, deps(s, { lark: ok("lark"), prd: failing("prd", "boom"), source: ok("source"), log: ok("log") }));
  const stored = await Promise.all(out.evidenceIds.map((id) => s.store.getEvidence(id)));
  const byType = Object.fromEntries(stored.map((e) => [e!.type, e!.status]));
  assert.equal(byType.lark, "success");
  assert.equal(byType.prd, "error");
  assert.equal(byType.source, "success");
  assert.equal(byType.log, "success");
});

test("malformed output is an error item and is not retried", async () => {
  const s = await setup("checkout broke");
  let calls = 0;
  const bad: Branch = { id: "lark", retries: 3, run: async () => { calls++; return [{ nope: true }]; } };
  const out = await investigate(s.incidentId, deps(s, { lark: bad }));
  assert.equal(calls, 1);
  assert.ok(out.gaps.includes("lark"));
});

test("unresolved project stops at needs_input, still keeps thread evidence", async () => {
  const s = await setup("checkout broke", false);
  const out = await investigate(s.incidentId, deps(s, { lark: ok("lark") }));
  assert.equal(out.state, "needs_input");
  assert.equal(out.evidenceIds.length, 1);
});

test("restart after a crash mid-investigation skips branches that already have evidence", async () => {
  const s = await setup("TypeError: x\n  at Foo.bar (a.js:1:1)");
  let inc = (await s.store.getIncident(s.incidentId))!;
  inc = (await s.store.transition(s.incidentId, { to: "investigating", actor: "t", reason: "start", expectedVersion: inc.stateVersion })).incident;
  // The crashed run saved the lark evidence and nothing else.
  const items = await runBranch({ branch: ok("lark"), incident: inc, messages: s.messages, project: "web", now: NOW });
  for (const i of items) await s.store.saveEvidence(i);
  await s.store.attachEvidence(s.incidentId, items.map((i) => i.evidenceId), inc.stateVersion);
  const calls: string[] = [];
  const track = (b: Branch): Branch => ({ ...b, run: async (c) => { calls.push(b.id); return b.run(c); } });
  const out = await investigate(s.incidentId, deps(s, { lark: track(ok("lark")), source: track(ok("source")), log: track(ok("log")) }));
  assert.ok(!calls.includes("lark"), `reran ${calls}`);
  assert.deepEqual(out.skipped, ["lark"]);
  assert.deepEqual(out.ran, ["prd", "source", "log"]);
  assert.equal(out.state, "reported");
});

test("branches cannot reach send tools: adapters get only context and a signal", async () => {
  const s = await setup("checkout broke");
  let keys: string[] = [];
  await investigate(s.incidentId, deps(s, { lark: { id: "lark", run: async (c) => { keys = Object.keys(c).sort(); return []; } } }));
  assert.deepEqual(keys, ["evidence", "incident", "messages", "project", "signal"]); // evidence = read-only copies of earlier findings
});

test("a project named late from the first branches' evidence unlocks the source and PRD branches", async () => {
  const s = await setup("checkout broke", false);
  const ran: string[] = [];
  let sawEvidence = 0;
  const branches = {
    lark: { id: "lark" as const, run: async () => (ran.push("lark"), [{ source: "lark:x", excerpt: "thread", provenance: "p", status: "success" as const }]) },
    source: { id: "source" as const, run: async (c: { project?: string }) => (ran.push(`source:${c.project}`), [{ source: "repo:p", excerpt: "code", provenance: "p", status: "success" as const }]) },
  };
  const d = deps(s, branches);
  const out = await investigate(s.incidentId, { ...d, sourceReady: async (p: string) => p === "web", resolveProject: async ({ evidence }) => ((sawEvidence = evidence.length), "web") });
  assert.deepEqual(ran, ["lark", "source:web"]);
  assert.equal(sawEvidence, 1);
  assert.equal(out.state, "reported");
});
