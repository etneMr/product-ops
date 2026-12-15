import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryKv } from "@grok/agent-sdk/kv";
import type { IncomingMessage } from "../contracts";
import { createIncidentStore } from "../incident-store";
import { runBranch, type Branch, type BranchId } from "./branch";
import { investigate } from "./coordinator";
import { planBranches } from "./plan";

type Adapter = { kind: "ok" | "throw" | "timeout" | "malformed" | "empty" | "conflict" | "flaky" | "absent"; message?: string };
type Case = {
  id: string;
  group: string;
  critical: boolean;
  messages: (string | { text: string; deleted?: boolean })[];
  project: "web" | "unresolved" | "ambiguous";
  prdMapped: boolean;
  sourceReady: boolean;
  adapters?: Partial<Record<BranchId, Adapter>>;
  prior?: BranchId[];
  expect: {
    branches: BranchId[];
    skipped?: BranchId[];
    state: string;
    status?: Partial<Record<BranchId, string>>;
    excerpt?: Partial<Record<BranchId, string>>;
    calls?: Partial<Record<BranchId, number>>;
    notCalled?: BranchId[];
  };
};

const golden = JSON.parse(readFileSync(new URL("./fixtures/investigate-golden.json", import.meta.url), "utf8")) as { cases: Case[] };
const NOW = () => new Date("2026-12-15T03:00:00.000Z");
const CHAT = "oc_golden";

function message(i: number, c: Case["messages"][number]): IncomingMessage {
  const m = typeof c === "string" ? { text: c } : c;
  return {
    schemaVersion: 1, chatId: CHAT, messageId: `om_${i}`, sender: { id: "ou_a", name: "A", type: "user" },
    createdAt: "2026-12-15T01:00:00.000Z", messageType: "text", content: m.text, resources: [],
    deleted: "deleted" in m ? Boolean(m.deleted) : false, edited: false, ingestedAt: "2026-12-15T02:00:00.000Z",
  };
}

function adapter(id: BranchId, spec: Adapter | undefined, calls: Record<string, number>): Branch | undefined {
  const kind = spec?.kind ?? "ok";
  if (kind === "absent") return undefined;
  const finding = (status: "success" | "conflict" = "success") => [{ source: id, excerpt: `${id} data`, provenance: `${id} adapter`, status }];
  return {
    id,
    timeoutMs: kind === "timeout" ? 20 : undefined,
    run: async () => {
      calls[id] = (calls[id] ?? 0) + 1;
      switch (kind) {
        case "throw": throw new Error(spec?.message ?? "failed");
        case "timeout": return new Promise(() => undefined);
        case "malformed": return [{ nope: true }];
        case "empty": return [];
        case "conflict": return finding("conflict");
        case "flaky": if (calls[id] === 1) throw new Error("connection reset"); return finding();
        default: return finding();
      }
    },
  };
}

async function run(c: Case) {
  const kv = createMemoryKv();
  const store = createIncidentStore({ kv, holder: "boot1", now: NOW });
  const messages = c.messages.map((m, i) => message(i + 1, m));
  const ing = await store.ingest(messages[0]);
  for (const m of messages.slice(1)) await store.ingest(m);
  let { incident } = await store.openIncident(ing.conversationKey, { actor: "host", reason: "bug", inputIds: ["om_1"] });
  if (c.project === "web") incident = await store.setProject(incident.incidentId, { status: "resolved", project: "web" }, incident.stateVersion);
  if (c.project === "ambiguous") incident = await store.setProject(incident.incidentId, { status: "ambiguous" }, incident.stateVersion);
  incident = (await store.transition(incident.incidentId, { to: "triaged", actor: "host", reason: "t", expectedVersion: incident.stateVersion })).incident;

  if (c.prior?.length) {
    incident = (await store.transition(incident.incidentId, { to: "investigating", actor: "host", reason: "start", expectedVersion: incident.stateVersion })).incident;
    for (const b of c.prior) {
      const items = await runBranch({ branch: adapter(b, undefined, {})!, incident, messages, project: "web", now: NOW });
      for (const i of items) await store.saveEvidence(i);
      incident = await store.attachEvidence(incident.incidentId, items.map((i) => i.evidenceId), incident.stateVersion);
    }
  }

  const calls: Record<string, number> = {};
  const branches: Partial<Record<BranchId, Branch>> = {};
  for (const id of ["lark", "meegle", "prd", "source", "log"] as BranchId[]) {
    const a = adapter(id, c.adapters?.[id], calls);
    if (a) branches[id] = a;
  }
  const out = await investigate(incident.incidentId, {
    store, branches, now: NOW,
    loadMessages: async () => messages,
    prdMapped: () => c.prdMapped,
    sourceReady: () => c.sourceReady,
  });
  const status: Record<string, string> = {};
  const excerpt: Record<string, string> = {};
  for (const id of out.evidenceIds) {
    const e = (await store.getEvidence(id))!;
    if (!(e.type in status)) { status[e.type] = e.status; excerpt[e.type] = e.excerpt; }
  }
  return { out, status, excerpt, calls, store };
}

assert.ok(golden.cases.length >= 20, "Phase 3 needs at least 20 cases");

for (const c of golden.cases) {
  test(`${c.critical ? "[critical] " : ""}${c.id}`, async () => {
    const { out, status, excerpt, calls } = await run(c);
    assert.deepEqual(out.ran, c.expect.branches, "branches run");
    if (c.expect.skipped) assert.deepEqual(out.skipped, c.expect.skipped, "branches skipped");
    assert.equal(out.state, c.expect.state, "final state");
    for (const [b, s] of Object.entries(c.expect.status ?? {})) assert.equal(status[b], s, `${b} status`);
    for (const [b, text] of Object.entries(c.expect.excerpt ?? {})) assert.match(excerpt[b] ?? "", new RegExp(text), `${b} excerpt`);
    for (const [b, n] of Object.entries(c.expect.calls ?? {})) assert.equal(calls[b], n, `${b} call count`);
    for (const b of c.expect.notCalled ?? []) assert.equal(calls[b] ?? 0, 0, `${b} must not run`);
    // A branch that produced nothing usable is never reported as a fact.
    for (const g of out.gaps) assert.ok(["missing", "error"].includes(status[g]), `${g} gap has failure status`);
  });
}

test("golden: unresolved or ambiguous project never reaches reported", async () => {
  for (const c of golden.cases.filter((x) => x.project !== "web")) {
    const { out } = await run(c);
    assert.equal(out.state, "needs_input", c.id);
  }
});

test("replay: the same case gives the same branches, statuses and evidence ids", async () => {
  const c = golden.cases.find((x) => x.id === "fail-09-one-failure-keeps-other-evidence")!;
  const a = await run(c);
  const b = await run(c);
  assert.deepEqual(a.out.evidenceIds, b.out.evidenceIds);
  assert.deepEqual(a.status, b.status);
});

test("evidence is immutable: the same id with other content is refused", async () => {
  const c = golden.cases[0];
  const { store, out } = await run(c);
  const stored = (await store.getEvidence(out.evidenceIds[0]))!;
  await assert.rejects(() => store.saveEvidence({ ...stored, excerpt: "rewritten" }), /immutable/);
});

test("investigate refuses an incident that is not waiting for work", async () => {
  const c = golden.cases[0];
  const { store, out } = await run(c);
  assert.equal(out.state, "reported");
  await assert.rejects(() => investigate(out.incidentId, { store, branches: {}, loadMessages: async () => [], prdMapped: () => false, sourceReady: () => false }), /nothing to investigate/);
});

test("finding environment is kept in the evidence scope", async () => {
  const kv = createMemoryKv();
  const store = createIncidentStore({ kv, now: NOW });
  const m = message(1, "x");
  const ing = await store.ingest(m);
  const { incident } = await store.openIncident(ing.conversationKey, { actor: "h", reason: "r" });
  const items = await runBranch({
    branch: { id: "log", run: async () => [{ source: "log", excerpt: "e", provenance: "p", environment: "prod" }] },
    incident, messages: [m], project: "web", now: NOW,
  });
  assert.equal(items[0].scope.environment, "prod");
  assert.equal(items[0].scope.project, "web");
});

test("plan is pure: same input, same output, input untouched", () => {
  const input = { incident: { project: { status: "resolved", project: "web" } } as never, messages: [message(1, "  at A.b (x.js:1:1)")], prdMapped: true, sourceReady: true };
  const snapshot = JSON.stringify(input);
  assert.deepEqual(planBranches(input), planBranches(input));
  assert.equal(JSON.stringify(input), snapshot);
});
