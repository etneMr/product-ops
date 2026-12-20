import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { Needle } from "./fingerprint";
import { grepNeedles } from "./locate";

function fixture(): string {
  const repo = path.join(realpathSync(mkdtempSync(path.join(tmpdir(), "loc-"))), "r");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  mkdirSync(path.join(repo, "locales"), { recursive: true });
  writeFileSync(path.join(repo, "src/close.go"), 'package x\nfunc Close() error {\n\treturn errors.New("ERR_CONV_CLOSED")\n}\n');
  writeFileSync(path.join(repo, "src/close_test.go"), '// ERR_CONV_CLOSED in test\n');
  writeFileSync(path.join(repo, "locales/en.json"), '{\n  "chat.input.closed_hint": "This chat is closed",\n  "other": "x"\n}\n');
  writeFileSync(path.join(repo, "src/Input.tsx"), 'const t = i18n.t("chat.input.closed_hint");\n');
  writeFileSync(path.join(repo, "src/noise.ts"), Array.from({ length: 40 }, () => "const common = 1;").join("\n"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  execFileSync("git", ["-C", repo, "add", "."]);
  return repo;
}
const n = (kind: Needle["kind"], value: string): Needle => ({ kind, value, weight: 1 });

test("grepNeedles: mã lỗi ưu tiên file không phải test; mốc quá chung bị loại", async () => {
  const repo = fixture();
  const r = await grepNeedles(repo, [n("code", "ERR_CONV_CLOSED"), n("symbol", "const common")]);
  assert.equal(r.hits[0]!.file, "src/close.go");
  assert.equal(r.hits[0]!.line, 3);
  assert.deepEqual(r.ambiguous, ["const common"]);
});

test("grepNeedles: chuỗi hiển thị trong file ngôn ngữ lần sang code dùng khóa", async () => {
  const repo = fixture();
  const r = await grepNeedles(repo, [n("message", "This chat is closed")]);
  assert.ok(r.hits.some((h) => h.file === "locales/en.json"));
  const used = r.hits.find((h) => h.file === "src/Input.tsx");
  assert.ok(used, "tìm ra nơi code dùng khóa");
  assert.match(used!.via ?? "", /chat\.input\.closed_hint/);
});

test("grepNeedles: không có kết quả không phải lỗi", async () => {
  const r = await grepNeedles(fixture(), [n("code", "ERR_NOT_THERE")]);
  assert.deepEqual(r.hits, []);
});
