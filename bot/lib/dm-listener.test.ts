import assert from "node:assert/strict";
import test from "node:test";
import { applyProgressEvent, dmCommand, dmDecision, parseDmEvent, progressText, splitReply, type DmEvent, type ProgressState } from "./dm-listener";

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
