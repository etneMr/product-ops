// AI chạy ngay trong repo đích cho route coding. Host lo: chọn engine, chọn chỗ làm (checkout của owner
// hoặc worktree riêng), chạy CLI nền tách khỏi server, và lấy bằng chứng từ git. Cách viết bản giao và
// cách trả lời nằm ở prompt.
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdir, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { judgeFixed, runTest, testCommand, testEnv, verifyRepro, type Repro } from "./repro";
import { runGit, WORK_BRANCH_PREFIX, workPrefixes, type GitMode } from "./source-trace/git";

export type EngineId = "claude" | "codex" | "cursor";
export const ENGINE_IDS: readonly EngineId[] = ["claude", "codex", "cursor"];
/** reproduce: chỉ viết test làm lộ lỗi, không sửa code. Sửa là bước sau, trên cùng job. */
export type Mode = "fix" | "assess" | "reproduce";
/** repo: sửa ngay trong checkout của owner, trên nhánh product-ops/* mới. worktree: worktree riêng của bot. */
export type Place = "repo" | "worktree";
export const PLACES: readonly Place[] = ["repo", "worktree"];

export type EngineConfig = {
  command: string;
  model?: string;
  /** Việc phức tạp: model và mức effort mạnh hơn (vd claude: opus, high). Trống thì như việc thường. */
  complex?: { model?: string; effort?: string };
  allow?: string[];
  deny?: string[];
  network?: boolean;
};

export type RepoAgentConfig = {
  default: EngineId;
  repos: Record<string, string>;
  detect: { files: string[]; engine: EngineId }[];
  timeoutMinutes: number;
  place: Place;
  /** Remote để fetch nhánh gốc trước khi làm. */
  remote: string;
  /** Repo được giao việc sửa code (tên hoặc path). Trống là không giới hạn. */
  onlyRepos: string[];
  /** prefix: tiền tố nhánh của owner. repos: mẫu tên nhánh riêng cho repo (tên hoặc path). */
  branch: { prefix: string; repos: Record<string, string> };
  engines: Record<EngineId, EngineConfig>;
};

/** interrupted: tiến trình mất mà không để lại mã thoát (bị giết giữa chừng). Nối tiếp được bằng reply. */
export type JobStatus = "prepared" | "running" | "done" | "failed" | "cancelled" | "timeout" | "interrupted";

export type Job = {
  id: string;
  engine: EngineId;
  engineReason: string;
  mode: Mode;
  repoPath: string;
  repoName: string;
  /** Thư mục engine chạy: checkout của owner (place repo) hoặc worktree riêng. */
  worktree: string;
  place?: Place;
  /** Nhánh owner đang đứng trước khi bot chuyển checkout sang nhánh product-ops/*. */
  ownerBranch?: string;
  gitDir: string;
  branch: string;
  base: string;
  baseCommit: string;
  check: string;
  /** Kết quả tái hiện do host kiểm. Có trước khi sửa thì sau khi sửa host chạy lại đúng test này. */
  repro?: Repro;
  status: JobStatus;
  /** Loại việc cho tên nhánh (feat, fix, ...) và việc có phức tạp không (chọn model mạnh). */
  kind?: string;
  complex?: boolean;
  pid: number;
  /** Nhóm tiến trình của engine, để dừng cả cây. */
  pgid?: number;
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
const REPRO_BRIEF_URL = new URL("./repo-agent-reproduce-brief.md", import.meta.url);
const FIX_AFTER_REPRO_URL = new URL("./repo-agent-fix-after-repro.md", import.meta.url);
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
      complex: isRecord(item.complex)
        ? { model: typeof item.complex.model === "string" ? item.complex.model : "", effort: typeof item.complex.effort === "string" ? item.complex.effort : "" }
        : undefined,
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
  const place: Place = value.place === "worktree" ? "worktree" : "repo";
  const remote = typeof value.remote === "string" && /^[A-Za-z0-9._-]+$/.test(value.remote) ? value.remote : "origin";
  const rawBranch = isRecord(value.branch) ? value.branch : {};
  const prefix = typeof rawBranch.prefix === "string" ? rawBranch.prefix : WORK_BRANCH_PREFIX;
  const branchRepos: Record<string, string> = {};
  if (isRecord(rawBranch.repos)) for (const [key, tpl] of Object.entries(rawBranch.repos)) if (typeof tpl === "string") branchRepos[key] = tpl;
  return {
    default: isEngine(value.default) ? value.default : "claude",
    repos,
    detect,
    timeoutMinutes: timeout,
    place,
    remote,
    onlyRepos: stringList(value.onlyRepos),
    branch: { prefix: workPrefixes({ branchPrefix: prefix }).at(-1)!, repos: branchRepos },
    engines: parsedEngines,
  };
}

export async function loadConfig(): Promise<RepoAgentConfig> {
  try {
    return parseConfig(JSON.parse(await readFile(fileURLToPath(CONFIG_URL), "utf8")));
  } catch {
    return parseConfig({});
  }
}

/** Lý do repo này không được giao việc, hoặc undefined nếu được. */
export function repoBlock(config: Pick<RepoAgentConfig, "onlyRepos">, repo: { path: string; name: string }): string | undefined {
  if (config.onlyRepos.length === 0 || config.onlyRepos.some((item) => item === repo.name || item === repo.path)) return undefined;
  return `Repo ${repo.name} chưa được phép giao cho AI sửa. Đang cho phép: ${config.onlyRepos.join(", ")}. Muốn thêm thì ghi vào onlyRepos trong repo-agents.json.`;
}

export type EngineChoice = { ok: true; engine: EngineId; reason: string } | { ok: false; error: string };

/**
 * Thứ tự: engine người dùng nêu > repos[tên|path] > detect theo file repo > default > engine đầu tiên đã cài.
 * Engine người dùng nêu hoặc cấu hình riêng cho repo mà chưa cài thì báo lỗi, không tự đổi.
 * `claudeOnly` (tới hết `until` trong scripts/claude-runtime.json): luôn là claude, bỏ qua cả thứ tự trên.
 */
export function chooseEngine(input: {
  requested?: string;
  repoPath: string;
  repoName: string;
  config: RepoAgentConfig;
  presentFiles: readonly string[];
  installed: readonly EngineId[];
  claudeOnly?: boolean;
}): EngineChoice {
  const { config, installed } = input;
  const missing = (engine: EngineId) =>
    `Engine ${engine} chưa cài trên máy (lệnh ${config.engines[engine].command}). Đã cài: ${installed.join(", ") || "không có"}.`;
  const requested = input.requested?.trim().toLowerCase();
  if (input.claudeOnly === true) {
    if (!installed.includes("claude")) return { ok: false, error: missing("claude") };
    const swapped = requested && requested !== "claude" ? `, không dùng ${requested}` : "";
    return { ok: true, engine: "claude", reason: `đang chỉ dùng model Claude${swapped}` };
  }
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
  /** claude: id phiên đặt trước ở lượt đầu, để biết phiên ngay khi start và xem trực tiếp. */
  sessionId?: string;
  /** Việc phức tạp: dùng config.complex (model, effort) nếu có. */
  complex?: boolean;
}): Invocation {
  const { engine, config, prompt, cwd, gitDir, lastMessageFile, resumeId, sessionId } = input;
  const modelName = engineModel(config, input.complex);
  const model = modelName ? ["--model", modelName] : [];
  const effort = input.complex && config.complex?.effort ? config.complex.effort : "";
  if (engine === "claude") {
    return {
      command: config.command,
      args: [
        "-p",
        ...(resumeId ? ["--resume", resumeId] : sessionId ? ["--session-id", sessionId] : []),
        "--output-format", "json",
        "--permission-mode", "acceptEdits",
        "--setting-sources", "project,local",
        ...model,
        ...(effort ? ["--effort", effort] : []),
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
      args: [...head, "--json", "-o", lastMessageFile, ...sandbox, ...(modelName ? ["-m", modelName] : []), "-"],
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

/** Model engine sẽ dùng: việc phức tạp lấy complex.model nếu cấu hình, không thì model thường (trống = mặc định CLI). */
export function engineModel(config: EngineConfig, complex?: boolean): string {
  return (complex && config.complex?.model) || config.model || "";
}

// ===== tên nhánh (thuần) =====

export const BRANCH_KINDS = ["feat", "fix", "chore", "refactor", "perf", "test", "docs"] as const;
const KIND_TEMPLATE = "{prefix}{kind}/{ticket}-{slug}";
const FLAT_TEMPLATE = "{prefix}{ticket}-{slug}";

/**
 * Mẫu tên nhánh cho repo: cấu hình riêng > đoán từ nhánh owner đã có với cùng tiền tố (có đoạn loại việc như
 * `hango/feat/...` thì giữ, không có thì bỏ) > mặc định `{prefix}{kind}/{ticket}-{slug}`.
 */
export function branchTemplate(input: { configured?: string; prefix: string; existing: readonly string[] }): string {
  if (input.configured?.trim()) return input.configured.trim();
  const mine = input.existing.filter((name) => name.startsWith(input.prefix));
  if (mine.length === 0) return KIND_TEMPLATE;
  const withKind = mine.filter((name) => (BRANCH_KINDS as readonly string[]).includes(name.slice(input.prefix.length).split("/")[0] ?? "")).length;
  return withKind * 2 >= mine.length ? KIND_TEMPLATE : FLAT_TEMPLATE;
}

export function branchName(template: string, input: { prefix: string; kind?: string; ticket?: string; slug: string }): string {
  const kind = input.kind && /^[a-z]+$/.test(input.kind) ? input.kind : "fix";
  const ticket = (input.ticket ?? "").replace(/[^A-Za-z0-9-]/g, "");
  const name = template
    .replaceAll("{prefix}", input.prefix)
    .replaceAll("{kind}", kind)
    .replaceAll("{ticket}-", ticket ? `${ticket}-` : "")
    .replaceAll("{ticket}", ticket)
    .replaceAll("{slug}", input.slug);
  return name.replace(/\/{2,}/g, "/").replace(/-{2,}/g, "-").replace(/[-/]+$/g, "");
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

const PLACE_TEXT: Record<Place, string> = {
  repo: "Thư mục hiện tại là checkout của người dùng, đã chuyển sang nhánh `{{branch}}` tách từ `{{base}}`. Người dùng xem thay đổi ngay tại đây. Chỉ sửa file trong thư mục này.",
  worktree: "Thư mục hiện tại là một git worktree riêng, trên nhánh `{{branch}}`, tách từ `{{base}}`. Chỉ sửa file trong thư mục này.",
};

export function composePrompt(template: string, input: { branch: string; base: string; mode: Mode; brief: string; place?: Place; kind?: string }): string {
  return template
    .replaceAll("{{place}}", PLACE_TEXT[input.place ?? "worktree"])
    .replaceAll("{{kind}}", input.kind || "fix")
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

/** Bản giao sửa cho phiên vừa tái hiện: test nào phải pass, và điều người dùng dặn thêm. */
export async function fixAfterReproBrief(repro: Repro | undefined, note: string): Promise<string> {
  const text = await readFile(fileURLToPath(FIX_AFTER_REPRO_URL), "utf8");
  const proven = repro?.verdict === "reproduced";
  return text
    .replaceAll("{{command}}", proven ? repro.command : "chưa có")
    .replaceAll("{{files}}", proven ? repro.files.join(", ") : "chưa có")
    .replaceAll("{{proven}}", proven ? "đã tái hiện" : `chưa tái hiện được (${repro?.reason ?? "chưa kiểm"}), người dùng bảo sửa luôn`)
    .replaceAll("{{note}}", () => note.trim() || "không");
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
  /** Cổng tái hiện do repro.ts tính. */
  extra?: Gate[];
}): Gate[] {
  const list: Gate[] = [];
  const onMain = input.branch === "main" || input.branch === "master";
  list.push({
    name: "nhánh",
    ok: input.branch === input.expectedBranch && !onMain,
    note: input.branch === input.expectedBranch ? `đúng nhánh ${input.branch}` : `đang ở ${input.branch || "(detached)"}, cần ${input.expectedBranch}`,
  });
  if (input.mode === "fix") {
    list.push({ name: "commit", ok: input.commits > 0, note: `${input.commits} commit mới ${input.extra?.length ? "sau commit tái hiện" : "so với nhánh gốc"}` });
    list.push(cleanTree(input.dirty));
  } else if (input.mode === "reproduce") {
    list.push(cleanTree(input.dirty));
  } else {
    list.push({
      name: "không sửa",
      ok: input.commits === 0 && input.dirty.length === 0,
      note: input.commits === 0 && input.dirty.length === 0 ? "chế độ đánh giá, không đụng file" : "chế độ đánh giá nhưng đã sửa hoặc commit",
    });
  }
  list.push(...(input.extra ?? []));
  if (input.check !== undefined) {
    list.push({
      name: "kiểm tra",
      ok: input.check.exitCode === 0,
      note: `${input.check.command} → exit ${input.check.exitCode ?? "timeout"}`,
    });
  }
  return list;
}

function cleanTree(dirty: string[]): Gate {
  return { name: "cây sạch", ok: dirty.length === 0, note: dirty.length === 0 ? "không còn thay đổi chưa commit" : `còn: ${dirty.slice(0, 8).join(", ")}` };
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
export async function prepareWorktree(input: { repoPath: string; repoName: string; jobId: string; branch: string; branchPrefix?: string; remote?: string; base?: string }): Promise<Worktree> {
  const { repoPath, branch } = input;
  const resolved = await resolveBase(repoPath, input.base, input.remote ?? "origin");
  if (!resolved.ok) return resolved;
  const { base, baseCommit } = resolved;
  const commonDir = (await git(repoPath, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).stdout.trim();
  const workRoot = worktreeRoot();
  const dir = path.join(workRoot, input.repoName, input.jobId);
  await mkdir(path.dirname(dir), { recursive: true });
  const added = await git(repoPath, ["worktree", "add", "-b", branch, dir, baseCommit], { mode: "work", workRoot, branchPrefix: input.branchPrefix, timeoutMs: 120_000 });
  if (added.code !== 0) return { ok: false, error: `Không tạo được worktree: ${added.stderr.trim().slice(0, 300)}` };
  return { ok: true, dir, branch, base, baseCommit, gitDir: commonDir };
}

export type OwnerCheckout = { ok: true; dir: string; branch: string; base: string; baseCommit: string; gitDir: string; ownerBranch: string } | { ok: false; error: string };

/**
 * Sửa ngay trong checkout của owner: tạo nhánh product-ops/* từ nhánh gốc rồi chuyển checkout sang đó.
 * Chỉ khi cây sạch (file chưa track thì giữ nguyên) và không job nào khác đang chạy trên checkout này.
 * Không tự chuyển về nhánh cũ: owner xem thay đổi ở đây, nhánh cũ ghi trong `ownerBranch`.
 */
export async function prepareOwnerCheckout(input: { repoPath: string; jobId: string; branch: string; branchPrefix?: string; remote?: string; base?: string; busy?: (dir: string) => Promise<Job | undefined> }): Promise<OwnerCheckout> {
  const { repoPath } = input;
  const other = await (input.busy ?? runningJobIn)(repoPath);
  if (other !== undefined) return { ok: false, error: `Job ${other.id} đang chạy trong checkout này. Chờ xong, hủy, hoặc dùng place worktree.` };
  // Không trim cả khối: cột trạng thái porcelain bắt đầu bằng khoảng trắng (" M a.txt").
  const dirty = lines((await git(repoPath, ["status", "--porcelain", "--untracked-files=no"])).stdout);
  if (dirty.length > 0) {
    const files = dirty.map((line) => line.slice(3)).slice(0, 8).join(", ");
    return { ok: false, error: `Repo còn thay đổi chưa commit (${files}). Commit hoặc stash trước, hoặc dùng place worktree.` };
  }
  const resolved = await resolveBase(repoPath, input.base, input.remote ?? "origin");
  if (!resolved.ok) return resolved;
  const { base, baseCommit } = resolved;
  const { branch } = input;
  const ownerBranch = (await git(repoPath, ["branch", "--show-current"])).stdout.trim() || (await git(repoPath, ["rev-parse", "--short", "HEAD"])).stdout.trim();
  const gitDir = (await git(repoPath, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).stdout.trim();
  const switched = await git(repoPath, ["switch", "-c", branch, baseCommit], { mode: "work", ownerCheckout: true, branchPrefix: input.branchPrefix, timeoutMs: 120_000 });
  if (switched.code !== 0) return { ok: false, error: `Không chuyển được sang nhánh mới: ${switched.stderr.trim().slice(0, 300)}` };
  return { ok: true, dir: repoPath, branch, base, baseCommit, gitDir, ownerBranch };
}

/**
 * Nhánh gốc mới nhất: fetch `<remote> <nhánh>` (mặc định main) rồi dựng từ `<remote>/<nhánh>`. Fetch lỗi thì
 * dừng, không làm trên code cũ. Base dạng `ref@sha` (provenance của report) dựng đúng commit đã ghim, không fetch.
 */
async function resolveBase(repoPath: string, wanted: string | undefined, remote: string): Promise<{ ok: true; base: string; baseCommit: string } | { ok: false; error: string }> {
  const pinned = /^(.+)@([0-9a-f]{7,40})$/i.exec(wanted?.trim() ?? "");
  if (!pinned) {
    const name = wanted?.trim().replace(new RegExp(`^${remote}/`), "") || "main";
    const fetched = await git(repoPath, ["fetch", "--no-tags", "--quiet", remote, name], { mode: "work", timeoutMs: 120_000 });
    if (fetched.code !== 0) {
      // Không tự lùi về bản cũ: người dùng phải biết và chọn.
      const local = (await git(repoPath, ["log", "-1", "--format=%h %cs", `${remote}/${name}`])).stdout.trim().split(" ");
      const offer = local.length === 2 ? ` Bản ${remote}/${name} có sẵn trên máy là ${local[0]}, ngày ${local[1]}: người dùng đồng ý dùng bản đó thì prepare lại với base ${name}@${local[0]}.` : "";
      return { ok: false, error: `Không fetch được ${remote}/${name}: ${fetched.stderr.trim().split("\n").slice(-2).join(" ").slice(0, 300)}.${offer}` };
    }
    const commit = await git(repoPath, ["rev-parse", "--verify", "--quiet", `${remote}/${name}^{commit}`]);
    if (commit.code !== 0) return { ok: false, error: `Fetch xong nhưng không thấy ${remote}/${name}.` };
    return { ok: true, base: `${remote}/${name}`, baseCommit: commit.stdout.trim() };
  }
  const found = await git(repoPath, ["rev-parse", "--verify", "--quiet", `${pinned[2]}^{commit}`]);
  if (found.code !== 0) return { ok: false, error: `Không thấy commit ${pinned[2]} (${pinned[1]}) trên máy.` };
  const baseCommit = found.stdout.trim();
  return { ok: true, base: `${pinned[1]}@${baseCommit.slice(0, 7)}`, baseCommit };
}

/** Tên nhánh cho job theo mẫu của repo; trùng nhánh đã có thì thêm đuôi jobId. */
export async function planBranch(input: { repoPath: string; repoName: string; config: RepoAgentConfig; jobId: string; slug: string; kind?: string; ticket?: string }): Promise<string> {
  const { repoPath, config } = input;
  const prefix = config.branch.prefix;
  const refs = lines((await git(repoPath, ["for-each-ref", "--format=%(refname:short)", "refs/heads", `refs/remotes/${config.remote}`])).stdout)
    .map((name) => name.replace(new RegExp(`^${config.remote}/`), ""));
  const template = branchTemplate({ configured: config.branch.repos[repoPath] ?? config.branch.repos[input.repoName], prefix, existing: refs });
  const name = branchName(template, { prefix, kind: input.kind, ticket: input.ticket, slug: input.slug });
  return refs.includes(name) ? `${name}-${input.jobId.slice(-4)}` : name;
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

export async function loadTemplate(mode: Mode = "fix"): Promise<string> {
  return readFile(fileURLToPath(mode === "reproduce" ? REPRO_BRIEF_URL : BRIEF_URL), "utf8");
}

const watchers = new Map<string, NodeJS.Timeout>();
const POLL_MS = 3_000;

// Engine chạy trong một subshell đã tách hẳn khỏi server (shell ngoài thoát ngay, subshell về init).
// Server dừng hay khởi động lại không giết engine. Subshell ghi mã thoát ra file khi engine xong.
const DETACH_SCRIPT = '( "$@" <"$RA_IN" >"$RA_OUT" 2>"$RA_ERR"; echo $? >"$RA_EXIT" ) </dev/null >/dev/null 2>&1 & echo $!';

/**
 * Chạy engine nền và theo dõi bằng cách hỏi pid định kỳ. Xong thì đọc kết quả từ file và gọi onDone.
 * Server khởi động lại thì `resumeJobs` theo dõi tiếp các job còn chạy và báo các job đã mất.
 */
export async function launch(job: Job, config: RepoAgentConfig, prompt: string, onDone: (job: Job) => void): Promise<Job> {
  const dir = jobDir(job.id);
  await mkdir(dir, { recursive: true });
  const run = job.run + 1;
  const files = runFiles(job.id, run);
  const sessionId = job.engine === "claude" && run === 1 ? randomUUID() : job.sessionId;
  const invocation = buildInvocation({
    engine: job.engine,
    config: config.engines[job.engine],
    prompt,
    cwd: job.worktree,
    gitDir: job.gitDir,
    lastMessageFile: files.last,
    resumeId: run > 1 ? job.sessionId : undefined,
    sessionId: run === 1 ? sessionId : undefined,
    complex: job.complex,
  });
  await writeFile(path.join(dir, `prompt-${run}.txt`), prompt, { mode: 0o600 });
  await writeFile(files.input, invocation.stdin ?? "", { mode: 0o600 });
  const env: NodeJS.ProcessEnv = { ...process.env, RA_IN: files.input, RA_OUT: files.out, RA_ERR: files.err, RA_EXIT: files.exit };
  for (const key of Object.keys(env)) if (/^(CLAUDECODE$|CLAUDE_CODE_ENTRYPOINT$)/.test(key)) delete env[key];
  let spawned: { pid: number; pgid: number };
  try {
    spawned = await spawnDetached(invocation, job.worktree, env);
  } catch (error) {
    const failed: Job = { ...job, run, status: "failed", startedAt: new Date().toISOString(), endedAt: new Date().toISOString(), error: `Không chạy được ${invocation.command}: ${error instanceof Error ? error.message : error}` };
    await saveJob(failed);
    onDone(failed);
    return failed;
  }
  const started: Job = {
    ...job,
    run,
    pid: spawned.pid,
    pgid: spawned.pgid,
    sessionId,
    status: "running",
    startedAt: new Date().toISOString(),
    endedAt: undefined,
    exitCode: undefined,
    text: undefined,
    error: undefined,
  };
  await saveJob(started);
  watchJob(started, config.timeoutMinutes, onDone);
  return started;
}

function spawnDetached(invocation: Invocation, cwd: string, env: NodeJS.ProcessEnv): Promise<{ pid: number; pgid: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn("/bin/sh", ["-c", DETACH_SCRIPT, "sh", invocation.command, ...invocation.args], {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += String(chunk)));
    child.stderr.on("data", (chunk) => (stderr += String(chunk)));
    child.on("error", reject);
    child.on("exit", () => {
      const pid = Number.parseInt(stdout.trim(), 10);
      if (!Number.isFinite(pid) || pid <= 0) return reject(new Error(stderr.trim() || "không lấy được pid"));
      resolve({ pid, pgid: child.pid ?? pid });
    });
  });
}

/** Theo dõi một job đang chạy trong process này. Gọi lại an toàn: mỗi job chỉ một watcher. */
export function watchJob(job: Job, timeoutMinutes: number, onDone: (job: Job) => void): void {
  if (watchers.has(job.id)) return;
  const deadline = Date.parse(job.startedAt) + timeoutMinutes * 60_000;
  const timer = setInterval(() => {
    void (async () => {
      const current = await loadJob(job.id);
      if (current === undefined || current.run !== job.run || current.status !== "running") {
        stopWatching(job.id);
        return;
      }
      if (pidAlive(current.pid)) {
        if (Date.now() < deadline) return;
        stopWatching(job.id);
        killTree(current);
        const timedOut: Job = { ...current, status: "timeout", endedAt: new Date().toISOString(), error: `Quá ${timeoutMinutes} phút.` };
        await saveJob(timedOut);
        onDone(timedOut);
        return;
      }
      stopWatching(job.id);
      onDone(await finish(current));
    })().catch(() => undefined);
  }, POLL_MS);
  timer.unref();
  watchers.set(job.id, timer);
}

function stopWatching(id: string): void {
  const timer = watchers.get(id);
  if (timer) clearInterval(timer);
  watchers.delete(id);
}

/**
 * Khi server khởi động: job còn ghi running mà engine vẫn sống thì theo dõi tiếp; engine đã mất thì chốt
 * kết quả từ file và báo qua onDone. Không có job này thì server cũ đã chết cùng lời báo, owner chờ mãi.
 */
export async function resumeJobs(config: RepoAgentConfig, onDone: (job: Job) => void): Promise<{ watching: string[]; finished: Job[] }> {
  const watching: string[] = [];
  const finished: Job[] = [];
  for (const job of await listJobs()) {
    if (job.status !== "running") continue;
    if (pidAlive(job.pid)) {
      watchJob(job, config.timeoutMinutes, onDone);
      watching.push(job.id);
      continue;
    }
    const done = await finish(job);
    finished.push(done);
    onDone(done);
  }
  return { watching, finished };
}

async function finish(job: Job): Promise<Job> {
  const files = runFiles(job.id, job.run);
  const stdout = await readFile(files.out, "utf8").catch(() => "");
  const last = await readFile(files.last, "utf8").catch(() => "");
  const stderr = await readFile(files.err, "utf8").catch(() => "");
  const exitText = (await readFile(files.exit, "utf8").catch(() => "")).trim();
  const exitCode = exitText === "" ? null : Number.parseInt(exitText, 10);
  const parsed = parseOutput(job.engine, stdout, last);
  const sessionId = parsed.sessionId ?? job.sessionId ?? (job.engine === "claude" ? await latestClaudeSession(job.worktree) : undefined);
  const base = { ...job, endedAt: new Date().toISOString(), exitCode, sessionId };
  // Không có mã thoát, hoặc thoát vì tín hiệu, mà chưa có câu cuối: bị giết giữa chừng, nối tiếp được.
  if (parsed.text === "" && (exitCode === null || exitCode > 128)) {
    const done: Job = { ...base, status: "interrupted", text: undefined, error: "Tiến trình AI repo bị ngắt giữa chừng, không có câu trả lời cuối. Code đã sửa vẫn còn trong thư mục làm việc." };
    await saveJob(done);
    return done;
  }
  const failed = parsed.isError || (exitCode !== null && exitCode !== 0);
  const done: Job = {
    ...base,
    status: failed ? "failed" : "done",
    text: parsed.text,
    error: failed ? (parsed.error ?? (stderr.trim().split("\n").slice(-3).join(" ") || `thoát mã ${exitCode}`)) : undefined,
  };
  await saveJob(done);
  return done;
}

/** Job ghi running mà tiến trình đã mất: đọc kết quả từ file. */
export async function refreshJob(job: Job): Promise<Job> {
  if (job.status !== "running" || pidAlive(job.pid)) return job;
  return finish(job);
}

/**
 * Chen ngang như trong phiên Claude: dừng lượt đang chạy để chạy tiếp đúng phiên đó với tin mới của người dùng.
 * Engine lưu phiên sau mỗi bước, nên lượt sau thấy hết việc đã làm. Không báo onDone cho lượt bị dừng.
 */
export async function stopForSteer(job: Job, waitMs = 15_000): Promise<{ ok: true; job: Job } | { ok: false; error: string }> {
  if (job.status !== "running") return { ok: true, job };
  if (job.sessionId === undefined) return { ok: false, error: "Job chưa có phiên để chạy tiếp. Chờ xong rồi trả lời." };
  stopWatching(job.id);
  const steering: Job = { ...job, status: "interrupted", endedAt: new Date().toISOString(), error: "Dừng để nhận tin mới của người dùng." };
  await saveJob(steering);
  killTree(job);
  const deadline = Date.now() + waitMs;
  while (pidAlive(job.pid) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
  if (pidAlive(job.pid)) return { ok: false, error: "Engine chưa dừng sau 15 giây. Thử lại sau." };
  return { ok: true, job: steering };
}

export async function cancelJob(job: Job): Promise<Job> {
  if (job.status !== "running") return job;
  killTree(job);
  stopWatching(job.id);
  const cancelled: Job = { ...job, status: "cancelled", endedAt: new Date().toISOString() };
  await saveJob(cancelled);
  return cancelled;
}

/**
 * Gỡ worktree riêng của job đã xong, giữ nhánh và commit: nhánh đang dùng trong worktree thì owner không
 * checkout được ở repo của mình. Chỉ khi cây sạch; còn thay đổi chưa commit thì từ chối, không ép.
 */
export async function releaseWorktree(job: Job): Promise<{ ok: true; released: boolean } | { ok: false; error: string }> {
  if ((job.place ?? "worktree") !== "worktree") return { ok: true, released: false };
  if (job.status === "running" || job.status === "prepared") return { ok: false, error: `Job đang ${job.status}, chưa gỡ được.` };
  try {
    await access(job.worktree);
  } catch {
    return { ok: true, released: false };
  }
  const dirty = lines((await git(job.worktree, ["status", "--porcelain"])).stdout);
  if (dirty.length > 0) return { ok: false, error: `Worktree còn thay đổi chưa commit: ${dirty.slice(0, 5).join(", ")}` };
  const removed = await git(job.repoPath, ["worktree", "remove", job.worktree], { mode: "work", workRoot: worktreeRoot() });
  if (removed.code !== 0) return { ok: false, error: `Không gỡ được worktree: ${removed.stderr.trim().slice(0, 300)}` };
  return { ok: true, released: true };
}

/** File transcript của phiên claude: claude lưu theo thư mục chạy, ký tự không phải chữ/số thành '-'. */
export function claudeTranscript(cwd: string, sessionId: string): string {
  return path.join(claudeProjectDir(cwd), `${sessionId}.jsonl`);
}

function claudeProjectDir(cwd: string): string {
  return path.join(homedir(), ".claude", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
}

/** Job cũ chưa đặt sẵn id phiên: lấy phiên mới nhất claude ghi cho thư mục đó. */
async function latestClaudeSession(cwd: string): Promise<string | undefined> {
  const dir = claudeProjectDir(cwd);
  const names = (await readdir(dir).catch(() => [] as string[])).filter((name) => name.endsWith(".jsonl"));
  let best: { id: string; at: number } | undefined;
  for (const name of names) {
    const at = (await stat(path.join(dir, name)).catch(() => undefined))?.mtimeMs ?? 0;
    if (best === undefined || at > best.at) best = { id: name.slice(0, -".jsonl".length), at };
  }
  return best?.id;
}

async function listJobs(): Promise<Job[]> {
  const ids = await readdir(path.join(repoAgentRoot(), "jobs")).catch(() => [] as string[]);
  const jobs: Job[] = [];
  for (const id of ids) {
    const job = await loadJob(id);
    if (job !== undefined) jobs.push(job);
  }
  return jobs;
}

async function runningJobIn(dir: string): Promise<Job | undefined> {
  return (await listJobs()).find((job) => job.status === "running" && job.worktree === dir && pidAlive(job.pid));
}

function runFiles(id: string, run: number) {
  const dir = jobDir(id);
  return {
    input: path.join(dir, `in-${run}.txt`),
    out: path.join(dir, `out-${run}.log`),
    err: path.join(dir, `err-${run}.log`),
    last: path.join(dir, `last-${run}.txt`),
    exit: path.join(dir, `exit-${run}.txt`),
  };
}

export type Evidence = {
  branch: string;
  head: string;
  commits: string[];
  files: string[];
  diffStat: string;
  dirty: string[];
  check?: { command: string; exitCode: number | null; tail: string };
  /** Test tái hiện host tự chạy: trước khi sửa, và sau khi sửa nếu đã sửa. */
  repro?: Repro;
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
  const commitsAfterRepro = job.repro?.verdict === "reproduced" ? lines((await git(cwd, ["log", "--oneline", `${job.repro.head}..HEAD`])).stdout).length : undefined;
  let repro = job.repro;
  let extra: Gate[] | undefined;
  if (runCheck && job.mode === "reproduce") {
    const checked = await verifyRepro({ answer: job.text ?? "", cwd, changed: files, head });
    repro = checked.repro;
    extra = [checked.gate];
  } else if (runCheck && job.mode === "fix" && job.repro?.verdict === "reproduced") {
    const command = testCommand(job.repro.command);
    const ran = command.ok ? await runTest(command, cwd) : { exitCode: null, timedOut: false, output: command.error };
    const touched = lines((await git(cwd, ["diff", "--name-only", `${job.repro.head}..HEAD`, "--", ...job.repro.files])).stdout);
    const checked = judgeFixed(job.repro, ran, touched);
    repro = checked.repro;
    extra = checked.gates;
  }
  let check: Evidence["check"];
  // Lúc tái hiện, test mới phải fail nên kiểm tra chung của repo chưa có nghĩa.
  if (runCheck && job.mode !== "reproduce" && job.check.trim() !== "") {
    const ran = await exec("/bin/sh", ["-c", job.check], cwd, CHECK_TIMEOUT_MS, testEnv());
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
    ...(repro ? { repro } : {}),
    gates: gates({ mode: job.mode, branch, expectedBranch: job.branch, commits: commitsAfterRepro ?? commits.length, dirty, check, extra }),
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

function killTree(job: Pick<Job, "pid" | "pgid">): void {
  for (const target of [job.pgid ? -job.pgid : 0, -job.pid, job.pid]) {
    if (!target) continue;
    try {
      process.kill(target, "SIGTERM");
      return;
    } catch {
      // thử cách sau
    }
  }
}

type ExecResult = { code: number | null; stdout: string; stderr: string };

function exec(command: string, args: string[], cwd: string, timeout = 60_000, env = process.env): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile(command, args, { cwd, timeout, env, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === "number" ? error.code : null;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/** Mọi lệnh git của host đi qua wrapper (allowlist, không push/fetch/remote). Lỗi trả về như exit code, không ném. */
async function git(repo: string, args: string[], opts: { mode?: GitMode; workRoot?: string; timeoutMs?: number; ownerCheckout?: boolean; branchPrefix?: string } = {}): Promise<ExecResult> {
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
