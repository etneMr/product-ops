import assert from "node:assert/strict";
import test from "node:test";
import { indexNeed, reindexQuestion, timeoutReady, userAnsweredSinceAsk, REINDEX_WAIT_MS } from "./reindex-gate";

test("graph thiếu hoặc chậm mới cần index", () => {
  assert.deepEqual(indexNeed("Chưa có graph GitNexus"), { needed: true });
  assert.deepEqual(indexNeed("GitNexus: 4 vùng · chậm 12 commit"), { needed: true, behind: 12 });
  assert.deepEqual(indexNeed("GitNexus: 4 vùng"), { needed: false });
});

test("câu hỏi nêu trạng thái graph và mốc 5 phút", () => {
  assert.match(reindexQuestion("web", undefined), /chưa có/);
  assert.match(reindexQuestion("web", 3), /chậm 3 commit/);
  assert.match(reindexQuestion("web", 3), /5 phút/);
});

test("timeout chỉ đúng sau 5 phút", () => {
  const askedAt = 1_000;
  assert.equal(timeoutReady(askedAt, askedAt + REINDEX_WAIT_MS - 1), false);
  assert.equal(timeoutReady(askedAt, askedAt + REINDEX_WAIT_MS), true);
});

test("yes cần tin người dùng sau lần hỏi", () => {
  const ask = JSON.stringify({ type: "actions.requested", data: { calls: [{ name: "reindex-repo", input: { action: "ask" } }] } });
  const user = JSON.stringify({ type: "message.received", data: { text: "index đi" } });
  assert.equal(userAnsweredSinceAsk([user, ask]), false);
  assert.equal(userAnsweredSinceAsk([ask, user]), true);
  assert.equal(userAnsweredSinceAsk([user]), false);
});
