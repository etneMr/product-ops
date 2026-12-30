import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pinRepo, resolveRef } from "./pin";

const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const sh = (cwd: string, args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();

test("pinRepo: đọc main dù checkout chính đang ở nhánh khác và có sửa chưa commit", async () => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "pin-")));
  const repo = path.join(base, "r");
  const root = path.join(base, "trees");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  writeFileSync(path.join(repo, "a.txt"), "on main\n");
  sh(repo, ["add", "."]);
  sh(repo, ["commit", "-qm", "m1"]);
  sh(repo, ["checkout", "-qb", "feature"]);
  writeFileSync(path.join(repo, "a.txt"), "on feature, uncommitted\n");

  const pinned = await pinRepo({ id: "svc", path: repo }, { root });
  assert.equal(readFileSync(path.join(pinned.path, "a.txt"), "utf8"), "on main\n");
  assert.match(pinned.ref ?? "", /^main@[0-9a-f]{7} \(\d{4}-\d{2}-\d{2}\)$/);
  assert.equal(readFileSync(path.join(repo, "a.txt"), "utf8"), "on feature, uncommitted\n", "checkout của owner không đổi");
  assert.equal(sh(repo, ["branch", "--show-current"]), "feature");

  // dùng lại khi cùng sha; sang sha mới thì giữ bản cũ còn đang dùng, bỏ khi đã lâu không dùng
  assert.equal((await pinRepo({ id: "svc", path: repo }, { root })).path, pinned.path);
  sh(repo, ["checkout", "-q", "main"]);
  writeFileSync(path.join(repo, "a.txt"), "main v2\n");
  sh(repo, ["commit", "-qam", "m2"]);
  const next = await pinRepo({ id: "svc", path: repo }, { root });
  assert.notEqual(next.path, pinned.path);
  assert.equal(readFileSync(path.join(next.path, "a.txt"), "utf8"), "main v2\n");
  assert.equal(existsSync(pinned.path), true, "lượt khác có thể còn đang đọc");
  const old = new Date(Date.now() - 2 * 3_600_000);
  utimesSync(pinned.path, old, old);
  await pinRepo({ id: "svc", path: repo }, { root });
  assert.equal(existsSync(pinned.path), false);
});

test("resolveRef: ưu tiên origin/main, không có thì main, không có cả hai thì lỗi", async () => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "pin-")));
  const repo = path.join(base, "r");
  execFileSync("git", ["init", "-q", "-b", "develop", repo]);
  writeFileSync(path.join(repo, "a"), "x");
  sh(repo, ["add", "."]);
  sh(repo, ["commit", "-qm", "m"]);
  await assert.rejects(resolveRef(repo), /không có ref/);
  sh(repo, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
  assert.equal((await resolveRef(repo)).name, "origin/main");
  sh(repo, ["branch", "main"]);
  assert.equal((await resolveRef(repo)).name, "origin/main");
  sh(repo, ["update-ref", "-d", "refs/remotes/origin/main"]);
  assert.equal((await resolveRef(repo)).name, "main");
});

test("pinRepo: fetch rồi đọc origin/main, main của owner không đổi; mất remote thì đọc bản có sẵn và ghi rõ", async () => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "pin-")));
  const upstream = path.join(base, "up");
  const repo = path.join(base, "r");
  const root = path.join(base, "trees");
  execFileSync("git", ["init", "-q", "-b", "main", upstream]);
  const commit = (text: string) => { writeFileSync(path.join(upstream, "a.txt"), text); sh(upstream, ["add", "."]); sh(upstream, ["commit", "-qm", text]); };
  commit("v1");
  execFileSync("git", ["clone", "-q", upstream, repo]);
  const ownerMain = sh(repo, ["rev-parse", "main"]);
  commit("v2");
  const read = (r: { path: string }) => readFileSync(path.join(r.path, "a.txt"), "utf8");

  const pinned = await pinRepo({ id: "svc", path: repo }, { root });
  assert.equal(read(pinned), "v2");
  assert.match(pinned.ref ?? "", /^origin\/main@[0-9a-f]{7} \(\d{4}-\d{2}-\d{2}\)$/);
  assert.equal(sh(repo, ["rev-parse", "main"]), ownerMain);

  commit("v3");
  assert.equal(read(await pinRepo({ id: "svc", path: repo }, { root })), "v2", "vừa fetch thì không fetch lại");
  assert.equal(read(await pinRepo({ id: "svc", path: repo }, { root, fetchTtlMs: 0 })), "v3");

  sh(repo, ["remote", "set-url", "origin", path.join(base, "gone")]);
  const offline = await pinRepo({ id: "svc", path: repo }, { root, fetchTtlMs: 0 });
  assert.equal(read(offline), "v3");
  assert.match(offline.ref ?? "", /^origin\/main@.*không fetch được, có thể cũ\)$/);
});
