import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createFileKv } from "./file-kv";
import { createIncidentStore } from "./incident-store";
import { parseGateArgs } from "./terminal-gate";

test("file kv: CAS semantics and values survive a reopen", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "gate-")), "kv.json");
  const kv = createFileKv(path);
  assert.equal((await kv.putIfAbsent("a", { n: 1 })).ok, true);
  assert.equal((await kv.putIfAbsent("a", { n: 2 })).ok, false);
  const entry = (await kv.getWithVersion("a"))!;
  assert.equal((await kv.putIfVersion("a", { n: 3 }, entry.version)).ok, true);
  assert.equal((await kv.putIfVersion("a", { n: 4 }, entry.version)).ok, false, "stale version");
  await kv.put("b/x", 1);
  await kv.put("b/y", 2);
  await kv.delete("b/x");
  const again = createFileKv(path);
  assert.deepEqual(await again.get("a"), { n: 3 });
  assert.deepEqual(await again.listKeys("b/"), ["b/y"]);
  assert.equal((await again.putIfAbsent("c", 1)).ok, true, "version counter continues past the loaded ones");
});

test("incident store works over the file kv across a restart", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "gate-")), "kv.json");
  const first = createIncidentStore({ kv: createFileKv(path), holder: "boot_1" });
  const res = await first.ingest({
    schemaVersion: 1, chatId: "oc_x", messageId: "om_1", sender: { id: "ou_a", name: "A", type: "user" },
    createdAt: "2026-12-15T03:00:00.000Z", messageType: "text", content: "x", resources: [], deleted: false, edited: false,
    ingestedAt: "2026-12-15T03:00:00.000Z",
  });
  assert.ok(res);
  const second = createIncidentStore({ kv: createFileKv(path), holder: "boot_2" });
  assert.equal((await second.getMessage("oc_x", "om_1"))?.content, "x");
});

test("gate args", () => {
  const o = parseGateArgs(["--chat", "oc_a,oc_b", "--chat", "oc_c", "--once"]);
  assert.deepEqual([o.chats, o.once, o.list], [["oc_a", "oc_b", "oc_c"], true, false]);
  assert.throws(() => parseGateArgs(["--nope"]));
});

test("file kv refuses a state file that another live process holds, and ignores a dead owner", async () => {
  const { writeFileSync } = await import("node:fs");
  const path = join(mkdtempSync(join(tmpdir(), "gate-")), "kv.json");
  writeFileSync(`${path}.lock`, "1"); // pid 1 is always alive
  assert.throws(() => createFileKv(path), /in use by process 1/);
  writeFileSync(`${path}.lock`, "2147483646"); // no such process
  assert.doesNotThrow(() => createFileKv(path));
});
