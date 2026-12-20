// Cửa git duy nhất cho điều tra source và sửa code. Host gọi, model không có quyền chạy git.
// Hai chế độ:
//   read  - truy vết: grep/log/blame/show/... trên ref. Không đổi gì trong repo.
//   work  - luồng sửa code: thêm worktree + checkout commit/nhánh + add/commit. Chỉ trong worktree của bot.
// Cả hai: không bao giờ có push (và không có remote/config/fetch/pull). Allowlist theo subcommand, cờ nguy hiểm bị cấm.
import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export type GitMode = "read" | "work";

const READ_COMMANDS = new Set([
  "grep", "log", "blame", "show", "cat-file", "rev-parse", "rev-list", "merge-base", "describe",
  "ls-files", "ls-tree", "diff", "show-ref", "for-each-ref", "status", "tag", "branch", "worktree",
]);
// Đổi cây làm việc / index / lịch sử của worktree. Chỉ chạy trong worktree tách riêng của bot.
const TREE_COMMANDS = new Set(["checkout", "switch", "add", "commit", "restore", "reset"]);
const WORK_COMMANDS = new Set([...READ_COMMANDS, ...TREE_COMMANDS]);

// Cờ bị cấm ở mọi lệnh: chạy chương trình ngoài, ghi file ngoài repo, đọc ngoài repo, đổi cấu hình.
const FORBIDDEN_FLAGS = [
  // `-c`/`-C` đứng trước subcommand đã bị chặn (subcommand không được bắt đầu bằng '-'); sau subcommand `-C` là cờ copy của blame.
  "--config", "--config-env", "--exec-path", "--git-dir", "--work-tree", "--namespace", "--super-prefix",
  "--output", "--ext-diff", "--exec", "--upload-pack", "--receive-pack", "--open-files-in-pager", "-O",
  "--textconv",
  "--no-index", "--paginate", "--template", "--separate-git-dir", "--recurse-submodules",
];
// tag/branch có thể tạo/xoá; ở chế độ đọc chỉ cho dạng liệt kê.
const MUTATING_REF_FLAGS = [
  "-d", "-D", "-m", "-M", "-f", "-F", "-c", "-C", "-u", "-s", "-S", "--delete", "--move", "--copy", "--force",
  "--set-upstream-to", "--unset-upstream", "--edit-description", "--track", "--no-track",
];
const LIST_FLAGS = ["--contains", "--no-contains", "--merged", "--no-merged", "--list", "-l", "--points-at", "--show-current", "-r", "--remotes", "--format"];

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_BUFFER = 4 << 20;

export type GitCheckOptions = {
  /** Thư mục gốc cho worktree của bot (vd ~/.product-ops/repo-agent). Bắt buộc ở chế độ work. */
  workRoot?: string;
};

/** Lý do bị chặn, hoặc undefined nếu hợp lệ. Thuần, không chạm hệ thống file (trừ path.resolve). */
export function gitBlock(mode: GitMode, args: readonly string[], opts: GitCheckOptions = {}): string | undefined {
  const sub = args[0];
  if (!sub || sub.startsWith("-")) return "thiếu subcommand";
  if (sub === "push" || sub === "send-pack") return "git push bị cấm";
  const allowed = mode === "work" ? WORK_COMMANDS : READ_COMMANDS;
  if (!allowed.has(sub)) return `subcommand '${sub}' không nằm trong allowlist (${mode})`;

  const rest = args.slice(1);
  // Giá trị của -m (commit message) là văn bản tự do, không kiểm đường dẫn/cờ.
  const free = new Set<number>();
  if (sub === "commit") rest.forEach((a, i) => { if (a === "-m" || a === "--message") free.add(i + 1); });

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (free.has(i)) continue;
    const flag = a.startsWith("--") ? a.split("=")[0]! : a;
    if (FORBIDDEN_FLAGS.includes(flag) || FORBIDDEN_FLAGS.some((f) => f.startsWith("--") && a.startsWith(`${f}=`))) {
      return `cờ '${flag}' bị cấm`;
    }
    if (sub !== "worktree" && escapesRepo(a)) return `đường dẫn ra ngoài repo: '${a}'`;
  }

  if (sub === "tag" || sub === "branch") {
    const listing = rest.some((a) => LIST_FLAGS.includes(a.split("=")[0]!));
    const mutating = rest.some((a) => MUTATING_REF_FLAGS.includes(a));
    if (mutating && !(mode === "work" && sub === "branch")) return `${sub}: chỉ cho phép liệt kê`;
    if (mode === "read" && !listing) return `${sub}: ở chế độ đọc cần cờ liệt kê (--contains, --list, ...)`;
    if (mode === "work" && sub === "tag" && !listing) return "tag: không tạo tag";
  }

  if (sub === "worktree") {
    const action = rest[0];
    if (action === "list") return undefined;
    if (mode !== "work") return "worktree: chế độ đọc chỉ có 'list'";
    if (action !== "add" && action !== "remove") return `worktree ${action ?? ""}: chỉ add, remove, list`;
    if (!opts.workRoot) return "worktree: thiếu workRoot";
    const target = positional(rest.slice(1), ["-b", "-B"])[0];
    if (!target) return `worktree ${action}: thiếu đường dẫn`;
    if (!isUnder(opts.workRoot, target)) return `worktree ${action}: đường dẫn phải nằm trong ${opts.workRoot}`;
  }

  if (sub === "reset" && rest.some((a) => a === "--merge" || a === "--keep")) return "reset: dùng --soft/--mixed/--hard trong worktree của bot";
  if (sub === "commit" && rest.some((a) => a === "-F" || a === "--file" || a === "--template" || a === "-t")) return "commit: dùng -m, không đọc file";
  if (mode === "work") {
    for (const name of newBranchNames(sub, rest)) {
      if (!name.startsWith(WORK_BRANCH_PREFIX)) return `nhánh mới phải bắt đầu bằng '${WORK_BRANCH_PREFIX}': '${name}'`;
    }
    if (sub === "branch" && rest.some((a) => ["-f", "--force", "-m", "-M", "--move", "-c", "-C", "--copy"].includes(a))) return "branch: không ép, đổi tên hay sao chép nhánh";
  }
  return undefined;
}

/** Nhánh do bot tạo luôn nằm dưới tiền tố này, để không đụng nhánh của owner. */
export const WORK_BRANCH_PREFIX = "product-ops/";

function newBranchNames(sub: string, rest: readonly string[]): string[] {
  const out: string[] = [];
  if (sub === "checkout" || sub === "switch" || sub === "worktree") {
    rest.forEach((a, i) => { if (["-b", "-B", "-c", "-C"].includes(a) && rest[i + 1]) out.push(rest[i + 1]!); });
  }
  if (sub === "branch" && !rest.some((a) => LIST_FLAGS.includes(a.split("=")[0]!))) {
    const name = positional(rest, [])[0];
    if (name) out.push(name);
  }
  return out;
}

export function isTreeCommand(args: readonly string[]): boolean {
  const sub = args[0] ?? "";
  if (TREE_COMMANDS.has(sub)) return true;
  // `branch <tên>` tạo nhánh trong repo; `worktree add` không đổi cây làm việc nhưng tạo nhánh mới nếu có -b.
  return sub === "branch" && !args.slice(1).some((a) => LIST_FLAGS.includes(a.split("=")[0]!));
}

function escapesRepo(arg: string): boolean {
  if (arg.startsWith("-")) return false;
  if (arg.startsWith("/") || arg.startsWith("~")) return true;
  return arg.split(/[\\/]/).includes("..");
}

function positional(args: readonly string[], valueFlags: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (valueFlags.includes(a)) { i++; continue; }
    if (a.startsWith("-")) continue;
    out.push(a);
  }
  return out;
}

function isUnder(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export type GitResult = { stdout: string; truncated: boolean };
export type GitRunOptions = GitCheckOptions & {
  mode?: GitMode;
  timeoutMs?: number;
  maxBuffer?: number;
};

const SAFE_CONFIG = [
  "core.pager=cat", "core.fsmonitor=false", "core.hooksPath=/dev/null", "core.quotepath=false",
  "commit.gpgsign=false", "protocol.ext.allow=never", "gc.auto=0",
];

/**
 * Chạy `git -C <repo> <args>` qua execFile (không shell). Chế độ work chỉ cho phép lệnh đổi cây làm việc
 * khi `repo` là worktree phụ nằm trong `workRoot`, không phải thư mục làm việc của owner.
 */
export async function runGit(repo: string, args: readonly string[], opts: GitRunOptions = {}): Promise<GitResult> {
  const mode = opts.mode ?? "read";
  const blocked = gitBlock(mode, args, opts);
  if (blocked) throw new Error(`git bị chặn: ${blocked}`);
  const root = await realpath(repo);
  if (mode === "work" && isTreeCommand(args)) {
    if (!opts.workRoot) throw new Error("git bị chặn: thiếu workRoot");
    const workRoot = await realpath(opts.workRoot).catch(() => path.resolve(opts.workRoot!));
    if (!isUnder(workRoot, root)) throw new Error(`git bị chặn: ${args[0]} chỉ chạy trong worktree dưới ${workRoot}`);
    const [gitDir, common] = await Promise.all([
      plain(root, ["rev-parse", "--absolute-git-dir"]),
      plain(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    ]);
    if (gitDir === common) throw new Error("git bị chặn: không đổi cây làm việc của checkout chính");
    if (args[0] === "commit" || args[0] === "reset") {
      const head = await plain(root, ["symbolic-ref", "-q", "--short", "HEAD"]).catch(() => "");
      if (head && !head.startsWith(WORK_BRANCH_PREFIX)) throw new Error(`git bị chặn: ${args[0]} trên nhánh '${head}', chỉ được trên '${WORK_BRANCH_PREFIX}*' hoặc detached HEAD`);
    }
  }
  return exec(root, args, mode, opts);
}

async function plain(root: string, args: string[]): Promise<string> {
  return (await exec(root, args, "read", {})).stdout.trim();
}

async function exec(root: string, args: readonly string[], mode: GitMode, opts: GitRunOptions): Promise<GitResult> {
  const cfg = SAFE_CONFIG.flatMap((c) => ["-c", c]);
  const env = {
    ...process.env,
    GIT_PAGER: "cat",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    ...(mode === "read" ? { GIT_OPTIONAL_LOCKS: "0" } : {}),
    ...(mode === "work" ? { GIT_AUTHOR_NAME: "product-ops", GIT_AUTHOR_EMAIL: "product-ops@localhost", GIT_COMMITTER_NAME: "product-ops", GIT_COMMITTER_EMAIL: "product-ops@localhost" } : {}),
  };
  try {
    const { stdout } = await run("git", ["-C", root, ...cfg, ...args], {
      timeout: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxBuffer: opts.maxBuffer ?? DEFAULT_MAX_BUFFER,
      env,
    });
    return { stdout, truncated: false };
  } catch (error) {
    const e = error as NodeJS.ErrnoException & { stdout?: string };
    if (e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return { stdout: e.stdout ?? "", truncated: true };
    throw error;
  }
}
