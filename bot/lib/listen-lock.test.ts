import assert from "node:assert/strict";
import { createServer, type AddressInfo } from "node:net";
import { test } from "node:test";
import { claimLarkListener, releaseLarkListener } from "./listen-lock";

test("only one process listens to Lark; the same process may claim twice; a freed lock can be claimed", async () => {
  const other = createServer();
  await new Promise<void>((done) => other.listen(0, "127.0.0.1", done));
  const port = (other.address() as AddressInfo).port;
  assert.equal((await claimLarkListener(port)).ok, false);
  await new Promise((done) => other.close(done));
  try {
    assert.equal((await claimLarkListener(port)).ok, true);
    assert.equal((await claimLarkListener(port)).ok, true);
  } finally {
    await releaseLarkListener();
  }
});
