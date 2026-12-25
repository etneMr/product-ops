import assert from "node:assert/strict";
import test from "node:test";
import { applyProgressEvent, attachmentBlock, attachmentKeys, dmCommand, dmDecision, forwardedText, isForwarded, parseDmEvent, plainDmText, progressText, splitReply, type DmEvent, type ProgressState } from "./dm-listener";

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
