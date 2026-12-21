import assert from "node:assert/strict";
import test from "node:test";
import { dmDecision, parseDmEvent, splitReply, type DmEvent } from "./dm-listener";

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
