// AI chạy ngay trong repo đích cho route coding. Host lo: chọn engine, tạo worktree riêng,
// chạy CLI nền, và lấy bằng chứng từ git. Cách viết bản giao và cách trả lời nằm ở prompt.
import { execFile, spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { access, mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runGit, WORK_BRANCH_PREFIX, type GitMode } from "./source-trace/git";

export type EngineId = "claude" | "codex" | "cursor";
export const ENGINE_IDS: readonly EngineId[] = ["claude", "codex", "cursor"];
export type Mode = "fix" | "assess";

export type EngineConfig = {
  command: string;
  model?: string;
  allow?: string[];
  deny?: string[];
  network?: boolean;
};

export type RepoAgentConfig = {
  default: EngineId;
  repos: Record<string, string>;
  detect: { files: string[]; engine: EngineId }[];
  timeoutMinutes: number;
  engines: Record<EngineId, EngineConfig>;
};

export type JobStatus = "prepared" | "running" | "done" | "failed" | "cancelled" | "timeout";

export type Job = {
  id: string;
  engine: EngineId;
  engineReason: string;
  mode: Mode;
  repoPath: string;
  repoName: string;
  worktree: string;
  gitDir: string;
  branch: string;
  base: string;
  baseCommit: string;
  check: string;
  status: JobStatus;
  pid: number;
  run: number;
  startedAt: string;
  endedAt?: string;
  exitCode?: number | null;
  sessionId?: string;
  text?: string;
  error?: string;
  channelId?: string;
  continuationToken?: string;
};

const CONFIG_URL = new URL("../../repo-agents.json", import.meta.url);
const BRIEF_URL = new URL("./repo-agent-brief.md", import.meta.url);
const CHECK_TIMEOUT_MS = 15 * 60 * 1000;
const OUTPUT_TAIL = 4_000;

export function repoAgentRoot(): string {
  return path.join(homedir(), ".product-ops", "repo-agent");
}

// ===== cấu hình và chọn engine (thuần) =====

export function isEngine(value: unknown): value is EngineId {
  return typeof value === "string" && (ENGINE_IDS as readonly string[]).includes(value);
}

export function parseConfig(raw: unknown): RepoAgentConfig {
  const value = isRecord(raw) ? raw : {};
  const engines = isRecord(value.engines) ? value.engines : {};
  const parsedEngines = {} as Record<EngineId, EngineConfig>;
  const fallback: Record<EngineId, string> = { claude: "claude", codex: "codex", cursor: "cursor-agent" };
  for (const id of ENGINE_IDS) {
    const item = isRecord(engines[id]) ? engines[id] : {};
    parsedEngines[id] = {
      command: typeof item.command === "string" && item.command !== "" ? item.command : fallback[id],
      model: typeof item.model === "string" ? item.model : "",
      allow: stringList(item.allow),
      deny: stringList(item.deny),
      network: item.network === true,
    };
  }
  const repos: Record<string, string> = {};
  if (isRecord(value.repos)) {
    for (const [key, engine] of Object.entries(value.repos)) if (typeof engine === "string") repos[key] = engine;
  }
  const detect: RepoAgentConfig["detect"] = [];
  if (Array.isArray(value.detect)) {
    for (const rule of value.detect) {
      if (isRecord(rule) && isEngine(rule.engine)) detect.push({ files: stringList(rule.files), engine: rule.engine });
    }
  }
  const timeout = typeof value.timeoutMinutes === "number" && value.timeoutMinutes > 0 ? value.timeoutMinutes : 45;
  return { default: isEngine(value.default) ? value.default : "claude", repos, detect, timeoutMinutes: timeout, engines: parsedEngines };
}

export async function loadConfig(): Promise<RepoAgentConfig> {
  try {
    return parseConfig(JSON.parse(await readFile(fileURLToPath(CONFIG_URL), "utf8")));
  } catch {
    return parseConfig({});
  }
}

export type EngineChoice = { ok: true; engine: EngineId; reason: string } | { ok: false; error: string };

/**
 * Thứ tự: engine người dùng nêu > repos[tên|path] > detect theo file repo > default > engine đầu tiên đã cài.
 * Engine người dùng nêu hoặc cấu hình riêng cho repo mà chưa cài thì báo lỗi, không tự đổi.
 */
export function chooseEngine(input: {
  requested?: string;
  repoPath: string;
  repoName: string;
  config: RepoAgentConfig;
  presentFiles: readonly string[];
  installed: readonly EngineId[];
}): EngineChoice {
  const { config, installed } = input;
  const missing = (engine: EngineId) =>
    `Engine ${engine} chưa cài trên máy (lệnh ${config.engines[engine].command}). Đã cài: ${installed.join(", ") || "không có"}.`;
  const requested = input.requested?.trim().toLowerCase();
  if (requested) {
    if (!isEngine(requested)) return { ok: false, error: `Không biết engine ${requested}. Có: ${ENGINE_IDS.join(", ")}.` };
    return installed.includes(requested) ? { ok: true, engine: requested, reason: "người dùng chọn" } : { ok: false, error: missing(requested) };
  }
  const configured = config.repos[input.repoPath] ?? config.repos[input.repoName];
  if (configured !== undefined) {
    if (!isEngine(configured)) return { ok: false, error: `repo-agents.json đặt engine lạ cho ${input.repoName}: ${configured}.` };
    return installed.includes(configured)
      ? { ok: true, engine: configured, reason: "cấu hình cho repo trong repo-agents.json" }
      : { ok: false, error: missing(configured) };
  }
  for (const rule of config.detect) {
    const hit = rule.files.find((file) => input.presentFiles.includes(file));
    if (hit !== undefined && installed.includes(rule.engine)) {
      return { ok: true, engine: rule.engine, reason: `repo có ${hit}` };
    }
  }
  if (installed.includes(config.default)) return { ok: true, engine: config.default, reason: "mặc định" };
  if (installed.length > 0) return { ok: true, engine: installed[0], reason: `mặc định ${config.default} chưa cài` };
  return { ok: false, error: "Máy chưa cài CLI nào: claude, codex, hoặc cursor-agent." };
}

// ===== lệnh từng engine (thuần) =====

export type Invocation = { command: string; args: string[]; stdin?: string };

export function buildInvocation(input: {
  engine: EngineId;
  config: EngineConfig;
  prompt: string;
  cwd: string;
  gitDir: string;
  lastMessageFile: string;
  resumeId?: string;
}): Invocation {
  const { engine, config, prompt, cwd, gitDir, lastMessageFile, resumeId } = input;
  const model = config.model ? ["--model", config.model] : [];
  if (engine === "claude") {
    return {
      command: config.command,
      args: [
        "-p",
        ...(resumeId ? ["--resume", resumeId] : []),
        "--output-format", "json",
        "--permission-mode", "acceptEdits",
        "--setting-sources", "project,local",
        ...model,
        ...(config.allow?.length ? ["--allowedTools", config.allow.join(",")] : []),
        ...(config.deny?.length ? ["--disallowedTools", config.deny.join(",")] : []),
      ],
      stdin: prompt,
    };
  }
  if (engine === "codex") {
    // Worktree ghi commit vào .git chung của repo gốc, nằm ngoài worktree: phải mở quyền ghi.
    const sandbox = [
      "-c", 'sandbox_mode="workspace-write"',
      "-c", `sandbox_workspace_write.writable_roots=[${JSON.stringify(gitDir)}]`,
      ...(config.network ? ["-c", "sandbox_workspace_write.network_access=true"] : []),
    ];
    const head = resumeId ? ["exec", "resume", resumeId] : ["exec", "-C", cwd];
    return {
      command: config.command,
      args: [...head, "--json", "-o", lastMessageFile, ...sandbox, ...(config.model ? ["-m", config.model] : []), "-"],
      stdin: prompt,
    };
  }
  return {
    command: config.command,
    args: [
      "-p",
      "--output-format", "json",
      "--force",
      "--trust",
      "--workspace", cwd,
      ...model,
      ...(resumeId ? ["--resume", resumeId] : []),
      prompt,
    ],
  };
}

export type ParsedOutput = { sessionId?: string; text: string; isError: boolean; error?: string };

export function parseOutput(engine: EngineId, stdout: string, lastMessage: string): ParsedOutput {
  const lines = stdout.split("\n").map((line) => line.trim()).filter((line) => line.startsWith("{"));
  const objects: Record<string, unknown>[] = [];
  for (const line of lines) {
    try {
      const value = JSON.parse(line);
      if (isRecord(value)) objects.push(value);
    } catch {
      // dòng không phải JSON
    }
  }
  if (engine === "codex") {
    let sessionId: string | undefined;
    let error: string | undefined;
    for (const event of objects) {
      if (event.type === "thread.started" && typeof event.thread_id === "string") sessionId = event.thread_id;
      if (event.type === "turn.failed" || event.type === "error") {
        const detail = isRecord(event.error) ? event.error.message : event.message;
        error = typeof detail === "string" ? detail : "codex báo lỗi.";
      }
    }
    const text = lastMessage.trim();
    return { sessionId, text, isError: error !== undefined || text === "", error: error ?? (text === "" ? "codex không trả câu cuối." : undefined) };
  }
  const result = [...objects].reverse().find((item) => item.type === "result" || "result" in item);
  if (result === undefined) return { text: "", isError: true, error: `${engine} không trả JSON kết quả.` };
  const text = typeof result.result === "string" ? result.result.trim() : "";
  const sessionId = typeof result.session_id === "string" ? result.session_id : undefined;
  const isError = result.is_error === true || text === "";
  return { sessionId, text, isError, error: isError ? (text || `${engine} báo lỗi.`) : undefined };
}

export function composePrompt(template: string, input: { branch: string; base: string; mode: Mode; brief: string }): string {
  return template
    .replaceAll("{{branch}}", input.branch)
    .replaceAll("{{base}}", input.base)
    .replaceAll("{{mode}}", input.mode === "fix" ? "sửa" : "đánh giá")
    .replace("{{brief}}", input.brief.trim());
}

export function branchSlug(text: string): string {
  const slug = text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug || "viec";
}

export type Gate = { name: string; ok: boolean; note: string };

/** Cổng của host: chỉ dựa trên git và exit code, không dựa trên lời agent. */
export function gates(input: {
  mode: Mode;
  branch: string;
  expectedBranch: string;
  commits: number;
  dirty: string[];
  check?: { command: string; exitCode: number | null };
}): Gate[] {
  const list: Gate[] = [];
  const onMain = input.branch === "main" || input.branch === "master";
  list.push({
    name: "nhánh",
    ok: input.branch === input.expectedBranch && !onMain,
    note: input.branch === input.expectedBranch ? `đúng nhánh ${input.branch}` : `đang ở ${input.branch || "(detached)"}, cần ${input.expectedBranch}`,
  });
  if (input.mode === "fix") {
    list.push({ name: "commit", ok: input.commits > 0, note: `${input.commits} commit mới so với nhánh gốc` });
    list.push({ name: "cây sạch", ok: input.dirty.length === 0, note: input.dirty.length === 0 ? "không còn thay đổi chưa commit" : `còn: ${input.dirty.slice(0, 8).join(", ")}` });
  } else {
    list.push({
      name: "không sửa",
      ok: input.commits === 0 && input.dirty.length === 0,
      note: input.commits === 0 && input.dirty.length === 0 ? "chế độ đánh giá, không đụng file" : "chế độ đánh giá nhưng đã sửa hoặc commit",
    });
  }
  if (input.check !== undefined) {
    list.push({
      name: "kiểm tra",
      ok: input.check.exitCode === 0,
      note: `${input.check.command} → exit ${input.check.exitCode ?? "timeout"}`,
    });
  }
  return list;
}

// ===== tác động phụ =====

export async function installedEngines(config: RepoAgentConfig): Promise<EngineId[]> {
  const found: EngineId[] = [];
  for (const id of ENGINE_IDS) {
    const ran = await exec("/bin/sh", ["-c", 'command -v "$1"', "sh", config.engines[id].command], process.cwd(), 5_000);
    if (ran.code === 0 && ran.stdout.trim() !== "") found.push(id);
  }
  return found;
}

export async function presentFiles(repoPath: string, config: RepoAgentConfig): Promise<string[]> {
  const names = new Set(config.detect.flatMap((rule) => rule.files));
  const present: string[] = [];
  for (const name of names) {
    try {
      await access(path.join(repoPath, name));
      present.push(name);
    } catch {
      // không có
    }
  }
  return present;
}

export async function locateRepo(repoPath: string): Promise<{ ok: true; path: string; name: string } | { ok: false; error: string }> {
  try {
    const info = await stat(repoPath);
    if (!info.isDirectory()) return { ok: false, error: "Không thấy thư mục repo." };
  } catch {
    return { ok: false, error: "Không thấy thư mục repo." };
  }
  const top = await git(repoPath, ["rev-parse", "--show-toplevel"]);
  if (top.code !== 0) return { ok: false, error: "Thư mục này không phải checkout git." };
  const root = await realpath(top.stdout.trim());
  return { ok: true, path: root, name: path.basename(root) };
}

export type Worktree = { ok: true; dir: string; branch: string; base: string; baseCommit: string; gitDir: string } | { ok: false; error: string };

/**
 * Tạo worktree mới từ nhánh gốc, không đụng checkout người dùng đang làm. Không fetch: base là ref có sẵn trên máy,
 * mặc định `main` (không có thì `origin/main`), giống ref mà nhánh source đã ghim khi đọc. `base` nhận cả dạng
 * `ref@sha` trong provenance của report, khi đó worktree dựng đúng commit đã đọc.
 */
export async function prepareWorktree(input: { repoPath: string; repoName: string; jobId: string; slug: string; base?: string }): Promise<Worktree> {
  const { repoPath } = input;
  const pinned = /^(.+)@([0-9a-f]{7,40})$/i.exec(input.base?.trim() ?? "");
  const candidates = pinned ? [pinned[2]!] : input.base ? [input.base, `origin/${input.base}`] : ["main", "origin/main"];
  let base = "";
  for (const ref of candidates) {
    if ((await git(repoPath, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).code === 0) {
      base = ref;
      break;
    }
  }
  if (base === "") return { ok: false, error: pinned ? `Không thấy commit ${pinned[2]} (${pinned[1]}) trên máy.` : input.base ? `Không thấy nhánh ${input.base}.` : "Không thấy nhánh main hoặc origin/main." };
  const baseCommit = (await git(repoPath, ["rev-parse", `${base}^{commit}`])).stdout.trim();
  if (pinned) base = `${pinned[1]}@${baseCommit.slice(0, 7)}`;
  const commonDir = (await git(repoPath, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).stdout.trim();
  const branch = `${WORK_BRANCH_PREFIX}${input.slug}-${input.jobId.slice(-4)}`;
  const workRoot = worktreeRoot();
  const dir = path.join(workRoot, input.repoName, input.jobId);
  await mkdir(path.dirname(dir), { recursive: true });
  const added = await git(repoPath, ["worktree", "add", "-b", branch, dir, baseCommit], { mode: "work", workRoot, timeoutMs: 120_000 });
  if (added.code !== 0) return { ok: false, error: `Không tạo được worktree: ${added.stderr.trim().slice(0, 300)}` };
  return { ok: true, dir, branch, base, baseCommit, gitDir: commonDir };
}

function worktreeRoot(): string {
  return path.join(repoAgentRoot(), "worktrees");
}

function jobDir(id: string): string {
  return path.join(repoAgentRoot(), "jobs", id);
}

export async function saveJob(job: Job): Promise<void> {
  await mkdir(jobDir(job.id), { recursive: true });
  await writeFile(path.join(jobDir(job.id), "job.json"), JSON.stringify(job, null, 2), { mode: 0o600 });
}

export async function loadJob(id: string): Promise<Job | undefined> {
  if (!/^ra_[a-z0-9]+$/.test(id)) return undefined;
  try {
    return JSON.parse(await readFile(path.join(jobDir(id), "job.json"), "utf8")) as Job;
  } catch {
    return undefined;
  }
}

export async function loadTemplate(): Promise<string> {
  return readFile(fileURLToPath(BRIEF_URL), "utf8");
}

const watchers = new Map<string, NodeJS.Timeout>();

/**
 * Chạy engine nền. Tiến trình tách khỏi server, ghi stdout ra file; server khởi động lại thì
 * refreshJob đọc lại từ file. onDone chỉ gọi khi tiến trình kết thúc trong process này.
 */
export async function launch(job: Job, config: RepoAgentConfig, prompt: string, onDone: (job: Job) => void): Promise<Job> {
  const dir = jobDir(job.id);
  await mkdir(dir, { recursive: true });
  const run = job.run + 1;
  const outFile = path.join(dir, `out-${run}.log`);
  const errFile = path.join(dir, `err-${run}.log`);
  const lastFile = path.join(dir, `last-${run}.txt`);
  await writeFile(path.join(dir, `prompt-${run}.txt`), prompt, { mode: 0o600 });
  const invocation = buildInvocation({
    engine: job.engine,
    config: config.engines[job.engine],
    prompt,
    cwd: job.worktree,
    gitDir: job.gitDir,
    lastMessageFile: lastFile,
    resumeId: run > 1 ? job.sessionId : undefined,
  });
  const out = openSync(outFile, "w", 0o600);
  const err = openSync(errFile, "w", 0o600);
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(CLAUDECODE$|CLAUDE_CODE_ENTRYPOINT$)/.test(key)) delete env[key];
  let child;
  try {
    child = spawn(invocation.command, invocation.args, {
      cwd: job.worktree,
      env,
      detached: true,
      stdio: [invocation.stdin === undefined ? "ignore" : "pipe", out, err],
    });
  } finally {
    closeSync(out);
    closeSync(err);
  }
  if (invocation.stdin !== undefined) child.stdin?.end(invocation.stdin);
  const started: Job = {
    ...job,
    run,
    pid: child.pid ?? 0,
    status: "running",
    startedAt: new Date().toISOString(),
    endedAt: undefined,
    exitCode: undefined,
    text: undefined,
    error: undefined,
  };
  await saveJob(started);
  const timer = setTimeout(() => {
    void (async () => {
      const current = await loadJob(job.id);
      if (current?.status !== "running" || current.run !== run) return;
      killTree(current.pid);
      await saveJob({ ...current, status: "timeout", endedAt: new Date().toISOString(), error: `Quá ${config.timeoutMinutes} phút.` });
    })();
  }, config.timeoutMinutes * 60_000);
  timer.unref();
  watchers.set(job.id, timer);
  child.on("error", (error) => {
    void saveJob({ ...started, status: "failed", endedAt: new Date().toISOString(), error: `Không chạy được ${invocation.command}: ${error.message}` });
  });
  child.on("exit", (code) => {
    clearTimeout(timer);
    watchers.delete(job.id);
    void (async () => {
      const current = await loadJob(job.id);
      if (current === undefined || current.run !== run || current.status !== "running") {
        if (current !== undefined) onDone(current);
        return;
      }
      const done = await finish(current, code);
      onDone(done);
    })();
  });
  child.unref();
  return started;
}

async function finish(job: Job, exitCode: number | null): Promise<Job> {
  const dir = jobDir(job.id);
  const stdout = await readFile(path.join(dir, `out-${job.run}.log`), "utf8").catch(() => "");
  const last = await readFile(path.join(dir, `last-${job.run}.txt`), "utf8").catch(() => "");
  const stderr = await readFile(path.join(dir, `err-${job.run}.log`), "utf8").catch(() => "");
  const parsed = parseOutput(job.engine, stdout, last);
  const failed = parsed.isError || (exitCode !== null && exitCode !== 0);
  const done: Job = {
    ...job,
    status: failed ? "failed" : "done",
    endedAt: new Date().toISOString(),
    exitCode,
    sessionId: parsed.sessionId ?? job.sessionId,
    text: parsed.text,
    error: failed ? (parsed.error ?? (stderr.trim().split("\n").slice(-3).join(" ") || `thoát mã ${exitCode}`)) : undefined,
  };
  await saveJob(done);
  return done;
}

/** Job ghi running mà tiến trình đã mất (server khởi động lại): đọc kết quả từ file. */
export async function refreshJob(job: Job): Promise<Job> {
  if (job.status !== "running" || pidAlive(job.pid)) return job;
  return finish(job, null);
}

export async function cancelJob(job: Job): Promise<Job> {
  if (job.status !== "running") return job;
  killTree(job.pid);
  const timer = watchers.get(job.id);
  if (timer) clearTimeout(timer);
  const cancelled: Job = { ...job, status: "cancelled", endedAt: new Date().toISOString() };
  await saveJob(cancelled);
  return cancelled;
}

export type Evidence = {
  branch: string;
  head: string;
  commits: string[];
  files: string[];
  diffStat: string;
  dirty: string[];
  check?: { command: string; exitCode: number | null; tail: string };
  gates: Gate[];
};

export async function collectEvidence(job: Job, runCheck: boolean): Promise<Evidence> {
  const cwd = job.worktree;
  const branch = (await git(cwd, ["branch", "--show-current"])).stdout.trim();
  const head = (await git(cwd, ["rev-parse", "--short", "HEAD"])).stdout.trim();
  const range = `${job.baseCommit}..HEAD`;
  const commits = lines((await git(cwd, ["log", "--oneline", range])).stdout);
  const files = lines((await git(cwd, ["diff", "--name-only", range])).stdout);
  const diffStat = (await git(cwd, ["diff", "--stat", range])).stdout.trim().slice(-OUTPUT_TAIL);
  const dirty = lines((await git(cwd, ["status", "--porcelain"])).stdout).filter((line) => !/\snode_modules\/?$/.test(line));
  let check: Evidence["check"];
  if (runCheck && job.check.trim() !== "") {
    const ran = await exec("/bin/sh", ["-c", job.check], cwd, CHECK_TIMEOUT_MS);
    check = { command: job.check, exitCode: ran.code, tail: `${ran.stdout}\n${ran.stderr}`.trim().slice(-OUTPUT_TAIL) };
  }
  return {
    branch,
    head,
    commits,
    files,
    diffStat,
    dirty,
    check,
    gates: gates({ mode: job.mode, branch, expectedBranch: job.branch, commits: commits.length, dirty, check }),
  };
}

export function newJobId(): string {
  return `ra_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

// ===== tiện ích =====

function pidAlive(pid: number): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function killTree(pid: number): void {
  if (!pid) return;
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // đã thoát
    }
  }
}

type ExecResult = { code: number | null; stdout: string; stderr: string };

function exec(command: string, args: string[], cwd: string, timeout = 60_000): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile(command, args, { cwd, timeout, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === "number" ? error.code : null;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/** Mọi lệnh git của host đi qua wrapper (allowlist, không push/fetch/remote). Lỗi trả về như exit code, không ném. */
async function git(repo: string, args: string[], opts: { mode?: GitMode; workRoot?: string; timeoutMs?: number } = {}): Promise<ExecResult> {
  try {
    const { stdout } = await runGit(repo, args, { timeoutMs: 60_000, ...opts });
    return { code: 0, stdout, stderr: "" };
  } catch (error) {
    const e = error as { code?: unknown; stdout?: unknown; stderr?: unknown; message?: string };
    return { code: typeof e.code === "number" ? e.code : 1, stdout: String(e.stdout ?? ""), stderr: String(e.stderr || e.message || "") };
  }
}

function lines(text: string): string[] {
  return text.split("\n").map((line) => line.trimEnd()).filter((line) => line.trim() !== "");
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
