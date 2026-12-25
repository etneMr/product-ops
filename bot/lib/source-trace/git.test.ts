import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { gitBlock, runGit } from "./git";

const ROOT = "/work";

test("gitBlock: push luôn bị chặn, mọi chế độ", () => {
  for (const mode of ["read", "work"] as const) {
    assert.match(gitBlock(mode, ["push"]) ?? "", /push/);
    assert.match(gitBlock(mode, ["push", "origin", "main"]) ?? "", /push/);
    assert.match(gitBlock(mode, ["send-pack", "x"]) ?? "", /push/);
  }
});

test("gitBlock: chế độ đọc chỉ có lệnh đọc", () => {
  assert.equal(gitBlock("read", ["log", "-L", ":fn:a.go", "-n", "5", "main"]), undefined);
  assert.equal(gitBlock("read", ["blame", "-w", "-M", "-C", "-L", "1,5", "--porcelain", "main", "--", "a.go"]), undefined);
  assert.equal(gitBlock("read", ["grep", "-n", "-F", "-e", "ERR_1", "main"]), undefined);
  assert.equal(gitBlock("read", ["show", "main:src/a.go"]), undefined);
  assert.equal(gitBlock("read", ["tag", "--contains", "abc1234"]), undefined);
  assert.equal(gitBlock("read", ["branch", "-r", "--contains", "abc1234"]), undefined);
  for (const cmd of ["checkout", "switch", "commit", "add", "reset", "fetch", "pull", "merge", "rebase", "remote", "config", "clean", "gc"]) {
    assert.ok(gitBlock("read", [cmd, "x"]), cmd);
  }
  assert.ok(gitBlock("read", ["tag", "v1"]));
  assert.ok(gitBlock("read", ["tag", "-d", "v1"]));
  assert.ok(gitBlock("read", ["branch", "newone"]));
  assert.ok(gitBlock("read", ["branch", "-D", "main"]));
  assert.ok(gitBlock("read", ["worktree", "add", "/x"]));
  assert.equal(gitBlock("read", ["worktree", "list"]), undefined);
});

test("gitBlock: luồng sửa code cho checkout, commit, worktree nhưng không push", () => {
  const o = { workRoot: ROOT };
  assert.equal(gitBlock("work", ["worktree", "add", "--detach", `${ROOT}/job1`, "abc1234"], o), undefined);
  assert.equal(gitBlock("work", ["worktree", "add", "-b", "product-ops/inc-1", `${ROOT}/job1`, "main"], o), undefined);
  assert.equal(gitBlock("work", ["checkout", "abc1234"], o), undefined);
  assert.equal(gitBlock("work", ["checkout", "-b", "product-ops/inc-1", "abc1234"], o), undefined);
  assert.equal(gitBlock("work", ["switch", "-c", "product-ops/x"], o), undefined);
  assert.equal(gitBlock("work", ["add", "src/a.go"], o), undefined);
  assert.equal(gitBlock("work", ["commit", "-m", "fix: /tmp/../x ok trong message"], o), undefined);
  assert.equal(gitBlock("work", ["log", "-n", "3"], o), undefined);
  assert.ok(gitBlock("work", ["push"], o));
  assert.ok(gitBlock("work", ["fetch"], o));
  assert.ok(gitBlock("work", ["remote", "add", "x", "y"], o));
  assert.ok(gitBlock("work", ["config", "user.name", "x"], o));
  assert.ok(gitBlock("work", ["checkout", "-b", "main-copy"], o), "nhánh mới phải có tiền tố product-ops/");
  assert.ok(gitBlock("work", ["branch", "-D", "main"], o));
  assert.ok(gitBlock("work", ["branch", "-f", "product-ops/a", "abc"], o));
  assert.ok(gitBlock("work", ["worktree", "add", "/elsewhere/job", "abc"], o), "worktree phải nằm trong workRoot");
  assert.ok(gitBlock("work", ["worktree", "add", `${ROOT}/../evil`, "abc"], o));
  assert.ok(gitBlock("work", ["worktree", "add", "abc"], { }), "thiếu workRoot");
  assert.ok(gitBlock("work", ["commit", "-F", "msg.txt"], o));
});

test("gitBlock: cờ nguy hiểm và đường dẫn ra ngoài repo", () => {
  assert.ok(gitBlock("read", ["-c", "core.pager=sh", "log"]), "cờ trước subcommand");
  assert.ok(gitBlock("read", ["log", "--output=/tmp/x"]));
  assert.ok(gitBlock("read", ["diff", "--ext-diff"]));
  assert.ok(gitBlock("read", ["show", "--textconv", "HEAD:a.txt"]));
  assert.ok(gitBlock("read", ["grep", "-O", "x"]));
  assert.ok(gitBlock("read", ["grep", "--open-files-in-pager=sh", "x"]));
  assert.ok(gitBlock("read", ["diff", "--no-index", "a", "b"]));
  assert.ok(gitBlock("read", ["show", "--git-dir=/x", "HEAD"]));
  assert.ok(gitBlock("read", ["log", "--", "../secret"]));
  assert.ok(gitBlock("read", ["log", "--", "a/../../b"]));
  assert.ok(gitBlock("read", ["log", "--", "/etc/passwd"]));
  assert.ok(gitBlock("read", []));
});

function sh(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
}

test("runGit: đọc trên ref; work chỉ đổi cây trong worktree dưới workRoot", async () => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "git-wrap-")));
  const repo = path.join(base, "owner");
  const workRoot = path.join(base, "work");
  mkdirSync(repo);
  mkdirSync(workRoot);
  sh(repo, ["init", "-q", "-b", "main"]);
  writeFileSync(path.join(repo, "a.txt"), "one\n");
  sh(repo, ["add", "."]);
  sh(repo, ["commit", "-q", "-m", "first"]);
  const first = sh(repo, ["rev-parse", "HEAD"]);
  writeFileSync(path.join(repo, "a.txt"), "one\ntwo\n");
  sh(repo, ["commit", "-qam", "second"]);

  // đọc ở ref cũ, không đụng working tree
  const old = await runGit(repo, ["show", `${first}:a.txt`]);
  assert.equal(old.stdout, "one\n");
  const g = await runGit(repo, ["grep", "-n", "-F", "-e", "two", "main"]);
  assert.match(g.stdout, /main:a\.txt:2:two/);

  // checkout trong checkout chính của owner bị chặn
  await assert.rejects(runGit(repo, ["checkout", first], { mode: "work", workRoot }), /không đổi cây|chỉ chạy trong worktree/);
  await assert.rejects(runGit(repo, ["push"], { mode: "work", workRoot }), /push/);

  // luồng sửa: worktree detached tại commit cũ, sửa, commit
  const wt = path.join(workRoot, "job1");
  await runGit(repo, ["worktree", "add", "--detach", wt, first], { mode: "work", workRoot });
  assert.equal(sh(wt, ["rev-parse", "HEAD"]), first);
  await runGit(wt, ["checkout", "-b", "product-ops/inc-1"], { mode: "work", workRoot });
  writeFileSync(path.join(wt, "a.txt"), "fixed\n");
  await runGit(wt, ["add", "a.txt"], { mode: "work", workRoot });
  await runGit(wt, ["commit", "-m", "fix: demo"], { mode: "work", workRoot });
  assert.equal(sh(wt, ["log", "-1", "--format=%an|%s"]), "product-ops|fix: demo");
  assert.equal(sh(repo, ["rev-parse", "main"]).length, 40, "main của owner không đổi");
  assert.equal(sh(repo, ["show", "HEAD:a.txt"]), "one\ntwo");

  // commit trên nhánh của owner trong worktree khác bị chặn
  const wt2 = path.join(workRoot, "job2");
  await runGit(repo, ["worktree", "add", "-b", "product-ops/inc-2", wt2, "main"], { mode: "work", workRoot });
  sh(wt2, ["switch", "-q", "--detach"]);
  sh(wt2, ["checkout", "-q", "-B", "other"]);
  writeFileSync(path.join(wt2, "b.txt"), "x\n");
  await runGit(wt2, ["add", "b.txt"], { mode: "work", workRoot });
  await assert.rejects(runGit(wt2, ["commit", "-m", "x"], { mode: "work", workRoot }), /chỉ được trên 'product-ops/);
});

test("runGit ownerCheckout: chỉ tạo nhánh product-ops/* mới, và chỉ khi cây sạch", async () => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "git-owner-")));
  const repo = path.join(base, "owner");
  mkdirSync(repo);
  sh(repo, ["init", "-q", "-b", "main"]);
  writeFileSync(path.join(repo, "a.txt"), "one\n");
  sh(repo, ["add", "."]);
  sh(repo, ["commit", "-q", "-m", "first"]);
  const head = sh(repo, ["rev-parse", "HEAD"]);
  const opts = { mode: "work" as const, ownerCheckout: true };

  await assert.rejects(runGit(repo, ["switch", "-c", "feature/x", head], opts), /product-ops/);
  await assert.rejects(runGit(repo, ["checkout", head], opts), /chỉ được 'switch -c/);
  await assert.rejects(runGit(repo, ["commit", "-m", "x"], opts), /chỉ được 'switch -c/);

  writeFileSync(path.join(repo, "a.txt"), "owner edit\n");
  await assert.rejects(runGit(repo, ["switch", "-c", "product-ops/x-1", head], opts), /chưa commit/);
  sh(repo, ["checkout", "--", "a.txt"]);

  writeFileSync(path.join(repo, "new.txt"), "untracked ok\n");
  await runGit(repo, ["switch", "-c", "product-ops/x-1", head], opts);
  assert.equal(sh(repo, ["branch", "--show-current"]), "product-ops/x-1");
});

test("gitBlock: fetch chỉ <remote> <nhánh>; tiền tố nhánh thêm theo cấu hình", () => {
  assert.equal(gitBlock("work", ["fetch", "--no-tags", "origin", "main"]), undefined);
  assert.match(gitBlock("read", ["fetch", "origin", "main"]) ?? "", /allowlist/);
  assert.match(gitBlock("work", ["fetch", "origin", "main:main"]) ?? "", /không hợp lệ/);
  assert.match(gitBlock("work", ["fetch", "origin", "+main"]) ?? "", /không hợp lệ/);
  assert.match(gitBlock("work", ["fetch", "--all"]) ?? "", /chỉ cho/);
  assert.match(gitBlock("work", ["fetch", "--upload-pack=x", "origin", "main"]) ?? "", /bị cấm/);
  assert.match(gitBlock("work", ["switch", "-c", "hango/feat/1-x", "abc"]) ?? "", /product-ops/);
  assert.equal(gitBlock("work", ["switch", "-c", "hango/feat/1-x", "abc"], { branchPrefix: "hango/" }), undefined);
  assert.match(gitBlock("work", ["switch", "-c", "main", "abc"], { branchPrefix: "hango/" }) ?? "", /phải bắt đầu/);
  assert.match(gitBlock("work", ["switch", "-c", "x", "abc"], { branchPrefix: "../" }) ?? "", /product-ops/);
});
