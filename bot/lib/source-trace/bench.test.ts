import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { benchRepo, removedLiterals, summarize } from "./bench";

test("removedLiterals: chuỗi hiển thị và mã lỗi trong dòng bị xóa, không lấy dòng thêm hay chuỗi một từ", () => {
  const diff = ['--- a/x.go', '-\treturn errors.New("conversation is already closed")', '-\tcode := "ERR_CONV_CLOSED"', '+\treturn errors.New("new message here")', '-\tk := "short"'].join("\n");
  assert.deepEqual(removedLiterals(diff), ["conversation is already closed", "ERR_CONV_CLOSED"]);
});

test("benchRepo: chạy trên cha của commit fix và chấm theo diff của fix", async () => {
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const sh = (args: string[]) => execFileSync("git", args, { cwd: repo, env, encoding: "utf8" });
  const repo = path.join(realpathSync(mkdtempSync(path.join(tmpdir(), "bench-"))), "r");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  const f = path.join(repo, "close.go");
  writeFileSync(f, 'package x\n\nfunc Close() error {\n\treturn errors.New("conversation is already closed")\n}\n');
  writeFileSync(path.join(repo, "other.go"), "package x\n");
  sh(["add", "."]); sh(["commit", "-qm", "feat: close"]);
  const intro = sh(["rev-parse", "HEAD"]).trim();
  writeFileSync(path.join(repo, "other.go"), "package x\n// unrelated\n");
  sh(["commit", "-qam", "chore: noise"]);
  writeFileSync(f, 'package x\n\nfunc Close() error {\n\treturn errors.New("conversation closed by agent")\n}\n');
  sh(["commit", "-qam", "fix: closed message wrong"]);

  const plain = await benchRepo(repo, { limit: 5, mode: "message" });
  assert.equal(plain.length, 1);
  assert.equal(plain[0]!.needles, 0, "message thuần văn xuôi không có mốc tìm");

  const withLit = await benchRepo(repo, { limit: 5, mode: "message+literal" });
  const c = withLit[0]!;
  assert.ok(c.needles > 0 && c.hitFile && c.top1);
  assert.equal(c.introduced, "match", `commit đưa vào phải là ${intro.slice(0, 7)}`);
  const s = summarize(withLit);
  assert.deepEqual([s.cases, s.hitFile, s.introducedMatch, s.introducedGraded], [1, 1, 1, 1]);
});
