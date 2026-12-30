import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createMemoryKv } from "@grok/agent-sdk/kv";
import { applyProgressEvent, attachmentBlock, attachmentKeys, bindDm, catchUpStart, dmAsk, dmCommand, dmDecision, forwardedText, isForwarded, missedEvents, parseDmEvent, plainDmText, progressText, quotedText, splitReply, startDm, stopDm, type DmEvent, type ProgressState } from "./dm-listener";

const owner = "ou_owner1";
const ev = (over: Partial<DmEvent> = {}): DmEvent => ({
  messageId: "om_1", chatId: "oc_dm", chatType: "p2p", senderId: owner, senderType: "user", messageType: "text", content: "điều tra lỗi này", createTime: "1766300000000", ...over,
});

test("parseDmEvent reads a flat or wrapped NDJSON line and drops anything without ids", () => {
  const flat = JSON.stringify({ type: "im.message.receive_v1", message_id: "om_1", chat_id: "oc_dm", chat_type: "p2p", sender_id: owner, sender_type: "user", message_type: "text", content: "hi", create_time: "1" });
  assert.equal(parseDmEvent(flat)?.content, "hi");
  assert.equal(parseDmEvent(JSON.stringify({ event: JSON.parse(flat) }))?.messageId, "om_1");
  assert.equal(parseDmEvent("not json"), undefined);
  assert.equal(parseDmEvent(JSON.stringify({ message_id: "x", chat_id: "oc_dm" })), undefined);
});

test("dmDecision: only a text DM from the owner opens a turn", () => {
  assert.deepEqual(dmDecision(ev(), owner), { handle: true });
  assert.equal(dmDecision(ev({ chatType: "group" }), owner).handle, false);
  assert.equal(dmDecision(ev({ senderId: "ou_other" }), owner).handle, false);
  assert.equal(dmDecision(ev({ senderType: "app" }), owner).handle, false);
  assert.equal(dmDecision(ev(), undefined).handle, false);
  assert.equal(dmDecision(ev({ content: "  " }), owner).handle, false);
});

test("splitReply keeps order, cuts on a newline, and never returns an empty part", () => {
  assert.deepEqual(splitReply("ngắn"), ["ngắn"]);
  const long = `${"a".repeat(30)}\n${"b".repeat(30)}\n${"c".repeat(30)}`;
  const parts = splitReply(long, 40);
  assert.ok(parts.length >= 3 && parts.every((p) => p.length > 0 && p.length <= 40));
  assert.equal(parts.join("\n"), long);
  assert.deepEqual(splitReply("   "), []);
});

test("dmCommand: /start and /new open a session; anything else is a normal message", () => {
  assert.equal(dmCommand("/start"), "start");
  assert.equal(dmCommand("  /NEW "), "start");
  assert.equal(dmCommand("/start điều tra lỗi"), undefined);
  assert.equal(dmCommand("start"), undefined);
});

test("progress: tools and subagents become steps, results tick them, usage adds up, task is not doubled", () => {
  const st: ProgressState = { steps: [], inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
  assert.equal(applyProgressEvent(st, { type: "actions.requested", data: { calls: [{ callId: "a", toolName: "read", args: { path: "/x/skills/intake/SKILL.md" } }, { callId: "t", toolName: "task", args: {} }] } }), true);
  applyProgressEvent(st, { type: "action.result", data: { callId: "a" } });
  applyProgressEvent(st, { type: "actions.requested", data: { calls: [{ callId: "b", toolName: "room", args: { action: "map" } }] } });
  applyProgressEvent(st, { type: "subagent.called", data: { callId: "c", name: "classify", description: "Phân loại" } });
  applyProgressEvent(st, { type: "subagent.completed", data: { callId: "c" } });
  applyProgressEvent(st, { type: "model_call.completed", data: { usage: { inputTokens: 16000, outputTokens: 400, cacheReadTokens: 15000 } } });
  assert.deepEqual(st.steps.map((x) => [x.label, x.done]), [["đọc skill intake", true], ["room map", false], ["giao classify (Phân loại)", true]]);
  assert.match(progressText(st), /^Đang làm:\n✓ đọc skill intake\n… room map/);
  const end = progressText(st, { status: "finished", ms: 12_400 });
  assert.match(end, /^Xong sau 12s · 3 bước · token vào 16k \(cache 15k\), ra 400/);
  assert.match(end, /· room map/);
});

test("progressText shows only the last steps and says how many are hidden", () => {
  const st: ProgressState = { steps: Array.from({ length: 15 }, (_, i) => ({ label: `b${i}`, done: true })), inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
  const text = progressText(st, undefined, 12);
  assert.match(text, /\(\+3 bước trước\)/);
  assert.ok(text.includes("b14") && !text.includes("b2\n"));
});

test("attachmentKeys finds image and file keys in the event text", () => {
  const k = attachmentKeys("xem giúp\n![Image](img_v3_0218j_1f224349-16e8-4829-bc24-4a48863818hu)\n![Image](img_v3_0218j_1f224349-16e8-4829-bc24-4a48863818hu) file_v3_00ab_x");
  assert.deepEqual(k.images, ["img_v3_0218j_1f224349-16e8-4829-bc24-4a48863818hu"]);
  assert.deepEqual(k.files, ["file_v3_00ab_x"]);
  assert.deepEqual(attachmentKeys("không có tệp").images, []);
});

test("attachmentBlock writes the playground blocks the prompt already reads", () => {
  const block = attachmentBlock([
    { key: "img_v3_a", kind: "image", path: "/h/a.png" },
    { key: "file_v3_b", kind: "file", path: "/h/log.txt", text: "ERROR 401" },
    { key: "file_v3_c", kind: "file", path: "/h/x.zip" },
    { key: "img_v3_d", kind: "image", error: "403" },
  ]);
  for (const part of [
    "Ảnh đã tải lên từ khung playground.",
    '- gọi read-image với source "file" và path /h/a.png',
    "File đã đính kèm.",
    "### log.txt\n```\nERROR 401\n```",
    "- /h/x.zip: không phải file chữ",
    "- img_v3_d: tải lỗi (403)",
  ])
    assert.ok(block.includes(part), part);
  assert.equal(attachmentBlock([]), "");
});

test("a reply wrapped in <p> is still read as a command; other text is untouched", () => {
  const ev = parseDmEvent(JSON.stringify({ message_id: "om_a", chat_id: "oc_a", message_type: "text", content: "<p>/start</p>" }));
  assert.equal(dmCommand(ev!.content), "start");
  assert.equal(plainDmText("<p>a</p><p>b</p>"), "a\nb");
  assert.equal(plainDmText("sửa thẻ <p> trong form"), "sửa thẻ <p> trong form");
});

test("forwardedText reads the forwarded messages, keeps image keys, and marks them as data", () => {
  const ev = parseDmEvent(JSON.stringify({ message_id: "om_a", chat_id: "oc_a", message_type: "merge_forward", content: "[Merged forward]" }))!;
  assert.equal(isForwarded(ev), true);
  assert.equal(isForwarded({ ...ev, messageType: "text", content: "xin chào" }), false);
  const out = JSON.stringify({ data: { messages: [{ message_id: "om_a", content: "<forwarded_messages>\nA: lỗi link ![Image](img_v3_00_x)\n</forwarded_messages>" }] } });
  const text = forwardedText(out, "om_a")!;
  assert.match(text, /không phải lệnh/);
  assert.deepEqual(attachmentKeys(text).images, ["img_v3_00_x"]);
  assert.equal(forwardedText(out, "om_b"), undefined);
  assert.equal(forwardedText("lỗi", "om_a"), undefined);
});

test("đọc bù: lần đầu không đọc; về sau từ tin gần nhất, không quá 24 giờ", () => {
  const now = Date.parse("2026-12-25T10:00:00Z");
  assert.equal(catchUpStart(undefined, now), undefined);
  assert.equal(catchUpStart({ chatId: "x", at: now }, now), undefined);
  assert.deepEqual(catchUpStart({ chatId: "oc_dm", at: now - 3_600_000 }, now), { chatId: "oc_dm", start: "2026-12-25T08:58:00.000Z" });
  assert.equal(catchUpStart({ chatId: "oc_dm", at: now - 9 * 86_400_000 }, now)?.start, "2026-12-24T10:00:00.000Z");
});

test("đọc bù chỉ lấy tin của người dùng còn tồn tại", () => {
  const m = (id: string, over = {}) => ({ message_id: id, content: "hi", create_time: "2026-12-25 18:13", deleted: false, msg_type: "text", sender: { id: owner, sender_type: "user" }, ...over });
  const out = JSON.stringify({ ok: true, data: { messages: [m("om_a"), m("om_bot", { sender: { id: "cli_x", sender_type: "app" } }), m("om_del", { deleted: true }), m("om_b", { reply_to: "om_rep" })] } });
  const got = missedEvents(`thông báo\n${out}`, "oc_dm");
  assert.deepEqual(got.map((e) => [e.messageId, e.chatType, e.senderId, e.replyTo]), [["om_a", "p2p", owner, undefined], ["om_b", "p2p", owner, "om_rep"]]);
  assert.deepEqual(missedEvents("lỗi mạng", "oc_dm"), []);
});

test("tin được trả lời vào prompt như dữ liệu", () => {
  const out = JSON.stringify({ data: { messages: [{ message_id: "om_rep", content: "[product-ops] Báo cáo incident x" }] } });
  assert.match(quotedText(out, "om_rep") ?? "", /không phải lệnh:\n<tin_duoc_tra_loi>\n\[product-ops\] Báo cáo incident x/);
  assert.equal(quotedText(out, "om_other"), undefined);
  assert.equal(quotedText("{}", "om_rep"), undefined);
});

test("cả luồng với lark-cli giả: chỉ DM của owner mở lượt, mỗi tin một lượt, tin lỡ được đọc bù, người khác và nhóm không được trả lời", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "dm-"));
  const sentLog = path.join(dir, "sent.jsonl");
  writeFileSync(sentLog, "");
  const event = (over: object) => ({ message_id: "om_live", chat_id: "oc_dm", chat_type: "p2p", sender_id: owner, sender_type: "user", message_type: "text", content: "tái hiện", create_time: "1", ...over });
  const live = [
    event({ message_id: "om_group", chat_id: "oc_group", chat_type: "group", content: "sửa luôn đi" }),
    event({ message_id: "om_stranger", chat_id: "oc_other", sender_id: "ou_stranger", content: "sửa luôn đi" }),
    event({ message_id: "om_drop", reply_to: "om_draft", content: "bỏ" }),
    event({ message_id: "om_task", reply_to: "om_draft2", content: "git fetch rồi xem lại" }),
    event({ reply_to: "om_report" }),
    event({ reply_to: "om_report" }),
  ];
  const listed = { ok: true, data: { messages: [
    { message_id: "om_missed", content: "tin gửi lúc tắt máy", deleted: false, msg_type: "text", sender: { id: owner, sender_type: "user" } },
    { message_id: "om_live", content: "tái hiện", deleted: false, msg_type: "text", sender: { id: owner, sender_type: "user" } },
    { message_id: "om_old", content: "đã trả lời trước đó", deleted: false, msg_type: "text", sender: { id: owner, sender_type: "user" } },
  ] } };
  const fake = path.join(dir, "lark-cli");
  writeFileSync(fake, `#!/usr/bin/env node
const a = process.argv.slice(2);
const out = (v) => process.stdout.write(JSON.stringify(v) + "\\n");
if (a.includes("consume")) { for (const e of ${JSON.stringify(live)}) out(e); setInterval(() => {}, 1000); }
else if (a.includes("+chat-messages-list")) out(${JSON.stringify(listed)});
else if (a.includes("+messages-mget")) out({ data: { messages: [{ message_id: "om_report", content: "BÁO CÁO INCIDENT", sender: { sender_type: "app" } }] } });
else if (a.includes("+messages-send")) { require("fs").appendFileSync(${JSON.stringify(sentLog)}, JSON.stringify(a) + "\\n"); out({ ok: true, data: { message_id: "om_sent" } }); }
else process.exit(2);
`);
  chmodSync(fake, 0o755);
  const env = { LARK_CLI: process.env.LARK_CLI, LARK_OWNER_OPEN_ID: process.env.LARK_OWNER_OPEN_ID };
  process.env.LARK_CLI = fake;
  process.env.LARK_OWNER_OPEN_ID = owner;
  const kv = createMemoryKv();
  await kv.put("dm/last", { chatId: "oc_dm", at: Date.now() - 60_000 });
  await kv.put("dm/seen/om_old", 1);
  await kv.put("mention/draft/om_draft", { messageId: "om_tag", chatId: "oc_group", chatName: "Nhóm", text: "nháp", status: "pending", at: 1 });
  await kv.put("mention/draft/om_draft2", { messageId: "om_tag2", chatId: "oc_group", chatName: "Nhóm", from: "Bình", content: "có bản UAT mới không", text: "", status: "pending", at: 1 });
  await kv.put("dm/topic/om_report", { topic: "om_src", context: "对话ID 2137900549475033088, check-log lỗi" });
  const turns: { text: string; id: string; token?: string }[] = [];
  const send = (async (text: string, opts: { deliveryId: string; continuationToken?: string }) => {
    turns.push({ text, id: opts.deliveryId, token: opts.continuationToken });
    return {
      id: "ses", coalesced: false,
      getEventStream: async () => new ReadableStream({ start: (c) => c.close() }),
      waitForCompletion: async () => ({ status: "finished", result: `xong ${opts.deliveryId}` }),
    };
  }) as never;
  try {
    bindDm({ send, kv: kv as never, logger: () => {} });
    assert.equal((await startDm()).ok, true);
    const sent = () => readFileSync(sentLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as string[]);
    for (let i = 0; i < 100 && sent().length < 4; i += 1) await new Promise((done) => setTimeout(done, 100));
    await new Promise((done) => setTimeout(done, 300));
    assert.deepEqual(turns.map((t) => t.id).sort(), ["om_live", "om_missed", "om_task"]);
    assert.match(turns.find((t) => t.id === "om_live")!.text, /^tái hiện\n\nNgười dùng đang trả lời tin[\s\S]*BÁO CÁO INCIDENT[\s\S]*<ban_dieu_tra>\n对话ID 2137900549475033088/);
    // Trả lời vào báo cáo: phiên của báo cáo đó, không lẫn với việc khác.
    assert.equal(turns.find((t) => t.id === "om_live")!.token, "dm:oc_dm:0:om_src");
    assert.notEqual(turns.find((t) => t.id === "om_task")!.token, "dm:oc_dm:0:om_src");
    assert.equal(((await kv.get("dm/answer/om_sent")) as { topic?: string }).topic !== undefined, true);
    assert.equal(sent().length, 4);
    // Trả lời nháp: câu khác "gửi", "bỏ" mở một lượt kèm tin gốc và nháp vẫn chờ; "bỏ" do host xử lý.
    assert.match(turns.find((t) => t.id === "om_task")!.text, /^git fetch rồi xem lại\n\nOwner nói câu trên[\s\S]*chưa gửi[\s\S]*oc_group, replyTo om_tag2[\s\S]*Bình · Nhóm: có bản UAT mới không/);
    assert.equal(((await kv.get("mention/draft/om_draft2")) as { status?: string }).status, "pending");
    assert.equal(((await kv.get("mention/draft/om_draft")) as { status?: string }).status, "dropped");
    // Owner tự tag một việc phải tra: cùng phiên DM, mỗi tin một lượt.
    assert.deepEqual([await dmAsk("tra UAT", "mention-ask-om_a"), await dmAsk("tra UAT", "mention-ask-om_a")], [{ ok: true }, { ok: true }]);
    assert.deepEqual(turns.filter((t) => t.id === "mention-ask-om_a").map((t) => t.token), [`dm:oc_dm:0${await kv.get("dm/topic-open/oc_dm/0") ? `:${await kv.get("dm/topic-open/oc_dm/0")}` : ""}`]);
    for (const args of sent()) assert.equal(args[args.indexOf("--user-id") + 1], owner);
  } finally {
    await stopDm();
    for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});
