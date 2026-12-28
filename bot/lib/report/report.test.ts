import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryKv } from "@grok/agent-sdk/kv";
import type { EvidenceItem, IncomingMessage } from "../contracts";
import { createIncidentStore, type IncidentStore } from "../incident-store";
import { investigate } from "../investigate/coordinator";
import { createBoard, type CardTransport } from "./board";
import { renderCard, type LarkCard } from "./card";
import { gateReport } from "./claim-gate";
import { deliverPending, groupLink, resolveOwnerOpenId, type SendFn } from "./deliver";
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
  title: "Checkout lỗi 500",
  outcome: "cause_found",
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

function harness(store: IncidentStore, model: ReportModel | undefined, sent: string[], opts: { fail?: boolean; off?: boolean; perCycle?: number; perDay?: number; linkOf?: (id: string) => Promise<string | undefined> } = {}) {
  const days = new Map<string, number>();
  const send: SendFn = async (text, key) => {
    if (opts.fail) return { ok: false, error: "lark down" };
    sent.push(`${key}|${text}`);
    return { ok: true, externalId: `om_${sent.length}` };
  };
  return () =>
    deliverPending({
      store, model, send: opts.off ? undefined : send, recipient: OWNER, now: NOW, linkOf: opts.linkOf,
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
  assert.equal(s.notified, 1);
  assert.ok(out[0]!.includes("bị chặn"));
  assert.ok(out[0]!.includes("checkout lỗi 500 om_2"), "the owner still sees the original message");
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
  assert.ok(res.status === "ready");
  const incident = { incidentId: r.incidentId, project: { status: "unresolved" as const } };
  for (const shown of [renderReport(res.report, incident), JSON.stringify(renderCard({ status: "cause_found", incident, source: {}, report: res.report, now: NOW() }))]) {
    assert.ok(shown.includes("thread không ghi vai trò của Ethan"));
  }
  assert.ok(res.status === "ready" && !JSON.stringify(res.report).includes("hunter2"));
});

const LINK = "https://applink.larksuite.com/client/chat/open?openChatId=oc_chat1&position=3";

test("deliver: a claim still flagged after the rewrite is cut, judged again, and the rest is sent with a link", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const r = await reported(store, "om_1");
  const wrong = "không liên quan lỗi nội bộ";
  const m = fakeModel(
    () => JSON.stringify(bodyOf([r.evidenceIds[0]!], { hypotheses: [{ text: wrong, confidence: 0.4 }, { text: "file bị cắt", confidence: 0.3 }] })),
    (n) => (n < 2 ? '{"verdict":"revise","issues":["kết luận quá tay"],"remove":["hypotheses[0]"]}' : '{"verdict":"pass","issues":[]}'),
  );
  const out: string[] = [];
  const s = await harness(store, m.model, out, { linkOf: async () => LINK })();
  assert.deepEqual([s.sent, s.blocked], [1, 0]);
  assert.deepEqual(m.calls, { draft: 2, judge: 3 });
  assert.ok(!out[0]!.includes(wrong));
  for (const kept of ["Checkout trả lỗi 500.", "file bị cắt", "Kiểm duyệt đã bỏ", "kết luận quá tay", LINK]) assert.ok(out[0]!.includes(kept), kept);
});

test("deliver: when nothing usable is left the owner gets the original message and link, not the claims", async () => {
  for (const remove of ['["facts[0]"]', '["hypotheses[7]"]', "[]"]) {
    const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
    const r = await reported(store, "om_1");
    const m = fakeModel(() => JSON.stringify(bodyOf([r.evidenceIds[0]!], { summary: "tóm tắt sai" })), () => `{"verdict":"revise","issues":["sai"],"remove":${remove}}`);
    const out: string[] = [];
    const cycle = harness(store, m.model, out, { linkOf: async () => LINK });
    assert.equal((await cycle()).notified, 1);
    assert.ok(out[0]!.includes("checkout lỗi 500 om_1") && out[0]!.includes(LINK));
    assert.ok(!out[0]!.includes("tóm tắt sai"));
    await cycle();
    assert.equal(out.length, 1);
  }
});

test("a failed or foreign link never holds the message back", async () => {
  for (const linkOf of [async () => { throw new Error("down"); }, async () => "https://evil.example/x"]) {
    const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
    await reported(store, "om_1");
    const out: string[] = [];
    assert.equal((await harness(store, answerFor(store), out, { linkOf })()).sent, 1);
    assert.ok(!out[0]!.includes("Mở tin gốc"));
  }
});

/** Records what the owner would see: every send and every in-place update. */
function cards(store: IncidentStore, opts: { updateFails?: boolean } = {}) {
  const calls: { op: "send" | "update"; card: LarkCard }[] = [];
  const transport: CardTransport = {
    send: async (card) => (calls.push({ op: "send", card }), { ok: true, externalId: `om_card${calls.length}` }),
    update: async (_id, card) => (opts.updateFails ? { ok: false, error: "too old" } : (calls.push({ op: "update", card }), { ok: true })),
  };
  const kv = createMemoryKv();
  const board = createBoard({ store, kv, transport, linkOf: async () => LINK, chatName: async () => "Nhóm sự cố", now: NOW });
  return { board, calls };
}
const headline = (card: LarkCard) => (card.header as { title: { content: string }; template: string });
const cycleWith = (store: IncidentStore, model: ReportModel, board: ReturnType<typeof cards>["board"], sent: string[]) =>
  deliverPending({ store, model, board, send: async (t) => (sent.push(t), { ok: true }), recipient: OWNER, now: NOW, counter: { get: async () => 0, add: async () => undefined } });

test("card: one message per incident, from investigating to the result to settled", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const r = await reported(store, "om_1");
  const { board, calls } = cards(store);
  const sent: string[] = [];
  await board.status(r.incidentId, "investigating", "đang đọc");
  await cycleWith(store, answerFor(store), board, sent);
  await cycleWith(store, answerFor(store), board, sent);
  await board.status(r.incidentId, "settled", "Vincent đã trả lời", { onlyExisting: true });
  assert.deepEqual(calls.map((c) => c.op), ["send", "update", "update"]);
  assert.deepEqual(calls.map((c) => headline(c.card).title.content.split("｜")[0]), ["🔵 Đang điều tra", "🔴 Đã thấy nguyên nhân", "🟢 Nhóm đã trả lời xong"]);
  assert.equal(sent.length, 0, "no text message next to the card");
  const body = JSON.stringify(calls[1]!.card);
  for (const part of ["Checkout lỗi 500", "checkout lỗi 500 om_1", "Nhóm sự cố", LINK, "Đọc log checkout", "Chi tiết kỹ thuật"]) assert.ok(body.includes(part), part);
  const settled = JSON.stringify(calls[2]!.card);
  assert.ok(settled.includes("Checkout trả lỗi 500.") && settled.includes("Vincent đã trả lời"), "a settled card keeps the findings");
  assert.ok(!settled.includes("Việc nên làm tiếp"), "nothing left for the owner to do");
  assert.ok(!/ev:inc/.test(settled + body));
});

test("card: blocked and needs_input say what is missing; a card that cannot be edited is sent again", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const b = await reported(store, "om_1");
  const w = cards(store, { updateFails: true });
  await w.board.status(b.incidentId, "investigating");
  await cycleWith(store, fakeModel(() => JSON.stringify(bodyOf(["ev_fake"]))).model, w.board, []);
  assert.deepEqual(w.calls.map((c) => c.op), ["send", "send"]);
  assert.ok(headline(w.calls[1]!.card).title.content.includes("Chưa đủ dữ kiện"));
  assert.ok(!JSON.stringify(w.calls[1]!.card).includes("Checkout trả lỗi 500."), "unchecked claims stay out");
  const store2 = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  await reported(store2, "om_2", { resolved: false });
  const n = cards(store2);
  await cycleWith(store2, answerFor(store2), n.board, []);
  assert.ok(headline(n.calls[0]!.card).title.content.includes("Chờ bạn xác nhận"));
  await cards(store2).board.status("inc_unknown", "settled", "x", { onlyExisting: true });
});

test("card: group text cannot mention people, add markup, or leak a credential; it fits Lark's limit", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const r = await reported(store, "om_1");
  const { report } = (await produceReport(r.incidentId, { store, model: answerFor(store) })) as { report: import("../contracts").PersonalReport };
  const big = "x".repeat(4_000);
  const card = JSON.stringify(renderCard({
    status: "cause_found", now: NOW(),
    incident: { incidentId: r.incidentId, project: { status: "unresolved" } },
    source: { link: "https://evil.example/x", root: { sender: { id: "ou_a", name: "A", type: "user" }, createdAt: "2026-12-15T01:00:00.000Z", resources: [], content: `<at user_id="all">All</at> lỗi\npassword: hunter2\n${big}` } },
    report: { ...report, summary: `<at id=all></at> ${big}`, facts: Array.from({ length: 12 }, () => ({ text: big, evidenceIds: r.evidenceIds })), missing: Array.from({ length: 10 }, () => big), hypotheses: Array.from({ length: 5 }, () => ({ text: big, confidence: 0.3 })) },
  }));
  assert.ok(!/<at/.test(card) && !card.includes("hunter2") && !card.includes("evil.example"));
  assert.ok(Buffer.byteLength(card) < 30_000);
});

test("a cut conclusion is shown as not enough data", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const r = await reported(store, "om_1");
  const m = fakeModel(() => JSON.stringify(bodyOf([r.evidenceIds[0]!])), (n) => (n < 2 ? '{"verdict":"revise","issues":["quá tay"],"remove":["summary"]}' : '{"verdict":"pass","issues":[]}'));
  const out = await produceReport(r.incidentId, { store, model: m.model });
  assert.ok(out.status === "ready" && out.report.outcome === "need_data");
});

test("link opens the message in the group; a reply inside a thread keeps the link Lark gave", () => {
  const thread = "https://applink.larksuite.com/client/thread/open?open_thread_id=omt_1&thread_position=-1";
  const root = { chat_id: "oc_1", message_position: "331", thread_message_position: "-1", message_app_link: thread };
  assert.equal(groupLink(root), "https://applink.larksuite.com/client/chat/open?openChatId=oc_1&position=331");
  assert.equal(groupLink({ ...root, thread_message_position: "2" }), thread);
  assert.equal(groupLink({ ...root, message_position: undefined }), thread);
  assert.equal(groupLink(undefined), undefined);
});
