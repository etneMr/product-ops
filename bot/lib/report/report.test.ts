import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryKv } from "@grok/agent-sdk/kv";
import type { EvidenceItem, IncomingMessage } from "../contracts";
import { createIncidentStore, type IncidentStore } from "../incident-store";
import { investigate } from "../investigate/coordinator";
import { gateReport } from "./claim-gate";
import { deliverPending, resolveOwnerOpenId, type SendFn } from "./deliver";
import { evidenceBlock } from "./draft";
import { produceReport } from "./pipeline";
import { renderReport, sanitizeOutbound } from "./render";
import type { ReportBody, ReportModel } from "./types";

const CHAT = "oc_chat1";
const NOW = () => new Date("2026-12-15T03:00:00.000Z");
const OWNER = "ou_owner";

function msg(id: string, content: string, createdAt = "2026-12-15T01:00:00.000Z"): IncomingMessage {
  return {
    schemaVersion: 1, chatId: CHAT, messageId: id, threadId: `omt_${id}`, rootMessageId: id, sender: { id: "ou_a", name: "A", type: "user" },
    createdAt, messageType: "text", content, resources: [], deleted: false, edited: false, ingestedAt: "2026-12-15T02:00:00.000Z",
  };
}

/** An incident that has been investigated to `reported` (or `needs_input` when unresolved). */
async function reported(store: IncidentStore, id: string, opts: { resolved?: boolean; at?: string } = {}) {
  const m = msg(id, `checkout lỗi 500 ${id}`, opts.at);
  const ing = await store.ingest(m);
  let { incident } = await store.openIncident(ing.conversationKey, { actor: "host", reason: "bug", inputIds: [id] });
  if (opts.resolved !== false) incident = await store.setProject(incident.incidentId, { status: "resolved", project: "web" }, incident.stateVersion);
  incident = (await store.transition(incident.incidentId, { to: "triaged", actor: "host", reason: "t", expectedVersion: incident.stateVersion })).incident;
  await store.addIncidentMessages(incident.incidentId, CHAT, [id]);
  const out = await investigate(incident.incidentId, {
    store, branches: { lark: { id: "lark", run: async () => [{ source: "lark", excerpt: `thread ${id}: checkout lỗi 500`, provenance: "stored thread", status: "success" }] } }, loadMessages: async () => [m], prdMapped: () => false, sourceReady: () => false, now: NOW,
  });
  return { incidentId: incident.incidentId, state: out.state, evidenceIds: out.evidenceIds };
}

const bodyOf = (evidenceIds: string[], extra: Partial<ReportBody> = {}): ReportBody => ({
  summary: "Checkout trả lỗi 500.",
  facts: [{ text: "Người dùng báo lỗi 500 khi checkout", evidenceIds }],
  missing: ["log server"],
  hypotheses: [{ text: "lỗi thanh toán", confidence: 0.6 }],
  codeAreas: ["src/pay/checkout.ts"],
  nextAction: "Đọc log checkout",
  approvalActions: [],
  ...extra,
});

/** Model that answers draft requests with `draft()` and judge requests with `judge()`. */
function fakeModel(draft: (n: number) => string, judge: (n: number) => string = () => '{"verdict":"pass","issues":[]}') {
  const calls = { draft: 0, judge: 0 };
  const model: ReportModel = async (system) => (system.includes("kiểm tra một báo cáo") ? judge(calls.judge++) : draft(calls.draft++));
  return { model, calls };
}

function ev(id: string, status: EvidenceItem["status"], project?: string): EvidenceItem {
  return { schemaVersion: 1, evidenceId: id, type: "lark", source: "s", retrievedAt: "2026-12-15T03:00:00.000Z", scope: { project }, excerpt: "x", provenance: "p", freshness: "live", status };
}

test("gate drops facts without usable evidence and caps confidence", () => {
  const evidence = new Map([["a", ev("a", "success")], ["b", ev("b", "missing")]]);
  const r = gateReport({ ...bodyOf(["b"]), facts: [{ text: "ok", evidenceIds: ["a"] }, { text: "bịa", evidenceIds: ["b", "zzz"] }] }, evidence, "web");
  assert.equal(r.blocks.length, 0);
  assert.deepEqual(r.body.facts.map((f) => f.text), ["ok"]);
  assert.ok(r.body.missing.some((m) => m.includes("bịa")));
  const none = gateReport(bodyOf(["b"]), new Map([["b", ev("b", "missing")]]), "web");
  assert.ok(none.blocks.some((b) => b.includes("không còn fact")));
  const capped = gateReport(bodyOf(["a"], { hypotheses: [{ text: "h", confidence: 0.99 }] }), evidence, "web");
  assert.equal(capped.body.hypotheses[0]!.confidence, 0.9);
});

test("gate blocks another project's evidence and credential-like lines", () => {
  const evidence = new Map([["a", ev("a", "success", "app")]]);
  assert.ok(gateReport(bodyOf(["a"]), evidence, "web").blocks.some((b) => b.includes("project")));
  const leak = gateReport(bodyOf(["a"], { summary: "tài khoản test\npassword: hunter2" }), new Map([["a", ev("a", "success")]]), "web");
  assert.ok(leak.blocks.some((b) => b.includes("credential")));
});

test("outbound text drops credentials and reduces links to a host", () => {
  const t = sanitizeOutbound("xem https://x.example.com/p?token=abc\nmật khẩu: abc123");
  assert.ok(!t.includes("token=abc"));
  assert.ok(!t.includes("abc123"));
  assert.ok(t.includes("x.example.com"));
});

test("produce: happy path saves one report; repeat is a no-op", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const r = await reported(store, "om_1");
  assert.equal(r.state, "reported");
  const { model, calls } = fakeModel(() => JSON.stringify(bodyOf([r.evidenceIds[0]!])));
  const first = await produceReport(r.incidentId, { store, model });
  assert.equal(first.status, "ready");
  if (first.status !== "ready") return;
  assert.equal(first.created, true);
  assert.equal(first.report.reportVersion, 1);
  assert.deepEqual(first.report.refs.chatIds, [CHAT]);
  const again = await produceReport(r.incidentId, { store, model });
  assert.equal(again.status === "ready" && again.created, false);
  assert.equal(calls.draft, 1);
});

test("produce: invented evidence id never reaches the report; judge block saves nothing", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const r = await reported(store, "om_1");
  const lie = fakeModel(() => JSON.stringify({ ...bodyOf(["ev_fake"]), facts: [{ text: "bịa", evidenceIds: ["ev_fake"] }] }));
  const res = await produceReport(r.incidentId, { store, model: lie.model });
  assert.equal(res.status, "blocked");
  const blocked = fakeModel(() => JSON.stringify(bodyOf([r.evidenceIds[0]!])), () => '{"verdict":"block","issues":["sai project"]}');
  const res2 = await produceReport(r.incidentId, { store, model: blocked.model });
  assert.equal(res2.status, "blocked");
  assert.equal((await store.getIncident(r.incidentId))!.reportVersion, 0);
});

test("produce: judge revise gets one rewrite, then blocks if still unhappy", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const r = await reported(store, "om_1");
  const good = JSON.stringify(bodyOf([r.evidenceIds[0]!]));
  const once = fakeModel(() => good, (n) => (n === 0 ? '{"verdict":"revise","issues":["thiếu"]}' : '{"verdict":"pass","issues":[]}'));
  assert.equal((await produceReport(r.incidentId, { store, model: once.model })).status, "ready");
  assert.equal(once.calls.draft, 2);
  const store2 = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const r2 = await reported(store2, "om_1");
  const never = fakeModel(() => JSON.stringify(bodyOf([r2.evidenceIds[0]!])), () => '{"verdict":"revise","issues":["vẫn thiếu"]}');
  assert.equal((await produceReport(r2.incidentId, { store: store2, model: never.model })).status, "blocked");
});

test("produce: malformed model reply retried once; no model or wrong state is skipped", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const r = await reported(store, "om_1");
  const flaky = fakeModel((n) => (n === 0 ? "không phải json" : JSON.stringify(bodyOf([r.evidenceIds[0]!]))));
  assert.equal((await produceReport(r.incidentId, { store, model: flaky.model })).status, "ready");
  assert.equal(flaky.calls.draft, 2);
  const store2 = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const r2 = await reported(store2, "om_2");
  assert.equal((await produceReport(r2.incidentId, { store: store2, model: undefined })).status, "skipped");
  const unresolved = await reported(store2, "om_3", { resolved: false });
  assert.equal(unresolved.state, "needs_input");
  assert.equal((await produceReport(unresolved.incidentId, { store: store2, model: flaky.model })).status, "skipped");
});

function harness(store: IncidentStore, model: ReportModel | undefined, sent: string[], opts: { fail?: boolean; off?: boolean; perCycle?: number; perDay?: number } = {}) {
  const days = new Map<string, number>();
  const send: SendFn = async (text, key) => {
    if (opts.fail) return { ok: false, error: "lark down" };
    sent.push(`${key}|${text}`);
    return { ok: true, externalId: `om_${sent.length}` };
  };
  return () =>
    deliverPending({
      store, model, send: opts.off ? undefined : send, recipient: OWNER, now: NOW,
      perCycle: opts.perCycle, perDay: opts.perDay,
      counter: { get: async (d) => days.get(d) ?? 0, add: async (d, n) => void days.set(d, (days.get(d) ?? 0) + n) },
    });
}

const answerFor = (store: IncidentStore): ReportModel => async (system, request) => {
  if (system.includes("kiểm tra một báo cáo")) return '{"verdict":"pass","issues":[]}';
  const id = request.match(/\[id: ([^\]]+)\]/)![1]!;
  return JSON.stringify(bodyOf([id]));
};

test("deliver: one report once; a second cycle does not resend", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  await reported(store, "om_1");
  const sent: string[] = [];
  const cycle = harness(store, answerFor(store), sent);
  assert.equal((await cycle()).sent, 1);
  assert.equal((await cycle()).sent, 0);
  assert.equal(sent.length, 1);
  assert.ok(sent[0]!.includes("Báo cáo incident"));
});

test("deliver: failed send is retried next cycle; delivery off saves but never sends", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const r = await reported(store, "om_1");
  const sent: string[] = [];
  assert.equal((await harness(store, answerFor(store), sent, { fail: true })()).sent, 0);
  assert.equal((await harness(store, answerFor(store), sent)()).sent, 1);
  const store2 = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const r2 = await reported(store2, "om_1");
  const none: string[] = [];
  const s = await harness(store2, answerFor(store2), none, { off: true })();
  assert.equal(s.produced, 1);
  assert.equal(none.length, 0);
  assert.equal((await store2.getIncident(r2.incidentId))!.reportVersion, 1);
  assert.ok(r.incidentId);
});

test("deliver: per-cycle cap sends a digest and the newest first; the rest go next cycle", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const ids: Record<string, string> = {};
  for (const [i, at] of [["om_1", "2026-12-15T00:10:00.000Z"], ["om_2", "2026-12-15T00:20:00.000Z"], ["om_3", "2026-12-15T00:30:00.000Z"], ["om_4", "2026-12-15T00:40:00.000Z"]] as const) ids[i] = (await reported(store, i, { at })).incidentId;
  const sent: string[] = [];
  const cycle = harness(store, answerFor(store), sent, { perCycle: 2 });
  const s1 = await cycle();
  assert.equal(s1.digested, 1);
  assert.equal(s1.sent, 2, "two full reports; the digest is extra");
  assert.ok(sent[0]!.includes("4 incident đang chờ"));
  const has = async (k: string) => (await store.getIncident(ids[k]!))!.reportVersion > 0;
  assert.deepEqual([await has("om_4"), await has("om_3"), await has("om_2"), await has("om_1")], [true, true, false, false]);
  const s2 = await cycle();
  assert.equal(s2.sent, 2);
  assert.equal(await has("om_1"), true);
});

test("deliver: stale incidents appear only in a digest and are never sent in full", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  await reported(store, "om_old", { at: "2026-12-01T00:00:00.000Z" });
  await reported(store, "om_1");
  await reported(store, "om_2", { at: "2026-12-15T02:00:00.000Z" });
  await reported(store, "om_3", { at: "2026-12-15T02:10:00.000Z" });
  const sent: string[] = [];
  const cycle = harness(store, answerFor(store), sent, { perCycle: 2 });
  const s = await cycle();
  assert.equal(s.stale, 1);
  assert.ok(sent[0]!.includes("cũ"));
  for (let i = 0; i < 4; i += 1) await cycle();
  assert.ok(!sent.slice(1).some((t) => t.includes(`checkout lỗi 500 om_old`)));
  assert.equal((await harness(store, answerFor(store), sent)()).stale, 0, "digested stale incidents are not listed again");
});

test("deliver: daily ceiling stops sending and says so once", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  await reported(store, "om_1");
  await reported(store, "om_2");
  const sent: string[] = [];
  const cycle = harness(store, answerFor(store), sent, { perDay: 1, perCycle: 5 });
  await cycle();
  const s = await cycle();
  assert.equal(s.capped, true);
  const s3 = await cycle();
  assert.equal(s3.capped, true);
  assert.equal(sent.filter((t) => t.includes("chạm trần")).length, 1);
});

test("deliver: needs_input notice is sent once; blocked report sends a notice without content", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const u = await reported(store, "om_1", { resolved: false });
  assert.equal(u.state, "needs_input");
  const sent: string[] = [];
  const cycle = harness(store, answerFor(store), sent);
  await cycle();
  await cycle();
  assert.equal(sent.filter((t) => t.includes("đang chờ bạn")).length, 1);
  const store2 = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  await reported(store2, "om_2");
  const bad = fakeModel(() => JSON.stringify(bodyOf(["ev_fake"])));
  const out: string[] = [];
  const s = await harness(store2, bad.model, out)();
  assert.equal(s.blocked, 1);
  assert.ok(out[0]!.includes("bị chặn"));
  assert.ok(!out[0]!.includes("bịa"));
  await harness(store2, bad.model, out)();
  assert.equal(out.length, 1, "a blocked incident is not retried or re-announced");
});

test("render keeps all eight sections and stays within the length cap", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const r = await reported(store, "om_1");
  const long = fakeModel(() => JSON.stringify(bodyOf([r.evidenceIds[0]!], { summary: "x".repeat(1_100), hypotheses: [], missing: Array.from({ length: 10 }, () => "y".repeat(290)) })));
  const res = await produceReport(r.incidentId, { store, model: long.model });
  assert.equal(res.status, "ready");
  if (res.status !== "ready") return;
  const text = renderReport(res.report, (await store.getIncident(r.incidentId))!);
  for (const n of ["1.", "2.", "3.", "4.", "5.", "6.", "7.", "8."]) assert.ok(text.includes(`\n${n} `) || text.includes(`${n} `));
  assert.ok(text.length <= 6_000);
});

test("owner open_id: env must look like an open_id", async () => {
  assert.equal(await resolveOwnerOpenId({ LARK_OWNER_OPEN_ID: "ou_abc123" } as never), "ou_abc123");
  assert.equal(await resolveOwnerOpenId({ LARK_OWNER_OPEN_ID: "not an id" } as never), undefined);
});

import { projectsForChat } from "../chat-projects";
import { triageRequest } from "../triage";

test("chat-projects: a mapped chat sees only its projects; unmapped or mistyped keeps all", () => {
  const all = [{ id: "proj_1", name: "wellytalk-monorepo" }, { id: "proj_2", name: "cs-frontend" }];
  const map = { oc_a: [{ project: "WellyTalk-Monorepo" }], oc_typo: [{ project: "khong-co" }] };
  assert.deepEqual(projectsForChat(all, "oc_a", map).map((p) => p.id), ["proj_1"]);
  assert.equal(projectsForChat(all, "oc_other", map).length, 2);
  assert.equal(projectsForChat(all, "oc_typo", map).length, 2);
});

test("triage request tells the model when the chat has a single project", () => {
  const batch = { batchKey: "b1" } as never;
  const one = triageRequest(batch, [], [{ id: "proj_1", keywords: ["wellytalk-monorepo"] }]);
  assert.match(one, /chỉ nói về dự án trên/);
  const two = triageRequest(batch, [], [{ id: "proj_1", keywords: [] }, { id: "proj_2", keywords: [] }]);
  assert.doesNotMatch(two, /chỉ nói về dự án trên/);
});

test("chat-projects: hints reach the triage request for a multi-project chat", () => {
  const all = [{ id: "proj_1", name: "cs-frontend", keywords: [] as string[] }, { id: "proj_2", name: "other", keywords: [] as string[] }];
  const picked = projectsForChat(all, "oc_m", { oc_m: [{ project: "cs-frontend", hint: "Workbench của CS, màu hồng" }] });
  assert.equal(picked.length, 1);
  assert.match(triageRequest({ batchKey: "b" } as never, [], picked), /mô tả: Workbench của CS, màu hồng/);
});

test("the report model and the judge see the end of a long excerpt; a cut is marked", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const incident = (await store.getIncident((await reported(store, "om_1")).incidentId))!;
  const block = (excerpt: string) => evidenceBlock(incident, [{ ...ev("a", "success"), excerpt }]);
  // Lượt candidate 2026-12-26: dòng "đã lên PROD" nằm ở cuối thread 2.731 ký tự và từng bị cắt ở 1.500.
  assert.match(block(`${"x ".repeat(1_900)}bản sửa đã lên PROD`), /bản sửa đã lên PROD/);
  assert.match(block("x ".repeat(4_000)), /đã cắt \d+ ký tự/);
});

test("minor judge remarks on a passed report reach the owner", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const r = await reported(store, "om_1");
  const { model, calls } = fakeModel(() => JSON.stringify(bodyOf([r.evidenceIds[0]!])), () => '{"verdict":"pass","issues":["thread không ghi vai trò của Ethan","password: hunter2"]}');
  const res = await produceReport(r.incidentId, { store, model });
  assert.equal(calls.draft, 1);
  assert.ok(res.status === "ready" && res.report.missing.includes("Judge lưu ý: thread không ghi vai trò của Ethan"));
  assert.ok(res.status === "ready" && !JSON.stringify(res.report).includes("hunter2"));
});
