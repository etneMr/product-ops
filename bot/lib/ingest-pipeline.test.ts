import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryKv } from "@grok/agent-sdk/kv";
import { applyBatch, applyClassification, groupOwed, processChatPoll, THREAD_READ_CONCURRENCY } from "./ingest-pipeline";
import { createIncidentStore, type IncidentStore } from "./incident-store";
import { type LarkRawMessage, normalizeLarkMessage, parseLarkTime } from "./lark-normalize";
import { extractFeatures, isAckOnly, isMaterial } from "./signal-features";
import type { FetchThreadPage } from "./thread-poll";

const CHAT = "oc_chat1";
const PROJECTS = [
  { id: "checkout", keywords: ["checkout", "thanh toán"] },
  { id: "admin", keywords: ["admin portal"] },
];

function raw(id: string, content: string, extra: Partial<LarkRawMessage> = {}): LarkRawMessage {
  return { message_id: id, msg_type: "text", content, create_time: "2026-12-15 09:00", sender: { id: "ou_a", name: "A", sender_type: "user" }, ...extra };
}

/** Fake `+threads-messages-list --order desc`: newest first, fixed page size. */
function threadServer(pageSize = 2) {
  const threads = new Map<string, LarkRawMessage[]>();
  const calls: string[] = [];
  const failing = new Set<string>();
  const fetch: FetchThreadPage = async (threadId, token) => {
    calls.push(`${threadId}@${token ?? "head"}`);
    if (failing.has(threadId)) throw new Error("permission denied");
    const all = [...(threads.get(threadId) ?? [])].reverse();
    const start = token ? Number(token.slice(1)) : 0;
    const page = all.slice(start, start + pageSize);
    const next = start + pageSize;
    return { messages: page, hasMore: next < all.length, ...(next < all.length ? { pageToken: `p${next}` } : {}) };
  };
  return {
    fetch,
    calls,
    failing,
    /** Messages oldest first. */
    set: (threadId: string, msgs: LarkRawMessage[]) => threads.set(threadId, msgs),
    add: (threadId: string, ...msgs: LarkRawMessage[]) => threads.set(threadId, [...(threads.get(threadId) ?? []), ...msgs]),
  };
}

function setup() {
  let t = Date.parse("2026-12-15T03:00:00.000Z");
  const store = createIncidentStore({ kv: createMemoryKv(), now: () => new Date(t) });
  const server = threadServer();
  const poll = (chatMessages: LarkRawMessage[], extra: { baseline?: boolean; config?: Parameters<typeof processChatPoll>[0]["config"] } = {}) =>
    processChatPoll({ store, chatId: CHAT, chatMessages, fetchThreadPage: server.fetch, projects: PROJECTS, now: new Date(t), ...extra });
  return { store, server, poll, advance: (ms: number) => (t += ms) };
}

async function reportIncident(store: IncidentStore, incidentId: string) {
  let inc = (await store.getIncident(incidentId))!;
  if (inc.state === "triaged") inc = (await store.transition(incidentId, { to: "investigating", actor: "t", reason: "go", expectedVersion: inc.stateVersion })).incident;
  return (await store.transition(incidentId, { to: "reported", actor: "t", reason: "sent", expectedVersion: inc.stateVersion })).incident;
}

test("normalize: lark-cli local time, thread root, resources, deleted", () => {
  assert.equal(parseLarkTime("2026-12-15 09:00"), new Date(2026, 11, 15, 9, 0).toISOString());
  assert.equal(parseLarkTime("1760000000000"), new Date(1760000000000).toISOString());
  assert.equal(parseLarkTime("not a time"), undefined);
  const root = normalizeLarkMessage(raw("om_r", 'xem log <file key="file_1" name="a.log"/> ![Image](img_2)', { thread_id: "omt_1" }), { chatId: CHAT, ingestedAt: "2026-12-15T03:00:00.000Z" })!;
  assert.equal(root.threadId, "omt_1");
  assert.equal(root.rootMessageId, "om_r");
  assert.deepEqual(root.resources.map((r) => r.key), ["img_2", "file_1"]);
  const gone = normalizeLarkMessage(raw("om_d", "secret", { deleted: true }), { chatId: CHAT, ingestedAt: "2026-12-15T03:00:00.000Z" })!;
  assert.equal(gone.content, "");
  assert.equal(normalizeLarkMessage({ message_id: "bad" }, { chatId: CHAT, ingestedAt: "2026-12-15T03:00:00.000Z" }), undefined);
});

test("features: acknowledgements and repeats are not material", () => {
  const m = (content: string, type = "text") => normalizeLarkMessage(raw("om_x", content, { msg_type: type }), { chatId: CHAT, ingestedAt: "2026-12-15T03:00:00.000Z" })!;
  for (const text of ["ok", "👍", "Cảm ơn ạ!", "+1", "đã nhận"]) assert.equal(isAckOnly(m(text)), true, text);
  assert.equal(isAckOnly(m("[Sticker]", "sticker")), true);
  assert.equal(isAckOnly(m("vẫn lỗi 500 khi thanh toán")), false);
  assert.equal(isMaterial([m("Vẫn lỗi 500!")], ["vẫn lỗi 500"]), false);
  assert.equal(isMaterial([m("đã fix trên staging, prod vẫn lỗi")], ["vẫn lỗi 500"]), true);
});

test("replaying a poll creates no new batch or dispatch", async () => {
  const { store, poll } = setup();
  const page = [raw("om_1", "checkout trả HTTP 500 Internal error trace_id: abcdef123456")];
  const first = await poll(page);
  assert.equal(first.batches.length, 1);
  assert.equal(first.batches[0]?.decision, "open_incident");
  const again = await poll(page);
  assert.equal(again.fresh, 0);
  assert.equal(again.batches.length, 0);
  // The undispatched batch stays open exactly once for the dispatcher.
  assert.deepEqual((await store.listOpenBatches()).map((b) => b.batchKey), first.batches.map((b) => b.batchKey));
});

test("a crash after persisting messages but before batching still yields the batch once", async () => {
  const { store, poll } = setup();
  const page = [raw("om_1", "admin portal không lưu được, error code: E_SAVE_42")];
  // Simulate the crash: messages persisted, no batch saved.
  await store.ingest(normalizeLarkMessage(page[0]!, { chatId: CHAT, ingestedAt: "2026-12-15T03:00:00.000Z" }));
  const res = await poll(page);
  assert.equal(res.fresh, 0);
  assert.equal(res.batches.length, 1);
  await store.setBatchStatus(res.batches[0]!.batchKey, "dispatched");
  // The session id arrives after the send; it is recorded once, status unchanged.
  assert.equal((await store.setBatchStatus(res.batches[0]!.batchKey, "dispatched", "ses_1")).sessionId, "ses_1");
  assert.equal((await store.setBatchStatus(res.batches[0]!.batchKey, "dispatched", "ses_2")).sessionId, "ses_1");
  assert.equal((await poll(page)).batches.length, 0);
  assert.equal((await store.listOpenBatches()).filter((b) => b.status === "pending").length, 0);
});

test("non-bug and FYI messages produce no work", async () => {
  const { store, poll } = setup();
  const res = await poll([raw("om_1", "Chiều nay họp lúc 3h nhé mọi người"), raw("om_2", "ok"), raw("om_3", "deploy xong", { sender: { id: "cli_bot", sender_type: "app" } })]);
  assert.equal(res.batches.length, 0);
  assert.equal(res.ingested, 3);
  assert.equal((await store.listOpenBatches()).length, 0);
});

test("ambiguous bug hint goes to classify; classification decides the incident", async () => {
  const { store, poll } = setup();
  const res = await poll([raw("om_1", "app bị treo khi mở màn hình đơn hàng")]);
  assert.equal(res.batches[0]?.decision, "classify");
  const batch = res.batches[0]!;
  const signal = (classification: string, confidence: number, project?: string) => ({
    schemaVersion: 1,
    conversationKey: batch.conversationKey,
    classification,
    projectCandidates: project ? [{ project, score: 0.9 }] : [],
    features: {},
    confidence,
  });
  // The first recorded classification wins; a replay with another answer changes nothing.
  const parked = await applyClassification(store, batch, signal("uncertain", 0.5));
  assert.equal(parked?.state, "needs_input");
  const replay = await applyClassification(store, batch, signal("bug", 0.95, "checkout"));
  assert.equal(replay?.incidentId, parked?.incidentId);
  assert.equal(replay?.state, "needs_input");

  const other = await poll([raw("om_2", "nút lưu bị lỗi khi sửa giá")]);
  assert.equal(await applyClassification(store, other.batches[0]!, { ...signal("non_bug", 0.9), conversationKey: other.batches[0]!.conversationKey }), undefined);
  assert.equal(await store.incidentFor(other.batches[0]!.conversationKey), undefined);

  const third = await poll([raw("om_3", "lỗi khi bấm thanh toán lần 2")]);
  const b3 = third.batches[0]!;
  const triaged = await applyClassification(store, b3, { ...signal("bug", 0.9, "checkout"), conversationKey: b3.conversationKey });
  assert.equal(triaged?.state, "triaged");
  assert.deepEqual(triaged?.project, { status: "resolved", project: "checkout" });

  const fourth = await poll([raw("om_4", "lỗi khi bấm hủy đơn")]);
  const b4 = fourth.batches[0]!;
  const unknown = await applyClassification(store, b4, { ...signal("bug", 0.9), conversationKey: b4.conversationKey }, "classify", { investigateUnresolved: true });
  assert.equal(unknown?.state, "triaged"); // a confident bug with no project is investigated when the repo map can find the code
});

test("several replies in one poll become one batch; a new reply under an old root reopens its incident", async () => {
  const { store, server, poll, advance } = setup();
  const root = raw("om_root", "checkout trả HTTP 500 Internal error", { thread_id: "omt_1" });
  server.set("omt_1", [root, raw("om_a", "mình cũng bị"), raw("om_b", "log có NullPointer ở PaymentService"), raw("om_c", "👍")]);
  const first = await poll([root]);
  assert.equal(first.batches.length, 1);
  assert.deepEqual(first.batches[0]?.messageIds, ["om_root", "om_a", "om_b", "om_c"]);
  const incident = (await applyBatch(store, first.batches[0]!))!;
  await store.setBatchStatus(first.batches[0]!.batchKey, "dispatched");
  await reportIncident(store, incident.incidentId);

  // Later poll: root is outside the chat window, only the thread poll sees the reply.
  advance(30 * 60_000);
  server.add("omt_1", raw("om_d", "đã thử lại sau deploy, vẫn 500 với đơn có voucher", { create_time: "2026-12-15 10:30" }));
  const later = await poll([]);
  assert.equal(later.batches.length, 1);
  assert.equal(later.batches[0]?.decision, "update_incident");
  assert.equal(later.batches[0]?.incidentId, incident.incidentId);
  const reopened = await applyBatch(store, later.batches[0]!);
  assert.equal(reopened?.state, "investigating");
  const replay = await applyBatch(store, later.batches[0]!);
  assert.equal(replay?.stateVersion, reopened?.stateVersion);

  // Acknowledgement only: snapshot update, no batch.
  advance(30 * 60_000);
  server.add("omt_1", raw("om_e", "ok cảm ơn", { create_time: "2026-12-15 11:00" }));
  assert.equal((await poll([])).batches.length, 0);
  assert.ok((await store.getThread(CHAT, "omt_1"))?.seenReplyIds.includes("om_e"));
});

test("two threads in one chat never share a batch or prior context", async () => {
  const { server, poll } = setup();
  const r1 = raw("om_r1", "checkout trả HTTP 500 Internal error", { thread_id: "omt_1" });
  const r2 = raw("om_r2", "admin portal chậm", { thread_id: "omt_2" });
  server.set("omt_1", [r1, raw("om_1a", "bị lỗi từ sáng")]);
  server.set("omt_2", [r2]);
  const res = await poll([r1, r2]);
  const byConv = new Map(res.batches.map((b) => [b.conversationKey, b.messageIds]));
  assert.deepEqual(byConv.get(`thread:${CHAT}:omt_1`), ["om_r1", "om_1a"]);
  assert.deepEqual(byConv.get(`thread:${CHAT}:omt_2`), ["om_r2"]);
  // Text already said in thread 1 is still new information in thread 2.
  server.add("omt_2", raw("om_2a", "bị lỗi từ sáng", { create_time: "2026-12-15 09:05" }));
  const next = await poll([]);
  assert.equal(next.batches.find((b) => b.conversationKey === `thread:${CHAT}:omt_2`)?.material, true);
});

test("a top-level message that later gets a thread keeps its incident", async () => {
  const { store, server, poll } = setup();
  const first = await poll([raw("om_root", "checkout lỗi exception TypeError khi áp mã")]);
  assert.equal(first.batches[0]?.conversationKey, `msg:${CHAT}:om_root`);
  const incident = (await applyBatch(store, first.batches[0]!))!;
  await store.setBatchStatus(first.batches[0]!.batchKey, "dispatched");

  const root = raw("om_root", "checkout lỗi exception TypeError khi áp mã", { thread_id: "omt_9" });
  server.set("omt_9", [root, raw("om_r1", "chỉ bị với mã giảm 100%", { create_time: "2026-12-15 09:10" })]);
  const next = await poll([root]);
  assert.equal(next.batches.length, 1);
  assert.equal(next.batches[0]?.conversationKey, `thread:${CHAT}:omt_9`);
  assert.equal(next.batches[0]?.incidentId, incident.incidentId);
  assert.equal(next.batches[0]?.decision, "update_incident");
  assert.deepEqual(next.batches[0]?.messageIds, ["om_r1"]);
});

test("edited, deleted and duplicate replies behave deterministically", async () => {
  const { store, server, poll } = setup();
  const root = raw("om_root", "checkout trả HTTP 500 Internal error", { thread_id: "omt_1" });
  server.set("omt_1", [root, raw("om_a", "bị ở bước 2")]);
  const first = await poll([root, root]);
  assert.equal(first.ingested, 2);
  const inc = (await applyBatch(store, first.batches[0]!))!;
  await store.setBatchStatus(first.batches[0]!.batchKey, "dispatched");
  await reportIncident(store, inc.incidentId);

  // Edit with new text: a new revision, material.
  server.set("omt_1", [root, raw("om_a", "bị ở bước 3, không phải bước 2", { updated: true, update_time: "2026-12-15 09:20" })]);
  const edited = await poll([]);
  assert.equal(edited.batches.length, 1);
  assert.equal(edited.batches[0]?.decision, "update_incident");
  assert.equal((await store.getMessage(CHAT, "om_a"))?.content, "bị ở bước 3, không phải bước 2");
  await store.setBatchStatus(edited.batches[0]!.batchKey, "dispatched");

  // Delete: recorded, not material.
  server.set("omt_1", [root, raw("om_a", "", { deleted: true })]);
  const deleted = await poll([]);
  assert.equal(deleted.batches.length, 0);
  assert.equal((await store.getMessage(CHAT, "om_a"))?.deleted, true);
});

test("thread pagination: a capped poll records the gap and the next poll closes it", async () => {
  const { store, server, poll } = setup();
  const root = raw("om_root", "checkout trả HTTP 500 Internal error", { thread_id: "omt_1" });
  const replies = Array.from({ length: 6 }, (_, i) => raw(`om_${i}`, `chi tiết ${i}`, { create_time: `2026-12-15 09:0${i + 1}` }));
  server.set("omt_1", [root, ...replies]);
  const config = { pageCap: 2, retentionMs: 7 * 86_400_000, maxSeen: 100 };
  const wider = { ...config, pageCap: 3 };
  await poll([root], { config });
  let entry = (await store.getThread(CHAT, "omt_1"))!;
  assert.equal(entry.pagination.complete, false);
  assert.equal(entry.pagination.pageToken, "p4");
  assert.equal(entry.seenReplyIds.length, 5); // root from the chat page + 4 newest replies

  server.calls.length = 0;
  await poll([], { config: wider });
  entry = (await store.getThread(CHAT, "omt_1"))!;
  // Newest page hits a seen reply, then the gap is read until the known root.
  assert.deepEqual(server.calls, ["omt_1@head", "omt_1@p4", "omt_1@p6"]);
  assert.equal(entry.pagination.complete, true);
  for (const id of ["om_root", "om_0", "om_1", "om_5"]) assert.ok(entry.seenReplyIds.includes(id), id);
});

test("one failing thread does not stop the others; inactive threads are not polled", async () => {
  const { store, server, poll, advance } = setup();
  const r1 = raw("om_r1", "checkout trả HTTP 500 Internal error", { thread_id: "omt_1" });
  const r2 = raw("om_r2", "admin portal exception TypeError", { thread_id: "omt_2" });
  server.set("omt_1", [r1]);
  server.set("omt_2", [r2, raw("om_2a", "vẫn bị")]);
  server.failing.add("omt_1");
  const res = await poll([r1, r2]);
  assert.equal(res.threadErrors.length, 1);
  assert.ok(res.batches.some((b) => b.messageIds.includes("om_2a")));
  // The root from the chat page is still persisted for the failing thread.
  assert.ok(res.batches.some((b) => b.messageIds.includes("om_r1")));

  advance(8 * 86_400_000);
  server.calls.length = 0;
  await poll([]);
  assert.deepEqual(server.calls, []);
  assert.equal((await store.getThread(CHAT, "omt_2"))?.active, false);
});

test("threads are read in parallel up to the limit, every thread is read, and one failure stays alone", async () => {
  const { store, server } = setup();
  const count = THREAD_READ_CONCURRENCY * 2 + 3;
  const roots = Array.from({ length: count }, (_, i) => raw(`om_r${i}`, "xin chào", { thread_id: `omt_${i}` }));
  roots.forEach((root, i) => server.set(`omt_${i}`, [root, raw(`om_a${i}`, `trả lời ${i}`)]));
  server.failing.add("omt_3");
  let inFlight = 0;
  let peak = 0;
  const fetchThreadPage: FetchThreadPage = async (threadId, token) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    // Later threads finish first, so a result stored by finish order would land on the wrong thread.
    await new Promise((done) => setTimeout(done, 20 - Number(threadId.slice(4)) / 2));
    try {
      return await server.fetch(threadId, token);
    } finally {
      inFlight -= 1;
    }
  };
  const res = await processChatPoll({ store, chatId: CHAT, chatMessages: roots, fetchThreadPage, projects: PROJECTS, now: new Date("2026-12-15T03:00:00.000Z"), baseline: true });
  assert.equal(peak, THREAD_READ_CONCURRENCY);
  assert.equal(res.threadsPolled, count - 1);
  assert.deepEqual(res.threadErrors, ["omt_3: permission denied"]);
  for (let i = 0; i < count; i += 1) {
    const seen = (await store.getThread(CHAT, `omt_${i}`))!.seenReplyIds;
    assert.equal(seen.includes(`om_a${i}`), i !== 3, `omt_${i}`);
    assert.ok(seen.every((id) => id === `om_a${i}` || id === `om_r${i}`), `omt_${i}`);
  }
});

test("baseline read persists and registers threads but decides nothing", async () => {
  const { store, server, poll } = setup();
  const root = raw("om_root", "checkout trả HTTP 500 Internal error", { thread_id: "omt_1" });
  server.set("omt_1", [root, raw("om_a", "bị từ hôm qua")]);
  const res = await poll([root], { baseline: true });
  assert.equal(res.batches.length, 0);
  assert.equal((await store.getThread(CHAT, "omt_1"))?.seenReplyIds.length, 2);
  server.add("omt_1", raw("om_b", "hôm nay vẫn lỗi 500 trên checkout", { create_time: "2026-12-15 10:00" }));
  const next = await poll([]);
  assert.deepEqual(next.batches.map((b) => b.messageIds), [["om_b"]]);
});

test("bug hints cover English and Chinese report phrasing", () => {
  const f = (content: string) => extractFeatures([normalizeLarkMessage(raw("om_x", content), { chatId: CHAT, ingestedAt: "2026-12-15T03:00:00.000Z" })!], []);
  assert.equal(f("help check why the chat showed up in English at first?").bugHint, true);
  assert.equal(f("the form summary is not translated").bugHint, true);
  assert.equal(f("视图筛选这块 几个小问题麻烦看下").bugHint, true);
  assert.equal(f("导出的时候报错了").bugHint, true);
  assert.equal(f("widget mất kết nối rồi kết nối lại thì ko tải bù tin").bugHint, true);
  assert.equal(f("Chiều nay họp lúc 3h nhé").bugHint, false);
  assert.equal(f("明天下午开会").bugHint, false);
});

// Shape of the Group test session on 2026-12-15: three forwards and a question, one sender, three minutes.
const OWNER_SENDER = { id: "ou_owner", name: "Owner", sender_type: "user" };
const burst = [
  raw("om_f1", "<forwarded_messages>\n[11:28] Support: help check why the chat showed up in English at first?\n</forwarded_messages>", { msg_type: "merge_forward", create_time: "2026-12-15 11:42", sender: OWNER_SENDER }),
  raw("om_q", "kiểm tra em log này đang báo cáo điều gì. và đã xử lý tới đâu ?", { create_time: "2026-12-15 11:43", sender: OWNER_SENDER }),
  raw("om_f2", "<forwarded_messages>\n[15:51] Lead: widget cũ mất kết nối rồi kết nối lại thì ko tải bù tin\n</forwarded_messages>", { msg_type: "merge_forward", create_time: "2026-12-15 11:44", sender: OWNER_SENDER }),
];

test("a forward and the question after it become one batch", async () => {
  const { store, server, poll } = setup();
  const res = await poll(burst);
  assert.equal(res.batches.length, 1);
  const batch = res.batches[0]!;
  assert.equal(batch.decision, "classify");
  assert.deepEqual(batch.messageIds, ["om_f1", "om_q", "om_f2"]);
  assert.equal(batch.conversationKey, `msg:${CHAT}:om_f1`);
  assert.deepEqual(batch.mergedKeys, [`msg:${CHAT}:om_q`, `msg:${CHAT}:om_f2`]);

  // An incident from the batch owns every merged message, also once one becomes a thread.
  const inc = (await applyClassification(store, batch, { schemaVersion: 1, conversationKey: batch.conversationKey, classification: "bug", projectCandidates: [{ project: "widget", score: 0.9 }], features: {}, confidence: 0.9 }))!;
  assert.equal(await store.incidentFor(`msg:${CHAT}:om_q`), inc.incidentId);
  await store.setBatchStatus(batch.batchKey, "dispatched");
  const root = { ...burst[2]!, thread_id: "omt_f2" };
  server.set("omt_f2", [root, raw("om_r", "đã tái hiện trên UAT, vẫn mất tin", { create_time: "2026-12-15 12:00" })]);
  const next = await poll([root]);
  assert.equal(next.batches[0]?.incidentId, inc.incidentId);
  assert.equal(next.batches[0]?.decision, "update_incident");
});

test("runs break on another sender, a long gap, or the span limit", () => {
  const owed = (id: string, time: string, sender = "ou_a") => {
    const msg = normalizeLarkMessage(raw(id, `tin ${id}`, { create_time: time, sender: { id: sender, sender_type: "user" } }), { chatId: CHAT, ingestedAt: "2026-12-15T03:00:00.000Z" })!;
    return [`msg:${CHAT}:${id}`, [{ msg, key: `k_${id}` }]] as [string, { msg: typeof msg; key: string }[]];
  };
  const groups = groupOwed(
    new Map([
      owed("om_1", "2026-12-15 09:00"),
      owed("om_2", "2026-12-15 09:04"),
      owed("om_3", "2026-12-15 09:05", "ou_b"), // someone else speaks
      owed("om_4", "2026-12-15 09:06"),
      owed("om_5", "2026-12-15 09:20"), // gap > 5 min
      owed("om_6", "2026-12-15 09:24"),
      owed("om_7", "2026-12-15 09:28"),
      owed("om_8", "2026-12-15 09:31"), // span > 10 min from om_5
    ]),
  );
  assert.deepEqual(
    groups.map((g) => g.items.map((i) => i.msg.messageId)),
    [["om_1", "om_2"], ["om_3"], ["om_4"], ["om_5", "om_6", "om_7"], ["om_8"]],
  );
});
