import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { engineProgressText, stepsFromLine, TranscriptTail } from "./engine-transcript";

const line = (value: unknown) => JSON.stringify(value);

test("stepsFromLine: lời AI, tool gọi, tool lỗi; dòng khác bỏ qua", () => {
  const assistant = line({ type: "assistant", timestamp: "t1", message: { content: [
    { type: "text", text: "Đọc form trước chat" },
    { type: "tool_use", name: "Bash", input: { command: "pnpm --filter widget test" } },
  ] } });
  assert.deepEqual(stepsFromLine(assistant).map((s) => [s.kind, s.text]), [["text", "Đọc form trước chat"], ["tool", "Bash pnpm --filter widget test"]]);
  const error = line({ type: "user", message: { content: [{ type: "tool_result", is_error: true, content: [{ type: "text", text: "Exit code 1" }] }] } });
  assert.deepEqual(stepsFromLine(error).map((s) => s.kind), ["error"]);
  assert.deepEqual(stepsFromLine(line({ type: "user", message: { content: "hi" } })), []);
  assert.deepEqual(stepsFromLine("not json"), []);
});

test("TranscriptTail: chỉ đọc phần mới, giữ dòng chưa trọn cho lần sau", async () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "tail-")), "s.jsonl");
  const a = line({ type: "assistant", message: { content: [{ type: "text", text: "A" }] } });
  const b = line({ type: "assistant", message: { content: [{ type: "text", text: "B" }] } });
  const tail = new TranscriptTail(file);
  assert.deepEqual(await tail.read(), [], "chưa có file");
  writeFileSync(file, `${a}\n${b.slice(0, 10)}`);
  assert.deepEqual((await tail.read()).map((s) => s.text), ["A"]);
  appendFileSync(file, `${b.slice(10)}\n`);
  assert.deepEqual((await tail.read()).map((s) => s.text), ["B"]);
  assert.deepEqual(await tail.read(), []);
});

test("engineProgressText: tiêu đề, bước gần nhất, cách chen ngang; bản cuối không còn lời mời", () => {
  const steps = Array.from({ length: 12 }, (_, i) => ({ at: "", kind: "tool" as const, text: `Read f${i}` }));
  const live = engineProgressText({ jobId: "ra_1", engine: "claude", model: "opus", branch: "hango/feat/1-x", startedAt: new Date().toISOString(), steps });
  assert.match(live, /^AI repo đang làm · job ra_1 · claude \(opus\)/);
  assert.ok(live.includes("→ Read f11") && !live.includes("→ Read f3"));
  assert.match(live, /chen ngang/);
  const done = engineProgressText({ jobId: "ra_1", engine: "claude", model: "", branch: "b", startedAt: new Date().toISOString(), steps, end: "xong" });
  assert.match(done, /^AI repo xong/);
  assert.ok(!/chen ngang/.test(done));
});
