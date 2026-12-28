import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  branchName,
  branchSlug,
  branchTemplate,
  buildInvocation,
  chooseEngine,
  collectEvidence,
  composePrompt,
  engineModel,
  fixAfterReproBrief,
  gates,
  launch,
  loadConfig,
  loadJob,
  loadTemplate,
  parseConfig,
  parseOutput,
  planBranch,
  prepareOwnerCheckout,
  prepareWorktree,
  releaseWorktree,
  repoBlock,
  resumeJobs,
  saveJob,
  stopForSteer,
  type Job,
} from "./repo-agent";
import { willReport } from "./repo-agent-notify";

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

test("đang chỉ dùng Claude thì bỏ qua engine người dùng nêu, cấu hình repo, và detect", () => {
  const only = { ...base, claudeOnly: true, repoName: "web-admin", presentFiles: [".cursor", ".codex"] };
  assert.deepEqual(chooseEngine(only), { ok: true, engine: "claude", reason: "đang chỉ dùng model Claude" });
  assert.deepEqual(chooseEngine({ ...only, requested: "Cursor" }), { ok: true, engine: "claude", reason: "đang chỉ dùng model Claude, không dùng cursor" });
  assert.equal(chooseEngine({ ...only, installed: ["cursor", "codex"] }).ok, false);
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

const gitEnv = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const gx = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: gitEnv }).trim();

/** Repo của owner có origin là repo bare cục bộ; origin/main có commit mới mà main local chưa có. */
function ownerWithRemote(prefix: string) {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  const origin = path.join(home, "origin.git");
  const repo = path.join(home, "repo");
  const other = path.join(home, "other");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  execFileSync("git", ["clone", "-q", origin, repo], { env: gitEnv });
  writeFileSync(path.join(repo, "a.txt"), "one\n");
  gx(repo, "add", ".");
  gx(repo, "commit", "-q", "-m", "one");
  gx(repo, "push", "-q", "origin", "main");
  const stale = gx(repo, "rev-parse", "HEAD");
  execFileSync("git", ["clone", "-q", origin, other], { env: gitEnv });
  gx(other, "commit", "-q", "--allow-empty", "-m", "two on origin");
  gx(other, "push", "-q", "origin", "main");
  return { home, repo, stale, latest: gx(other, "rev-parse", "HEAD") };
}

test("chỉ job mở từ DM mới tự báo kết quả; phiên web và terminal không hứa suông", async () => {
  assert.equal(willReport({ channelId: "lark-dm", continuationToken: "dm:oc_x:1" }), true);
  assert.equal(willReport({ channelId: "http", continuationToken: "evt:x" }), false);
  assert.equal(willReport({ channelId: "lark-dm" }), false);
});

test("prepareWorktree: fetch main mới nhất trước khi tạo nhánh; fetch lỗi thì dừng; ref@sha dựng đúng commit", async () => {
  const { home, repo, stale, latest } = ownerWithRemote("ra-home-");
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const def = await prepareWorktree({ repoPath: repo, repoName: "repo", jobId: "ra_test0001", branch: "hango/fix/sua-loi", branchPrefix: "hango/" });
    assert.equal(def.ok, true);
    if (!def.ok) return;
    assert.equal(def.branch, "hango/fix/sua-loi");
    assert.equal(def.base, "origin/main");
    assert.equal(def.baseCommit, latest, "dựng từ main mới nhất trên remote, không phải main cũ trên máy");
    assert.equal(gx(repo, "rev-parse", "main"), stale, "main local của owner không bị đổi");
    assert.ok(def.dir.startsWith(path.join(home, ".product-ops", "repo-agent", "worktrees")));

    const pin = await prepareWorktree({ repoPath: repo, repoName: "repo", jobId: "ra_test0002", branch: "product-ops/pin", base: `main@${stale.slice(0, 7)}` });
    assert.equal(pin.ok, true);
    if (pin.ok) assert.equal(pin.baseCommit, stale);

    const wrongPrefix = await prepareWorktree({ repoPath: repo, repoName: "repo", jobId: "ra_test0003", branch: "feature/x" });
    assert.equal(wrongPrefix.ok, false);

    gx(repo, "remote", "set-url", "origin", path.join(home, "missing.git"));
    const offline = await prepareWorktree({ repoPath: repo, repoName: "repo", jobId: "ra_test0004", branch: "hango/fix/y", branchPrefix: "hango/" });
    assert.equal(offline.ok, false);
    assert.match(offline.ok ? "" : offline.error, /Không fetch được origin\/main/);
    assert.ok(!offline.ok && offline.error.includes(`base main@${gx(repo, "rev-parse", "--short", "origin/main")}`), "nêu bản có sẵn trên máy để người dùng chọn, không tự dùng");
  } finally {
    process.env.HOME = oldHome;
  }
});

test("tên nhánh theo mẫu của repo: giữ đoạn loại việc nếu owner vẫn dùng, ticket có thì thêm", () => {
  const kindRepo = branchTemplate({ prefix: "hango/", existing: ["main", "hango/feat/16862679-prechat", "hango/feat/apps-translation", "feat/other"] });
  assert.equal(branchName(kindRepo, { prefix: "hango/", kind: "feat", ticket: "16877937", slug: "dien-ho-ten" }), "hango/feat/16877937-dien-ho-ten");
  assert.equal(branchName(kindRepo, { prefix: "hango/", kind: "fix", slug: "sua-nut" }), "hango/fix/sua-nut");
  const flatRepo = branchTemplate({ prefix: "hango/", existing: ["hango/16000-a", "hango/login-b"] });
  assert.equal(branchName(flatRepo, { prefix: "hango/", kind: "feat", ticket: "1", slug: "x" }), "hango/1-x");
  assert.equal(branchTemplate({ prefix: "hango/", existing: [] }), "{prefix}{kind}/{ticket}-{slug}");
  assert.equal(branchTemplate({ configured: "{prefix}{ticket}_{slug}", prefix: "hango/", existing: ["hango/feat/x"] }), "{prefix}{ticket}_{slug}");
});

test("planBranch: thêm đuôi jobId khi tên đã có", async () => {
  const { repo } = ownerWithRemote("ra-plan-");
  gx(repo, "branch", "hango/feat/7-viec");
  const cfg = parseConfig({ branch: { prefix: "hango/" } });
  assert.equal(await planBranch({ repoPath: repo, repoName: "repo", config: cfg, jobId: "ra_abcd1234", slug: "viec", kind: "feat", ticket: "7" }), "hango/feat/7-viec-1234");
  assert.equal(await planBranch({ repoPath: repo, repoName: "repo", config: cfg, jobId: "ra_abcd1234", slug: "khac", kind: "fix" }), "hango/fix/khac");
});

test("việc phức tạp dùng model và effort mạnh; việc thường dùng model mặc định", () => {
  const cfg = parseConfig({ engines: { claude: { model: "", complex: { model: "opus", effort: "high" } } } });
  const normal = buildInvocation({ engine: "claude", config: cfg.engines.claude, prompt: "P", cwd: "/w", gitDir: "/g", lastMessageFile: "/l" });
  assert.ok(!normal.args.includes("--model") && !normal.args.includes("--effort"));
  const hard = buildInvocation({ engine: "claude", config: cfg.engines.claude, prompt: "P", cwd: "/w", gitDir: "/g", lastMessageFile: "/l", complex: true });
  assert.deepEqual(hard.args.slice(hard.args.indexOf("--model"), hard.args.indexOf("--model") + 4), ["--model", "opus", "--effort", "high"]);
  assert.equal(engineModel(cfg.engines.codex, true), "");
  assert.equal(parseConfig({}).branch.prefix, "product-ops/");
  assert.equal(parseConfig({ branch: { prefix: "hango/" } }).branch.prefix, "hango/");
  assert.equal(parseConfig({ branch: { prefix: "../x" } }).branch.prefix, "product-ops/");
});

test("claude lượt đầu đặt sẵn --session-id, lượt sau --resume", () => {
  const first = buildInvocation({ engine: "claude", config: config.engines.claude, prompt: "P", cwd: "/w", gitDir: "/g", lastMessageFile: "/l", sessionId: "u1" });
  assert.deepEqual(first.args.slice(0, 3), ["-p", "--session-id", "u1"]);
  const again = buildInvocation({ engine: "claude", config: config.engines.claude, prompt: "P", cwd: "/w", gitDir: "/g", lastMessageFile: "/l", resumeId: "u1", sessionId: "u2" });
  assert.deepEqual(again.args.slice(0, 3), ["-p", "--resume", "u1"]);
});

test("cấu hình place mặc định repo; bản giao nói đúng chỗ làm", () => {
  assert.equal(parseConfig({}).place, "repo");
  assert.equal(parseConfig({ place: "worktree" }).place, "worktree");
  const repo = composePrompt("{{place}}", { branch: "product-ops/x", base: "main", mode: "fix", brief: "", place: "repo" });
  assert.match(repo, /checkout của người dùng.*product-ops\/x.*main/);
  const tree = composePrompt("{{place}}", { branch: "product-ops/x", base: "main", mode: "fix", brief: "" });
  assert.match(tree, /worktree riêng/);
});

test("prepareOwnerCheckout: fetch rồi chuyển checkout sang nhánh mới khi sạch, từ chối khi còn thay đổi hoặc job khác đang chạy", async () => {
  const { repo, latest } = ownerWithRemote("ra-owner-");
  gx(repo, "switch", "-q", "-c", "hango/feat/mine");
  const idle = async () => undefined;
  const base = { repoPath: repo, branchPrefix: "hango/", busy: idle };

  writeFileSync(path.join(repo, "a.txt"), "owner\n");
  const dirty = await prepareOwnerCheckout({ ...base, jobId: "ra_own0001", branch: "hango/fix/x" });
  assert.equal(dirty.ok, false);
  assert.match(dirty.ok ? "" : dirty.error, /chưa commit.*a\.txt/);
  gx(repo, "checkout", "--", "a.txt");

  const busy = await prepareOwnerCheckout({ ...base, jobId: "ra_own0002", branch: "hango/fix/x", busy: async () => ({ id: "ra_other" }) as Job });
  assert.equal(busy.ok, false);

  const ok = await prepareOwnerCheckout({ ...base, jobId: "ra_own0003", branch: "hango/feat/16877937-sua" });
  assert.equal(ok.ok, true);
  if (!ok.ok) return;
  assert.equal(ok.dir, repo);
  assert.equal(ok.ownerBranch, "hango/feat/mine");
  assert.equal(ok.baseCommit, latest);
  assert.equal(gx(repo, "branch", "--show-current"), "hango/feat/16877937-sua");
});

test("engine chạy tách khỏi server: xong thì báo; mất giữa chừng thì resumeJobs chốt interrupted", async () => {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), "ra-run-")));
  const work = path.join(home, "work");
  mkdirSync(work);
  const fake = path.join(home, "fake-claude");
  // Đọc prompt từ stdin, ghi lại tham số, trả JSON như claude -p.
  writeFileSync(fake, '#!/bin/sh\necho "$@" > "$PWD/args.txt"\ncat > "$PWD/stdin.txt"\necho \'{"type":"result","is_error":false,"result":"trạng thái: xong"}\'\n');
  chmodSync(fake, 0o755);
  const cfg = parseConfig({ engines: { claude: { command: fake } } });
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  // Timer của watchJob đã unref() để không giữ server sống. Ở đây không còn gì khác giữ event loop trong lúc chờ job.
  const keepAlive = setInterval(() => undefined, 1_000);
  try {
    const job: Job = {
      id: "ra_runtest1", engine: "claude", engineReason: "", mode: "fix", repoPath: work, repoName: "work", worktree: work, gitDir: path.join(work, ".git"),
      branch: "product-ops/x", base: "main", baseCommit: "", check: "", status: "prepared", pid: 0, run: 0, startedAt: new Date().toISOString(),
    };
    const done = await new Promise<Job>((resolve) => {
      void launch(job, cfg, "PROMPT", resolve).then((started) => {
        assert.equal(started.status, "running");
        assert.ok(started.sessionId);
      });
    });
    assert.equal(done.status, "done");
    assert.equal(done.text, "trạng thái: xong");
    assert.equal(done.exitCode, 0);
    assert.equal(readFileSync(path.join(work, "stdin.txt"), "utf8"), "PROMPT");
    assert.match(readFileSync(path.join(work, "args.txt"), "utf8"), new RegExp(`--session-id ${done.sessionId}`));

    // Server cũ chết cùng watcher; engine cũng đã mất, không để lại mã thoát.
    await saveJob({ ...job, id: "ra_runtest2", status: "running", pid: 999_999, run: 1, sessionId: "s-old" });
    const reported: Job[] = [];
    const resumed = await resumeJobs(cfg, (j) => reported.push(j));
    assert.deepEqual(resumed.finished.map((j) => j.status), ["interrupted"]);
    assert.equal(reported[0]?.id, "ra_runtest2");
    assert.equal((await loadJob("ra_runtest2"))?.status, "interrupted");
    assert.equal((await loadJob("ra_runtest2"))?.sessionId, "s-old");
  } finally {
    clearInterval(keepAlive);
    process.env.HOME = oldHome;
  }
});

test("releaseWorktree: gỡ worktree đã xong, giữ nhánh; còn thay đổi thì từ chối", async () => {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), "ra-rel-")));
  const repo = path.join(home, "repo");
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
  const g = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env }).trim();
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  g(repo, "commit", "-q", "--allow-empty", "-m", "one");
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const tree = await prepareWorktree({ repoPath: repo, repoName: "repo", jobId: "ra_rel00001", branch: "product-ops/x", base: `main@${g(repo, "rev-parse", "HEAD").slice(0, 7)}` });
    assert.equal(tree.ok, true);
    if (!tree.ok) return;
    const job: Job = {
      id: "ra_rel00001", engine: "claude", engineReason: "", mode: "fix", repoPath: repo, repoName: "repo", worktree: tree.dir, place: "worktree",
      gitDir: tree.gitDir, branch: tree.branch, base: tree.base, baseCommit: tree.baseCommit, check: "", status: "done", pid: 0, run: 1, startedAt: new Date().toISOString(),
    };
    writeFileSync(path.join(tree.dir, "a.txt"), "x\n");
    assert.equal((await releaseWorktree(job)).ok, false);
    g(tree.dir, "add", "a.txt");
    g(tree.dir, "commit", "-q", "-m", "fix");
    assert.deepEqual(await releaseWorktree(job), { ok: true, released: true });
    g(repo, "checkout", "-q", tree.branch);
    assert.equal(g(repo, "log", "-1", "--format=%s"), "fix");
    assert.deepEqual(await releaseWorktree({ ...job, place: "repo" }), { ok: true, released: false });
  } finally {
    process.env.HOME = oldHome;
  }
});

test("stopForSteer: dừng lượt đang chạy, không báo xong, để chạy tiếp đúng phiên với tin mới", async () => {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), "ra-steer-")));
  const work = path.join(home, "work");
  mkdirSync(work);
  const fake = path.join(home, "slow-claude");
  writeFileSync(fake, "#!/bin/sh\nexec sleep 30\n");
  chmodSync(fake, 0o755);
  const cfg = parseConfig({ engines: { claude: { command: fake } } });
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const job: Job = {
      id: "ra_steer001", engine: "claude", engineReason: "", mode: "fix", repoPath: work, repoName: "work", worktree: work, gitDir: path.join(work, ".git"),
      branch: "hango/fix/x", base: "origin/main", baseCommit: "", check: "", status: "prepared", pid: 0, run: 0, startedAt: new Date().toISOString(),
    };
    const reported: Job[] = [];
    const running = await launch(job, cfg, "P", (j) => reported.push(j));
    assert.equal(running.status, "running");
    const stopped = await stopForSteer(running);
    assert.equal(stopped.ok, true);
    if (!stopped.ok) return;
    assert.equal(stopped.job.status, "interrupted");
    assert.equal(stopped.job.sessionId, running.sessionId);
    await new Promise((resolve) => setTimeout(resolve, 3_500));
    assert.deepEqual(reported, [], "lượt bị chen ngang không gửi lời báo xong");
    assert.equal((await stopForSteer({ ...running, sessionId: undefined })).ok, false);
  } finally {
    process.env.HOME = oldHome;
  }
});

test("bản giao điền chỗ làm và loại commit", () => {
  assert.equal(composePrompt("{{kind}}|{{place}}", { branch: "b", base: "m", mode: "fix", brief: "", kind: "feat" }).split("|")[0], "feat");
  assert.equal(composePrompt("{{kind}}", { branch: "b", base: "m", mode: "fix", brief: "" }), "fix");
});

test("chỉ repo trong onlyRepos được giao sửa; trống là không giới hạn", async () => {
  const mono = { path: "/x/wellytalk-monorepo", name: "wellytalk-monorepo" };
  const other = { path: "/x/cs-chat-rpc", name: "cs-chat-rpc" };
  const real = await loadConfig();
  assert.equal(repoBlock(real, mono), undefined);
  assert.match(repoBlock(real, other) ?? "", /cs-chat-rpc chưa được phép/);
  assert.equal(repoBlock(parseConfig({}), other), undefined);
});

test("bản giao tái hiện không cho sửa code sản phẩm; bản giao sửa nêu đúng test phải pass", async () => {
  const text = composePrompt(await loadTemplate("reproduce"), { branch: "b", base: "main", mode: "reproduce", brief: "NỘI DUNG", place: "repo" });
  assert.match(text, /Không sửa code sản phẩm/);
  assert.match(text, /NỘI DUNG/);
  assert.doesNotMatch(text, /\{\{/);
  const repro = { verdict: "reproduced" as const, reason: "", command: "pnpm test a", sign: "s", head: "h", files: ["a.test.ts"] };
  const fix = await fixAfterReproBrief(repro, "giữ API cũ");
  assert.match(fix, /lệnh tái hiện: pnpm test a/);
  assert.match(fix, /giữ API cũ/);
  assert.doesNotMatch(fix, /\{\{/);
  assert.match(await fixAfterReproBrief({ ...repro, verdict: "not_reproduced", reason: "test pass" }, ""), /chưa tái hiện được \(test pass\)/);
});

test("vòng đầy đủ trên repo thật: tái hiện fail → sửa pass; sửa test thay vì sửa code thì bị bắt", async () => {
  const { repo } = ownerWithRemote("ra-repro-");
  gx(repo, "switch", "-q", "-c", "hango/fix/x");
  const commit = (message: string) => {
    gx(repo, "add", "-A");
    gx(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message);
  };
  writeFileSync(path.join(repo, "state.js"), "module.exports = () => 'locked';\n");
  commit("fix: code có lỗi");
  const spec = "const test=require('node:test');const assert=require('node:assert');test('mo khoa',()=>{assert.strictEqual(require('./state')(),'ready','trang thai sai: '+require('./state')())});\n";
  const baseCommit = gx(repo, "rev-parse", "HEAD");
  writeFileSync(path.join(repo, "state.test.js"), spec);
  commit("test: tái hiện");
  const answer = "trạng thái: xong\nkết luận: đã tái hiện\nlý do: trả sai trạng thái\nlệnh tái hiện: node --test state.test.js\ndấu hiệu: trang thai sai: locked";
  const job: Job = {
    id: "ra_repro001", engine: "claude", engineReason: "", mode: "reproduce", repoPath: repo, repoName: "r", worktree: repo, gitDir: path.join(repo, ".git"),
    branch: "hango/fix/x", base: "main", baseCommit, check: "false", status: "done", pid: 0, run: 1, startedAt: new Date().toISOString(), text: answer,
  };
  const before = await collectEvidence(job, true);
  assert.deepEqual(before.gates.filter((g) => !g.ok), []);
  assert.equal(before.repro?.verdict, "reproduced");
  assert.equal(before.check, undefined, "lúc tái hiện không chạy check chung");
  assert.equal((await collectEvidence(job, false)).repro, undefined, "chưa chạy thì chưa kết luận");

  const fixing: Job = { ...job, mode: "fix", check: "", repro: before.repro };
  const failed = (e: Awaited<ReturnType<typeof collectEvidence>>) => e.gates.filter((g) => !g.ok).map((g) => g.name);
  assert.deepEqual(failed(await collectEvidence(fixing, true)), ["commit", "test tái hiện"]);

  writeFileSync(path.join(repo, "state.test.js"), "require('node:test')('mo khoa',()=>{});\n");
  commit("test: nới test");
  assert.deepEqual(failed(await collectEvidence(fixing, true)), ["giữ nguyên test"]);

  writeFileSync(path.join(repo, "state.test.js"), spec);
  writeFileSync(path.join(repo, "state.js"), "module.exports = () => 'ready';\n");
  commit("fix: đúng trạng thái");
  const after = await collectEvidence(fixing, true);
  assert.deepEqual(failed(after), []);
  assert.deepEqual([after.repro?.before?.exitCodes, after.repro?.after?.exitCode], [[1, 1], 0]);
});

test("AI repo bị cấm push, và luật cấm vào tới dòng lệnh", async () => {
  const real = await loadConfig();
  const inv = buildInvocation({ engine: "claude", config: real.engines.claude, prompt: "P", cwd: "/w", gitDir: "/w/.git", lastMessageFile: "/l" });
  assert.match(inv.args.join(" "), /Bash\(git push\*\)/);
});
