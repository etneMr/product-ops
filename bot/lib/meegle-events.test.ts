import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { ChannelSession, SendMessageFn, SendMessageOptions } from "@grok/agent-sdk/channels";
import { createMemoryKv } from "@grok/agent-sdk/kv";
import channel from "../channels/meegle-events";
import type { McpReader } from "./investigate/branches/meegle";
import { meegleNotice } from "./meegle-notice";
import { createMeegleInbox, meegleEventConfig, meegleTicketToken, parseMeegleDelivery, type MeegleDelivery } from "./meegle-events";

const now = 1_800_000_000_000;
const config = { callbackToken: "fixture-callback-token", pluginId: "MII_fixture", ownerUserKey: "user_owner" };
const sign = (time: number, plugin = config.pluginId) => createHash("sha256").update(`${plugin}${time}${config.callbackToken}`).digest("hex");
const native = (data: Record<string, unknown> = {}) => ({
  "source_plug-in_id": config.pluginId,
  request_time: now,
  signature: sign(now),
  data: {
    event_type: 3001, idempotent_key: "event-native", project_key: "space_a",
    work_item_info: [{ work_item_id: 123, work_item_type_key: "issue" }],
    field_info: [{ field_key: "status", before_field_value: "closed", after_field_value: "reopened" }],
    ...data,
  },
});
const automation = (eventId = "event-comment", payload: Record<string, unknown> = {}) => ({
  header: { token: config.callbackToken, uuid: eventId, event_type: "WorkitemCommentEvent", operator: "user_reporter" },
  payload: { id: 123, project_key: "space_a", work_item_type_key: "issue", comment: '<at user_key="user_owner">Owner</at> Lỗi vẫn xảy ra sau khi đăng nhập lại.', ...payload },
});
const delivery = (eventId = "event-comment", payload: Record<string, unknown> = {}) => parseMeegleDelivery(automation(eventId, payload), config, now).deliveries[0]!;

test("Meegle native verifies the documented signature, plugin, and retry window", () => {
  const parsed = parseMeegleDelivery(native(), config, now);
  assert.equal(parsed.status, 200);
  assert.equal(parsed.deliveries[0]!.workItemId, "123");
  assert.equal(parsed.deliveries[0]!.eventType, "3001");
  assert.equal(parsed.deliveries[0]!.ownerUserKey, config.ownerUserKey);
  assert.equal(parseMeegleDelivery({ ...native(), signature: "0".repeat(64) }, config, now).status, 401);
  assert.equal(parseMeegleDelivery(native(), { ...config, pluginId: "other" }, now).status, 401);
  assert.equal(parseMeegleDelivery(native(), { ...config, pluginId: undefined }, now).status, 401);
  assert.equal(parseMeegleDelivery({ ...native(), "source_plug-in_id": "MII_originating_app" }, config, now).status, 200);
  assert.equal(parseMeegleDelivery(native(), config, now + 29 * 60_000).status, 200);
  assert.equal(parseMeegleDelivery(native(), config, now + 31 * 60_000).status, 401);
  assert.equal(parseMeegleDelivery(native(), config, now - 6 * 60_000).status, 401);
});

test("automation authenticates separately and preserves comment/field changes without the transport token", () => {
  const body = automation();
  const got = parseMeegleDelivery(body, config, now);
  assert.equal(got.status, 200);
  assert.equal(got.deliveries[0]!.data.comment, body.payload.comment);
  assert.equal(got.deliveries[0]!.data.operator, "user_reporter");
  assert.equal(JSON.stringify(got).includes(config.callbackToken), false);
  assert.equal(parseMeegleDelivery({ ...body, header: { ...body.header, token: "wrong" } }, config, now).status, 401);
  assert.equal(parseMeegleDelivery({ ...native(), header: body.header, payload: body.payload, signature: "0".repeat(64) }, config, now).status, 401);
  assert.equal(parseMeegleDelivery({ header: { token: config.callbackToken }, payload: body.payload }, config, now).status, 400);
  assert.equal(parseMeegleDelivery(automation("unsafe", { id: Number.MAX_SAFE_INTEGER + 1 }), config, now).status, 400);
});

test("no secret or owner identity means no admission; configuration never substitutes a Lark open_id", () => {
  assert.equal(parseMeegleDelivery(automation(), {}, now).status, 503);
  assert.equal(parseMeegleDelivery(automation(), { callbackToken: config.callbackToken }, now).status, 503);
  assert.deepEqual(meegleEventConfig({ LARK_OWNER_OPEN_ID: "ou_fixture" }), { callbackToken: undefined, pluginId: undefined, ownerUserKey: undefined, projectKeys: undefined });
  assert.deepEqual(meegleEventConfig({ MEEGLE_EVENT_PROJECT_KEYS: "space_a, space_b, " }).projectKeys, ["space_a", "space_b"]);
  assert.deepEqual(parseMeegleDelivery(automation(), { ...config, projectKeys: ["space_b"] }, now), { status: 200, deliveries: [] });
  assert.equal(parseMeegleDelivery({ ...automation(), header: { ...automation().header, event_type: "OtherEvent" } }, config, now).deliveries.length, 0);
  assert.equal(parseMeegleDelivery(native({ event_type: 5001, work_item_info: undefined }), config, now).status, 200);
  assert.equal(parseMeegleDelivery(native({ work_item_info: undefined }), config, now).status, 400);
});

test("batch native events produce distinct keys per ticket and retain future provider fields", () => {
  const parsed = parseMeegleDelivery(native({ future_field: "value", work_item_info: [
    { work_item_id: 123, work_item_type_key: "issue" }, { work_item_id: "124", work_item_type_key: "issue" },
  ] }), config, now);
  assert.equal(parsed.deliveries.length, 2);
  assert.notEqual(parsed.deliveries[0]!.key, parsed.deliveries[1]!.key);
  assert.equal(parsed.deliveries[0]!.data.future_field, "value");
  assert.equal(JSON.stringify(parsed).includes("signature"), false);
});

function session(id: string, wait = async () => ({ status: "finished" as const, result: "Đã xử lý." })): ChannelSession {
  return { id, waitForCompletion: wait } as ChannelSession;
}

function harness(kv = createMemoryKv()) {
  const turns: { message: string; options?: SendMessageOptions }[] = [];
  const reads: Record<string, unknown>[] = [];
  const sessions = new Map<string, ChannelSession>();
  const logs: string[] = [];
  const mcp: McpReader = {
    names: () => ["meegle"],
    async callTool(connection, tool, args) {
      assert.equal(connection, "meegle");
      assert.equal(tool, "get_workitem_brief");
      reads.push(args!);
      return { content: [{ type: "text", text: `Ticket ${String(args?.work_item_id)} hiện mở lại; owner user_owner.` }] };
    },
  };
  const send: SendMessageFn = async (message, options) => {
    turns.push({ message, options });
    const handle = session(`ses_${turns.length}`);
    sessions.set(handle.id, handle);
    return handle;
  };
  const deps = { kv, mcp, send, getSession: async (id: string) => sessions.get(id) ?? null, logger: (line: string) => logs.push(line) };
  return { kv, turns, reads, sessions, logs, deps };
}

test("enqueue acknowledges only durable storage; duplicates concurrent and after restart cause one turn", async () => {
  const h = harness();
  const inbox = createMeegleInbox(h.deps);
  const ev = delivery();
  const accepted = await Promise.all([inbox.enqueue([ev]), inbox.enqueue([ev]), inbox.enqueue([ev])]);
  assert.equal(accepted.reduce((a, b) => a + b, 0), 1);
  assert.equal(h.turns.length, 0);
  assert.equal((await h.kv.get("meegle/events/inbox") as unknown[]).length, 1);
  await Promise.all([inbox.drain(), inbox.drain()]);
  assert.equal(h.turns.length, 1);
  assert.deepEqual(h.reads, [{ project_key: "space_a", work_item_id: "123", fields: ["_all"] }]);
  const sent = JSON.parse(h.turns[0]!.message.split("\n").slice(1).join("\n")) as MeegleDelivery & { brief: string };
  assert.equal(sent.data.comment, automation().payload.comment);
  assert.match(sent.brief, /hiện mở lại/);
  const restarted = createMeegleInbox(h.deps);
  assert.equal(await restarted.enqueue([ev]), 0);
  await restarted.drain();
  assert.equal(h.turns.length, 1);
  assert.deepEqual(await h.kv.get("meegle/events/inbox"), []);
});

test("reopen and follow-up comments share one ticket token; project and work item type isolate context", async () => {
  const h = harness();
  const inbox = createMeegleInbox(h.deps);
  const ev = delivery();
  const reopen = parseMeegleDelivery(native(), config, now).deliveries[0]!;
  await inbox.enqueue([ev, reopen, delivery("follow-up"), delivery("other-project", { project_key: "space_b" }), delivery("other-type", { work_item_type_key: "story" }), delivery("other-ticket", { id: "124" })]);
  await inbox.drain();
  const tokens = h.turns.map((turn) => turn.options!.continuationToken);
  assert.equal(tokens[0], tokens[1]);
  assert.equal(tokens[1], tokens[2]);
  assert.equal(new Set(tokens).size, 4);
  assert.equal(tokens[0], meegleTicketToken(ev));
  for (const turn of h.turns) assert.equal(turn.options!.admission, "coalesce");
});

test("missing/empty/error MCP keeps the event for retry and does not block another ticket", async () => {
  for (const kind of ["missing", "empty", "error"] as const) {
    const h = harness();
    const goodRead = h.deps.mcp.callTool;
    let fail = true;
    h.deps.mcp = {
      names: () => kind === "missing" && fail ? [] : ["meegle"],
      callTool: async (connection, tool, args) => {
        if (fail && args?.work_item_id === "123") return kind === "error" ? { isError: true, content: [{ type: "text", text: config.callbackToken }] } : { content: [] };
        return goodRead(connection, tool, args);
      },
    };
    const inbox = createMeegleInbox(h.deps);
    await inbox.enqueue([delivery(), delivery("another", { id: "124" })]);
    await inbox.drain();
    assert.equal(h.turns.length, kind === "missing" ? 0 : 1);
    assert.equal(h.logs.join(" ").includes(config.callbackToken), false);
    fail = false;
    const restarted = createMeegleInbox(h.deps);
    await restarted.drain();
    assert.equal(h.turns.length, 2);
    assert.deepEqual(await h.kv.get("meegle/events/inbox"), []);
  }
});

test("a persisted session is restored without resending; unavailable sessions stay pending", async () => {
  const h = harness();
  const ev = delivery();
  await h.kv.put("meegle/events/inbox", JSON.parse(JSON.stringify([{ delivery: ev, sessionId: "ses_existing" }])));
  const inbox = createMeegleInbox(h.deps);
  await inbox.drain();
  assert.equal(h.turns.length, 0);
  assert.equal((await h.kv.get("meegle/events/inbox") as unknown[]).length, 1);
  h.sessions.set("ses_existing", session("ses_existing"));
  await inbox.drain();
  assert.equal(h.turns.length, 0);
  assert.equal(h.reads.length, 0);
  assert.equal((await h.kv.get(`meegle/events/receipt/${ev.key}`) as { sessionId: string }).sessionId, "ses_existing");
});

test("an admitted failed turn is recorded without replaying its tools; a new comment can continue", async () => {
  const h = harness();
  const ev = delivery();
  await h.kv.put("meegle/events/inbox", JSON.parse(JSON.stringify([{ delivery: ev, sessionId: "ses_failed" }])));
  h.sessions.set("ses_failed", { id: "ses_failed", waitForCompletion: async () => ({ status: "error", errorCode: "claude_limit" }) } as ChannelSession);
  const inbox = createMeegleInbox(h.deps);
  await inbox.drain();
  assert.equal((await h.kv.get(`meegle/events/receipt/${ev.key}`) as { status: string }).status, "failed");
  assert.equal(await inbox.enqueue([ev]), 0);
  await inbox.enqueue([delivery("after-limit")]);
  await inbox.drain();
  assert.equal(h.turns.length, 1);
  assert.equal(h.turns[0]!.options!.continuationToken, meegleTicketToken(ev));
});

test("storage failure after send reuses the admitted handle; ambiguous admission after crash is never replayed", async () => {
  const h = harness();
  const ev = delivery();
  const inbox = createMeegleInbox(h.deps);
  await inbox.enqueue([ev]);
  const put = h.kv.put;
  let writes = 0;
  h.kv.put = async (key, value) => {
    writes += 1;
    if (writes === 2) throw new Error("session handle write failed");
    await put(key, value);
  };
  await inbox.drain();
  assert.equal(h.turns.length, 1);
  assert.equal(h.reads.length, 1);
  await inbox.drain();
  assert.equal(h.turns.length, 1);
  assert.deepEqual(await h.kv.get("meegle/events/inbox"), []);

  const ambiguous = delivery("ambiguous");
  await h.kv.put("meegle/events/inbox", JSON.parse(JSON.stringify([{ delivery: ambiguous, admitting: true }])));
  const restarted = createMeegleInbox(h.deps);
  await restarted.drain();
  assert.equal(h.turns.length, 1);
  assert.equal((await h.kv.get("meegle/events/inbox") as unknown[]).length, 1);
});

test("webhook returns 200 while the model is still running, persists once, and rejects bad auth", async () => {
  const h = harness();
  const old = { MEEGLE_CALLBACK_TOKEN: process.env.MEEGLE_CALLBACK_TOKEN, MEEGLE_OWNER_USER_KEY: process.env.MEEGLE_OWNER_USER_KEY, MEEGLE_EVENT_PROJECT_KEYS: process.env.MEEGLE_EVENT_PROJECT_KEYS };
  process.env.MEEGLE_CALLBACK_TOKEN = config.callbackToken;
  process.env.MEEGLE_OWNER_USER_KEY = config.ownerUserKey;
  delete process.env.MEEGLE_EVENT_PROJECT_KEYS;
  let finish!: () => void;
  const done = new Promise<void>((resolve) => { finish = resolve; });
  const waits: Promise<unknown>[] = [];
  h.deps.send = async (message, options) => {
    h.turns.push({ message, options });
    return session("ses_webhook", async () => { await done; return { status: "finished", result: "Xong" }; });
  };
  const waitUntil = (work: Promise<unknown>) => { waits.push(work); };
  try {
    channel.onStart!({ host: { kv: h.kv, mcp: h.deps.mcp }, send: h.deps.send, getSession: h.deps.getSession, logger: h.deps.logger, waitUntil } as never);
    const handler = channel.routes![0]!.handler;
    const call = (body: unknown) => handler(new Request("http://localhost/product-ops/v1/channels/meegle-events/events", { method: "POST" }), { body, waitUntil } as never);
    const response = await call(automation());
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, accepted: 1 });
    const duplicate = await call(automation());
    assert.deepEqual(await duplicate.json(), { ok: true, accepted: 0 });
    assert.equal((await h.kv.get("meegle/events/inbox") as unknown[]).length, 1);
    assert.equal((await call({ ...automation(), header: { ...automation().header, token: "wrong" } })).status, 401);
    const put = h.kv.put;
    h.kv.put = async () => { throw new Error("disk unavailable"); };
    assert.equal((await call(automation("cannot-persist"))).status, 503);
    h.kv.put = put;
    finish();
    await Promise.all(waits);
    assert.equal(h.turns.length, 1);
  } finally {
    finish();
    await channel.onStop!();
    for (const [key, value] of Object.entries(old)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

test("the marker decides the DM; a missing marker or failed turn is never silent", () => {
  const ev = { ...delivery(), projectKey: "onjs37" };
  const notice = (result: string, status = "finished") => meegleNotice(ev, { status, result });
  assert.equal(notice("[im lặng]\nTicket đã đóng."), undefined);
  assert.equal(notice("Đã đọc ticket.\n\n**[im lặng]**\nXong."), undefined);
  const text = notice("Đã đọc ticket.\n[cần làm]\nBạn kiểm tra lại <at user_id=\"ou_x\">Ha</at>.")!;
  assert.match(text, /\(https:\/\/project\.larksuite\.com\/onjs37\/issue\/detail\/123\)\n\nBạn kiểm tra lại @Ha\.$/);
  assert.equal(text.includes("cần làm"), false);
  assert.match(notice("Ticket có câu hỏi.")!, /Ticket có câu hỏi/);
  assert.match(notice("[im lặng]", "error")!, /chưa xử lý xong/);
  assert.ok(notice(`[cần làm]\n${"x".repeat(9_000)}`)!.length < 3_300);
});

test("a DM goes out once; a failed send retries the message without replaying the turn, then gives up", async () => {
  const h = harness();
  const sent: string[] = [];
  let ok = false;
  const deps = { ...h.deps, notice: { render: (event: MeegleDelivery) => event.workItemId === "124" ? undefined : "cần bạn", send: async (_text: string, key: string) => { sent.push(key); return { ok }; } } };
  await createMeegleInbox(deps).enqueue([delivery(), delivery("quiet", { id: "124" })]);
  await createMeegleInbox(deps).drain();
  assert.equal(sent.length, 1);
  assert.equal(h.turns.length, 2);
  ok = true;
  await createMeegleInbox(deps).drain();
  await createMeegleInbox(deps).drain();
  assert.equal(sent.length, 2);
  assert.equal(new Set(sent).size, 1);
  assert.ok(sent[0]!.length <= 50);
  assert.equal(h.turns.length, 2);
  assert.deepEqual(await h.kv.get("meegle/events/inbox"), []);

  ok = false;
  const inbox = createMeegleInbox(deps);
  await inbox.enqueue([delivery("dead-token")]);
  for (let i = 0; i < 8; i += 1) await inbox.drain();
  assert.equal(sent.length, 7);
  assert.deepEqual(await h.kv.get("meegle/events/inbox"), []);
});
