import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryKv, type HostKvApi } from "@grok/agent-sdk/kv";
import { ContractError, parseContract } from "./contracts";
import { createIncidentStore, type ReportDraft } from "./incident-store";
import { applyTransition, InvalidTransitionError, MAX_RETRIES, StaleVersionError } from "./incident-state";
import { conversationKey } from "./idempotency";

const CHAT = "oc_chat1";
const OWNER = "ou_owner";

function clock(start = "2026-12-15T02:00:00.000Z") {
  let t = Date.parse(start);
  return { now: () => new Date(t), advance: (ms: number) => (t += ms) };
}

/** Plain HostKvApi without CAS: the shape the agent-facing host.kv has. */
function plainKv(): HostKvApi {
  const inner = createMemoryKv();
  return { get: (key) => inner.get(key), put: (key, v) => inner.put(key, v), delete: (key) => inner.delete(key) };
}

function message(id: string, extra: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    chatId: CHAT,
    messageId: id,
    sender: { id: "ou_a", name: "A", type: "user" },
    createdAt: "2026-12-15T01:00:00.000Z",
    messageType: "text",
    content: `login fails ${id}`,
    ingestedAt: "2026-12-15T02:00:00.000Z",
    ...extra,
  };
}

function draft(summary: string): ReportDraft {
  return {
    investigationVersion: 1,
    summary,
    facts: [{ text: "Login returns 500", evidenceIds: ["ev_1"] }],
    missing: ["server log"],
    hypotheses: [{ text: "token expiry", confidence: 0.4 }],
    codeAreas: ["auth/session.ts"],
    nextAction: "check auth logs",
    approvalActions: [],
    refs: { chatIds: [CHAT], threadIds: [], rootMessageIds: ["om_1"], messageIds: ["om_1"] },
  };
}

/** One full pass over the same events: ingest -> incident -> investigate -> report -> deliver. */
async function runScenario(kv: HostKvApi, holder: string) {
  const store = createIncidentStore({ kv, holder, now: clock().now });
  const ingested = await store.ingest(message("om_1"));
  const { incident } = await store.openIncident(ingested.conversationKey, { actor: "host", reason: "bug candidate", inputIds: ["om_1"] });
  let inc = incident;
  for (const [to, key] of [
    ["triaged", "poll1:triaged"],
    ["investigating", "poll1:investigating"],
  ] as const) {
    inc = (await store.transition(inc.incidentId, { to, actor: "host", reason: to, expectedVersion: inc.stateVersion, inputIds: ["om_1"], idempotencyKey: key })).incident;
  }
  const saved = await store.saveReport(inc.incidentId, draft("Login 500 after deploy"), inc.stateVersion);
  inc = (await store.transition(inc.incidentId, { to: "reported", actor: "host", reason: "report v1", expectedVersion: saved.incident.stateVersion, outputIds: [`report:${saved.report.reportVersion}`], idempotencyKey: "poll1:reported" })).incident;
  const delivery = await store.claimDelivery(inc.incidentId, saved.report.reportVersion, OWNER);
  if (delivery.claimed) await store.finishDelivery(delivery.key, { ok: true, externalId: "om_sent" });
  return { store, inc, ingested, saved, delivery };
}

test("contracts refuse unknown schema versions and malformed records", () => {
  assert.throws(() => parseContract("IncomingMessage", { ...message("om_1"), schemaVersion: 2 }), ContractError);
  assert.throws(() => parseContract("IncomingMessage", { ...message("om_1"), chatId: "" }), ContractError);
  assert.throws(() => parseContract("PersonalReport", { schemaVersion: 1 }), ContractError);
  const parsed = parseContract("IncomingMessage", message("om_1"));
  assert.deepEqual(parsed.resources, []);
  assert.equal(parsed.deleted, false);
});

test("state machine refuses invalid transitions, stale versions and retries past the cap", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: clock().now });
  const { incident } = await store.openIncident(`msg:${CHAT}:om_1`, { actor: "host", reason: "open" });
  const at = "2026-12-15T02:00:00.000Z";
  assert.throws(() => applyTransition(incident, { to: "reported", actor: "host", reason: "skip", expectedVersion: 1, at }), InvalidTransitionError);
  assert.throws(() => applyTransition(incident, { to: "triaged", actor: "host", reason: "old", expectedVersion: 0, at }), StaleVersionError);
  await assert.rejects(store.transition(incident.incidentId, { to: "closed", actor: "host", reason: "x", expectedVersion: 7 }), StaleVersionError);

  let inc = (await store.transition(incident.incidentId, { to: "triaged", actor: "host", reason: "t", expectedVersion: 1 })).incident;
  inc = (await store.transition(inc.incidentId, { to: "investigating", actor: "host", reason: "i", expectedVersion: inc.stateVersion })).incident;
  for (let i = 0; i < MAX_RETRIES; i += 1) {
    inc = (await store.transition(inc.incidentId, { to: "failed_retryable", actor: "host", reason: "timeout", failure: "lark timeout", expectedVersion: inc.stateVersion })).incident;
    inc = (await store.transition(inc.incidentId, { to: "investigating", actor: "host", reason: "retry", expectedVersion: inc.stateVersion })).incident;
  }
  await assert.rejects(
    store.transition(inc.incidentId, { to: "failed_retryable", actor: "host", reason: "timeout", failure: "again", expectedVersion: inc.stateVersion }),
    InvalidTransitionError,
  );
  inc = (await store.transition(inc.incidentId, { to: "failed_terminal", actor: "host", reason: "cap", failure: "retry cap", expectedVersion: inc.stateVersion })).incident;
  await assert.rejects(store.transition(inc.incidentId, { to: "investigating", actor: "host", reason: "x", expectedVersion: inc.stateVersion }), InvalidTransitionError);
  // Every accepted transition is audited with from/to/actor/version.
  assert.equal(inc.history.at(-1)?.from, "investigating");
  assert.equal(inc.history.at(-1)?.to, "failed_terminal");
  assert.equal(inc.history.at(-1)?.stateVersion, inc.stateVersion);
});

test("concurrent writers on the same version: one wins, the other is stale", async () => {
  for (const kv of [createMemoryKv(), plainKv()]) {
    const store = createIncidentStore({ kv, now: clock().now });
    const { incident } = await store.openIncident(`msg:${CHAT}:om_1`, { actor: "host", reason: "open" });
    const results = await Promise.allSettled([
      store.transition(incident.incidentId, { to: "triaged", actor: "a", reason: "a", expectedVersion: 1 }),
      store.transition(incident.incidentId, { to: "closed", actor: "b", reason: "b", expectedVersion: 1 }),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    assert.ok(rejected.reason instanceof StaleVersionError);
  }
});

test("replaying the same events creates no duplicate incident, report or delivery", async () => {
  for (const kv of [createMemoryKv(), plainKv()]) {
    const first = await runScenario(kv, "boot_1");
    const second = await runScenario(kv, "boot_2");
    assert.equal(first.ingested.fresh, true);
    assert.equal(second.ingested.fresh, false);
    assert.equal(second.inc.incidentId, first.inc.incidentId);
    assert.equal(second.inc.stateVersion, first.inc.stateVersion);
    assert.equal(second.inc.history.length, first.inc.history.length);
    assert.equal(second.saved.created, false);
    assert.equal(second.saved.report.reportVersion, 1);
    assert.equal(first.delivery.claimed, true);
    assert.equal(second.delivery.claimed, false);
    assert.equal((await second.store.getDelivery(first.delivery.key))?.status, "sent");
    assert.equal((await second.store.listResumable()).length, 0);
  }
});

test("restart resumes non-terminal investigations only, honouring live leases", async () => {
  const kv = createMemoryKv();
  const c = clock();
  const before = createIncidentStore({ kv, holder: "boot_old", now: c.now });

  const open = async (id: string) => (await before.openIncident(`msg:${CHAT}:${id}`, { actor: "host", reason: "open" })).incident;
  const step = async (incidentId: string, to: Parameters<typeof before.transition>[1]["to"]) => {
    const cur = (await before.getIncident(incidentId))!;
    return (await before.transition(incidentId, { to, actor: "host", reason: to, expectedVersion: cur.stateVersion })).incident;
  };

  const running = await open("om_run");
  await step(running.incidentId, "triaged");
  const inv = await step(running.incidentId, "investigating");
  await before.claimInvestigation(running.incidentId, inv.stateVersion, 10 * 60_000);

  const waiting = await open("om_wait");
  await step(waiting.incidentId, "triaged");
  await step(waiting.incidentId, "needs_input");

  const done = await open("om_done");
  await step(done.incidentId, "closed");

  const fresh = await open("om_new");

  // Process dies. A new process on the same store, lease still live.
  const after = createIncidentStore({ kv, holder: "boot_new", now: c.now });
  assert.deepEqual((await after.listResumable()).map((i) => i.incidentId), [fresh.incidentId]);

  // Lease expires: the interrupted investigation is resumable, with its state intact.
  c.advance(11 * 60_000);
  const resumable = await after.listResumable();
  assert.deepEqual(new Set(resumable.map((i) => i.incidentId)), new Set([fresh.incidentId, running.incidentId]));
  const resumed = resumable.find((i) => i.incidentId === running.incidentId)!;
  assert.equal(resumed.state, "investigating");
  assert.equal(resumed.investigationVersion, 1);
  const reclaimed = await after.claimInvestigation(resumed.incidentId, resumed.stateVersion, 60_000);
  assert.equal(reclaimed.lease?.holder, "boot_new");
});

test("a top-level message that becomes a thread keeps one incident", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: clock().now });
  const root = await store.ingest(message("om_root"));
  assert.equal(root.conversationKey, `msg:${CHAT}:om_root`);
  const { incident } = await store.openIncident(root.conversationKey, { actor: "host", reason: "bug" });

  const reply = await store.ingest(message("om_reply", { threadId: "omt_1", rootMessageId: "om_root", content: "still failing" }));
  const threadKey = conversationKey({ schemaVersion: 1, kind: "thread", chatId: CHAT, threadId: "omt_1", aliases: [] });
  assert.equal(reply.conversationKey, threadKey);
  assert.equal(reply.incidentId, incident.incidentId);
  assert.equal(await store.resolveConversation(root.conversationKey), threadKey);

  const reopened = await store.openIncident(threadKey, { actor: "host", reason: "again" });
  assert.equal(reopened.created, false);
  assert.equal(reopened.incident.incidentId, incident.incidentId);
  assert.deepEqual(reopened.incident.conversationKeys, [root.conversationKey, threadKey]);

  // A different thread in the same chat is a different conversation.
  const other = await store.ingest(message("om_x", { threadId: "omt_2", rootMessageId: "om_other" }));
  assert.equal(other.incidentId, undefined);
});

test("message revisions: replay is a no-op, edits and deletes are new events", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: clock().now });
  assert.equal((await store.ingest(message("om_1"))).fresh, true);
  assert.equal((await store.ingest(message("om_1"))).fresh, false);
  assert.equal((await store.ingest(message("om_1", { edited: true, updatedAt: "2026-12-15T01:05:00.000Z", content: "edited" }))).fresh, true);
  assert.equal((await store.getMessage(CHAT, "om_1"))?.content, "edited");
  assert.equal((await store.ingest(message("om_1", { deleted: true, content: "" }))).fresh, true);
  assert.equal((await store.ingest(message("om_1", { deleted: true, content: "" }))).fresh, false);
});

test("reports: unchanged content keeps its version, new content bumps it; stale writes refused", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: clock().now });
  const { incident } = await store.openIncident(`msg:${CHAT}:om_1`, { actor: "host", reason: "open" });
  const v1 = await store.saveReport(incident.incidentId, draft("first"), incident.stateVersion);
  assert.equal(v1.report.reportVersion, 1);
  const same = await store.saveReport(incident.incidentId, draft("first"), 0);
  assert.equal(same.created, false);
  await assert.rejects(store.saveReport(incident.incidentId, draft("second"), incident.stateVersion), StaleVersionError);
  const v2 = await store.saveReport(incident.incidentId, draft("second"), v1.incident.stateVersion);
  assert.equal(v2.report.reportVersion, 2);
  assert.equal((await store.getReport(incident.incidentId, 1))?.summary, "first");
});

test("delivery: one claim per report version and recipient; a failed send may retry", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: clock().now });
  const a = await store.claimDelivery("inc_1", 1, OWNER);
  assert.equal(a.claimed, true);
  assert.equal((await store.claimDelivery("inc_1", 1, OWNER)).claimed, false);
  await store.finishDelivery(a.key, { ok: false, error: "lark 500" });
  assert.equal((await store.claimDelivery("inc_1", 1, OWNER)).claimed, true);
  await store.finishDelivery(a.key, { ok: true });
  assert.equal((await store.claimDelivery("inc_1", 1, OWNER)).claimed, false);
  assert.equal((await store.claimDelivery("inc_1", 2, OWNER)).claimed, true);
});

test("evidence is immutable and knowledge proposals stay out of ops state", async () => {
  const kv = createMemoryKv();
  const store = createIncidentStore({ kv, now: clock().now });
  const ev = {
    schemaVersion: 1,
    evidenceId: "ev_1",
    type: "lark",
    source: "lark:om_1",
    retrievedAt: "2026-12-15T02:00:00.000Z",
    excerpt: "500 on /login",
    provenance: "lark-cli im +messages-list",
    status: "success",
  };
  assert.equal((await store.saveEvidence(ev)).created, true);
  assert.equal((await store.saveEvidence(ev)).created, false);
  await assert.rejects(store.saveEvidence({ ...ev, excerpt: "rewritten" }), /immutable/);

  await assert.rejects(
    store.proposeKnowledge({ schemaVersion: 1, proposalId: "kp_1", scope: "global", text: "x", status: "approved", proposedAt: "2026-12-15T02:00:00.000Z" }),
    /proposed/,
  );
  await store.proposeKnowledge({ schemaVersion: 1, proposalId: "kp_1", scope: "project", project: "web", text: "Login uses SSO", proposedAt: "2026-12-15T02:00:00.000Z" });
  const keys = await kv.listKeys("");
  assert.ok(keys.includes("knowledge/proposed/kp_1"));
  assert.ok(keys.filter((key) => key !== "knowledge/proposed/kp_1").every((key) => key.startsWith("ops/")));
});
