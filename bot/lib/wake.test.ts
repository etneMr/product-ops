import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createMemoryKv } from "@grok/agent-sdk/kv";
import { bindRelay, relayStatus, startRelay, stopRelay, wakeRelay } from "./relay-runner";
import { sleptFor, watchWake } from "./wake";

test("sleptFor: timer trễ ít là bình thường, trễ hơn một phút là máy vừa sleep", () => {
  assert.equal(sleptFor(0, 15_000), undefined);
  assert.equal(sleptFor(0, 60_000), undefined);
  assert.equal(sleptFor(0, 75_000), 60_000);
  assert.equal(sleptFor(0, 7_215_000), 7_200_000);
  assert.equal(sleptFor(100_000, 0), undefined);
});

test("watchWake báo một lần cho mỗi lần sleep, và dừng được", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let now = 0;
  const step = (ms: number) => {
    now += ms;
    t.mock.timers.tick(15_000);
  };
  const slept: number[] = [];
  const stop = watchWake((ms) => slept.push(ms), () => now);
  step(15_000);
  assert.deepEqual(slept, []);
  step(3_615_000);
  assert.deepEqual(slept, [3_600_000]);
  step(15_000);
  assert.equal(slept.length, 1);
  stop();
  step(3_615_000);
  assert.equal(slept.length, 1);
});

test("nhóm: máy thức thì đọc lại sau vài giây, không chờ hết chu kỳ; listener tắt thì không đọc", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "wake-"));
  const calls = path.join(dir, "calls");
  writeFileSync(calls, "");
  const fake = path.join(dir, "lark-cli");
  writeFileSync(fake, `#!/usr/bin/env node
if (process.argv.includes("+chat-messages-list")) require("fs").appendFileSync(${JSON.stringify(calls)}, "x");
process.stdout.write(JSON.stringify({ ok: true, data: { messages: [] } }));
`);
  chmodSync(fake, 0o755);
  const before = process.env.LARK_CLI;
  process.env.LARK_CLI = fake;
  const kv = createMemoryKv();
  await kv.put("relay/subscriptions", [{ chatId: "oc_a", name: "A", mode: "group", external: false, subscribedAt: 1 }]);
  const reads = () => readFileSync(calls, "utf8").length;
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 120 && !ok(); i += 1) await new Promise((done) => setTimeout(done, 100));
  };
  try {
    bindRelay({ send: (async () => ({ id: "s" })) as never, kv: kv as never, logger: () => {} } as never);
    wakeRelay(3_600_000);
    assert.equal(relayStatus().nextPollAt, undefined);
    assert.equal(startRelay().ok, true);
    await until(() => relayStatus().phase === "ready" && relayStatus().nextPollAt !== undefined);
    assert.equal(reads(), 1);
    assert.ok(relayStatus().nextPollAt! - Date.now() > 60_000);
    wakeRelay(3_600_000);
    await until(() => reads() === 2);
    assert.equal(reads(), 2);
  } finally {
    await stopRelay();
    if (before === undefined) delete process.env.LARK_CLI;
    else process.env.LARK_CLI = before;
  }
});
