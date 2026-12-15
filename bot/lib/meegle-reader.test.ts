import assert from "node:assert/strict";
import test from "node:test";
import { createMeegleReader } from "./meegle-reader";

test("meegle reader: no token means no connection; only the read tool is callable", async () => {
  assert.deepEqual(createMeegleReader(undefined).names(), []);
  const reader = createMeegleReader("test-token");
  assert.deepEqual(reader.names(), ["meegle"]);
  await assert.rejects(() => reader.callTool("meegle", "update_field", {}), /refused/);
  await assert.rejects(() => reader.callTool("gitnexus", "get_workitem_brief", {}), /refused/);
});
