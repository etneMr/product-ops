import assert from "node:assert/strict";
import test from "node:test";
import { outboundBlock } from "./outbound-guard";

test("outbound guard: no reply, no group send, DM only to the owner", () => {
  const owner = "ou_owner";
  assert.ok(outboundBlock({ action: "reply" }, owner));
  assert.ok(outboundBlock({ action: "send", chatId: "oc_group" }, owner));
  assert.ok(outboundBlock({ action: "send", chatId: "oc_group", userId: owner }, owner));
  assert.ok(outboundBlock({ action: "send", userId: "ou_other" }, owner));
  assert.ok(outboundBlock({ action: "send", userId: owner }, undefined));
  assert.equal(outboundBlock({ action: "send", userId: owner }, owner), undefined);
  assert.equal(outboundBlock({ action: "messages", chatId: "oc_group" }, owner), undefined);
});
