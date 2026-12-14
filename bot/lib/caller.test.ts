import assert from "node:assert/strict";
import test from "node:test";
import { callerIs, claudeCall, isEvalSession, runKey } from "./caller";

test("đường Claude: token claude:<run>.<role> cho biết vai gọi tool", async () => {
  const session = { id: "call_1", channelId: "claude", continuationKey: "eval-x_1.classify" };
  assert.deepEqual(claudeCall(session), { run: "eval-x_1", role: "classify" });
  assert.equal(runKey(session), "claude:eval-x_1");
  assert.equal(isEvalSession(session), true);
  assert.equal(await callerIs({ stateRoot: "/nonexistent", session }, "classify"), true);
  assert.equal(await callerIs({ stateRoot: "/nonexistent", session }, "judge"), false);
});

test("đường Claude: key sai dạng hoặc kênh khác không được nhận là vai nào", async () => {
  assert.equal(claudeCall({ id: "a", channelId: "claude", continuationKey: "../x.classify" }), undefined);
  assert.equal(claudeCall({ id: "a", channelId: "lark", continuationKey: "run.classify" }), undefined);
  const bad = { id: "a", channelId: "claude", continuationKey: "run" };
  assert.equal(await callerIs({ stateRoot: "/nonexistent", session: bad }, "classify"), false);
  assert.equal(runKey({ id: "ses_1", channelId: "http" }), "ses_1");
  assert.equal(isEvalSession({ id: "a", channelId: "claude", continuationKey: "run-1.gateway" }), false);
});
