import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryKv } from "@grok/agent-sdk/kv";
import { claimSend, finishSend } from "./relay-claim";

test("một tin chỉ một lượt được gửi, kể cả khi hai lượt chạy cùng lúc; gửi lỗi thì gửi lại được", async () => {
  const kv = createMemoryKv();
  const both = await Promise.all([claimSend(kv, "om_1"), claimSend(kv, "om_1")]);
  assert.deepEqual(both.sort(), ["mine", "unknown"]);
  await finishSend(kv, "om_1", false);
  assert.equal(await claimSend(kv, "om_1"), "mine");
  await finishSend(kv, "om_1", true);
  assert.equal(await claimSend(kv, "om_1"), "sent");
  await kv.put("relay/sent/om_old", { at: 1 });
  assert.equal(await claimSend(kv, "om_old"), "sent", "bản ghi của phiên bản trước");
});
