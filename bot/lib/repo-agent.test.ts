import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { branchSlug, buildInvocation, chooseEngine, composePrompt, gates, parseConfig, parseOutput, prepareWorktree } from "./repo-agent";

const config = parseConfig({
  default: "claude",
  repos: { "web-admin": "codex", "/repos/legacy": "cursor" },
  detect: [
    { files: ["CLAUDE.md", ".claude"], engine: "claude" },
    { files: [".cursor"], engine: "cursor" },
  ],
});

const base = { repoPath: "/repos/app", repoName: "app", config, presentFiles: [] as string[], installed: ["claude", "codex", "cursor"] as const };

test("người dùng nêu engine thì dùng engine đó", () => {
  assert.deepEqual(chooseEngine({ ...base, requested: "Codex" }), { ok: true, engine: "codex", reason: "người dùng chọn" });
});

test("engine người dùng nêu chưa cài hoặc lạ thì báo lỗi, không tự đổi", () => {
  const missing = chooseEngine({ ...base, requested: "cursor", installed: ["claude"] });
  assert.equal(missing.ok, false);
  const unknown = chooseEngine({ ...base, requested: "grok" });
  assert.equal(unknown.ok, false);
  assert.match(unknown.ok ? "" : unknown.error, /Không biết engine grok/);
});

test("cấu hình repo theo tên hoặc path thắng detect", () => {
  const byName = chooseEngine({ ...base, repoName: "web-admin", presentFiles: ["CLAUDE.md"] });
  assert.equal(byName.ok && byName.engine, "codex");
  const byPath = chooseEngine({ ...base, repoPath: "/repos/legacy", presentFiles: ["CLAUDE.md"] });
  assert.equal(byPath.ok && byPath.engine, "cursor");
});

test("detect theo file repo, bỏ qua engine chưa cài", () => {
  const cursor = chooseEngine({ ...base, presentFiles: [".cursor"] });
  assert.deepEqual(cursor, { ok: true, engine: "cursor", reason: "repo có .cursor" });
  const skipped = chooseEngine({ ...base, presentFiles: [".cursor"], installed: ["codex"] });
  assert.equal(skipped.ok && skipped.engine, "codex");
});

test("không có gì khớp thì dùng mặc định", () => {
  assert.deepEqual(chooseEngine(base), { ok: true, engine: "claude", reason: "mặc định" });
  assert.equal(chooseEngine({ ...base, installed: [] }).ok, false);
});

test("claude đọc prompt từ stdin, nối phiên bằng --resume", () => {
  const first = buildInvocation({ engine: "claude", config: config.engines.claude, prompt: "P", cwd: "/w", gitDir: "/r/.git", lastMessageFile: "/l" });
  assert.equal(first.stdin, "P");
  assert.ok(first.args.includes("acceptEdits"));
  assert.ok(!first.args.includes("--resume"));
  const again = buildInvocation({ engine: "claude", config: config.engines.claude, prompt: "P", cwd: "/w", gitDir: "/r/.git", lastMessageFile: "/l", resumeId: "s1" });
  assert.deepEqual(again.args.slice(0, 3), ["-p", "--resume", "s1"]);
});

test("codex mở quyền ghi .git chung và resume đúng phiên", () => {
  const first = buildInvocation({ engine: "codex", config: config.engines.codex, prompt: "P", cwd: "/w", gitDir: "/r/.git", lastMessageFile: "/l" });
  assert.deepEqual(first.args.slice(0, 3), ["exec", "-C", "/w"]);
  assert.ok(first.args.includes('sandbox_workspace_write.writable_roots=["/r/.git"]'));
  const again = buildInvocation({ engine: "codex", config: config.engines.codex, prompt: "P", cwd: "/w", gitDir: "/r/.git", lastMessageFile: "/l", resumeId: "t1" });
  assert.deepEqual(again.args.slice(0, 3), ["exec", "resume", "t1"]);
});

test("đọc output từng engine", () => {
  const claude = parseOutput("claude", '{"type":"result","is_error":false,"result":"trạng thái: xong","session_id":"s1"}\n', "");
  assert.deepEqual(claude, { sessionId: "s1", text: "trạng thái: xong", isError: false, error: undefined });
  const codex = parseOutput("codex", '{"type":"thread.started","thread_id":"t1"}\n{"type":"turn.completed"}\n', "trạng thái: hỏi\n");
  assert.equal(codex.sessionId, "t1");
  assert.equal(codex.text, "trạng thái: hỏi");
  assert.equal(codex.isError, false);
  const broken = parseOutput("cursor", "not json", "");
  assert.equal(broken.isError, true);
});

test("bản giao điền nhánh, chế độ, và nội dung", () => {
  const prompt = composePrompt("{{branch}} {{base}} {{mode}}\n{{brief}}", { branch: "coding/x", base: "origin/main", mode: "assess", brief: " B " });
  assert.equal(prompt, "coding/x origin/main đánh giá\nB");
});

test("tên nhánh bỏ dấu tiếng Việt", () => {
  assert.equal(branchSlug("Sửa lỗi tải bù tin sau khi kết nối lại"), "sua-loi-tai-bu-tin-sau-khi-ket-noi-lai");
  assert.equal(branchSlug("!!!"), "viec");
});

test("cổng host: sửa cần commit, cây sạch, đúng nhánh, check exit 0", () => {
  const ok = gates({ mode: "fix", branch: "coding/x-1", expectedBranch: "coding/x-1", commits: 1, dirty: [], check: { command: "npm test", exitCode: 0 } });
  assert.ok(ok.every((gate) => gate.ok));
  const bad = gates({ mode: "fix", branch: "main", expectedBranch: "coding/x-1", commits: 0, dirty: [" M a.ts"], check: { command: "npm test", exitCode: 1 } });
  assert.deepEqual(bad.filter((gate) => !gate.ok).map((gate) => gate.name), ["nhánh", "commit", "cây sạch", "kiểm tra"]);
  const assess = gates({ mode: "assess", branch: "coding/x-1", expectedBranch: "coding/x-1", commits: 1, dirty: [] });
  assert.equal(assess.find((gate) => gate.name === "không sửa")?.ok, false);
});

test("prepareWorktree: nhánh product-ops/*, không fetch, base mặc định main, base ref@sha dựng đúng commit đã ghim", async () => {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), "ra-home-")));
  const repo = path.join(home, "repo");
  const g = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } }).trim();
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  g("commit", "-q", "--allow-empty", "-m", "one");
  const first = g("rev-parse", "HEAD");
  g("commit", "-q", "--allow-empty", "-m", "two");
  // Remote giả không tới được: nếu còn fetch thì lệnh sẽ treo/lỗi, còn wrapper thì chặn hẳn.
  g("remote", "add", "origin", "https://invalid.example/none.git");
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const def = await prepareWorktree({ repoPath: repo, repoName: "repo", jobId: "ra_test0001", slug: "sua-loi" });
    assert.equal(def.ok, true);
    if (!def.ok) return;
    assert.equal(def.branch, "product-ops/sua-loi-0001");
    assert.equal(def.base, "main");
    assert.equal(def.baseCommit, g("rev-parse", "main"));
    assert.ok(def.dir.startsWith(path.join(home, ".product-ops", "repo-agent", "worktrees")));

    const pin = await prepareWorktree({ repoPath: repo, repoName: "repo", jobId: "ra_test0002", slug: "sua-loi", base: `main@${first.slice(0, 7)}` });
    assert.equal(pin.ok, true);
    if (!pin.ok) return;
    assert.equal(pin.baseCommit, first);
    assert.equal(pin.base, `main@${first.slice(0, 7)}`);

    const missing = await prepareWorktree({ repoPath: repo, repoName: "repo", jobId: "ra_test0003", slug: "x", base: "main@deadbee" });
    assert.equal(missing.ok, false);
  } finally {
    process.env.HOME = oldHome;
  }
});
