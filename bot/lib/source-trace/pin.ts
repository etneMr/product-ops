// Ghim repo ở một ref cố định (mặc định origin/main vừa fetch) bằng worktree detached riêng của bot, để đọc code
// đúng commit đó thay vì working tree của owner. Fetch chỉ cập nhật nhánh remote-tracking, không đụng nhánh hay
// checkout của owner. Fetch lỗi thì đọc bản có sẵn và ghi rõ trong nhãn ref; nhãn luôn có sha và ngày.
import { existsSync } from "node:fs";
import { mkdir, readdir, stat, utimes } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { SearchRepo } from "../investigate/branches/source-search";
import { runGit } from "./git";

export const DEFAULT_REFS = ["origin/main", "main"] as const;
/** Trong khoảng này không fetch lại cùng một repo: một lượt điều tra ghim nhiều lần. */
const FETCH_TTL_MS = 5 * 60_000;
const FETCH_TIMEOUT_MS = 20_000;
/** Cây cũ chỉ bị bỏ khi không ai ghim lại trong khoảng này: lượt điều tra khác có thể còn đang đọc. */
const TREE_IDLE_MS = 60 * 60_000;

export type ResolvedRef = { name: string; sha: string; date: string; /** Không lấy được bản mới từ remote. */ stale?: boolean };

export function readTreeRoot(): string {
  return path.join(homedir(), ".product-ops", "read-trees");
}

const fetches = new Map<string, { at: number; ok: Promise<boolean> }>();

/** Lấy origin/main mới nhất; các lần gọi gần nhau dùng chung một kết quả. false nếu fetch lỗi. */
function fetchMain(repoPath: string, ttlMs: number): Promise<boolean> {
  const last = fetches.get(repoPath);
  if (last && Date.now() - last.at < ttlMs) return last.ok;
  const ok = runGit(repoPath, ["fetch", "--no-tags", "--quiet", "origin", "main"], { mode: "work", timeoutMs: FETCH_TIMEOUT_MS }).then(() => true, () => false);
  fetches.set(repoPath, { at: Date.now(), ok });
  return ok;
}

/** Ref đầu tiên trong danh sách có tồn tại. Chỉ đọc. */
export async function resolveRef(repoPath: string, candidates: readonly string[] = DEFAULT_REFS): Promise<ResolvedRef> {
  for (const name of candidates) {
    const sha = await runGit(repoPath, ["rev-parse", "--verify", "-q", `${name}^{commit}`]).then((r) => r.stdout.trim(), () => "");
    if (!/^[0-9a-f]{40}$/.test(sha)) continue;
    const date = (await runGit(repoPath, ["log", "-1", "--format=%cI", sha])).stdout.trim();
    return { name, sha, date };
  }
  throw new Error(`không có ref ${candidates.join(" hoặc ")} trong ${path.basename(repoPath)}`);
}

export function refLabel(ref: ResolvedRef): string {
  return `${ref.name}@${ref.sha.slice(0, 7)} (${ref.date.slice(0, 10)}${ref.stale ? ", không fetch được, có thể cũ" : ""})`;
}

/**
 * Worktree detached của `repo` tại ref, đặt dưới `root`. Dùng lại nếu đã có đúng sha;
 * bỏ các bản cũ của cùng repo đã lâu không dùng. `refs` cho sẵn thì đọc đúng ref đó, không fetch. Checkout chính của owner không bị đụng.
 */
export async function pinRepo(repo: SearchRepo, opts: { root?: string; refs?: readonly string[]; fetchTtlMs?: number } = {}): Promise<SearchRepo> {
  const root = opts.root ?? readTreeRoot();
  const fetched = opts.refs ? true : await fetchMain(repo.path, opts.fetchTtlMs ?? FETCH_TTL_MS);
  const ref = await resolveRef(repo.path, opts.refs);
  // Repo chỉ có trên máy (không có origin/main) thì main đã là bản mới nhất.
  if (!fetched && ref.name.startsWith("origin/")) ref.stale = true;
  const slug = repo.id.replace(/[^\w.-]+/g, "_");
  const dir = path.join(root, `${slug}@${ref.sha.slice(0, 12)}`);
  const git = (args: string[]) => runGit(repo.path, args, { mode: "work", workRoot: root, timeoutMs: 120_000 });
  await mkdir(root, { recursive: true });
  if (!existsSync(path.join(dir, ".git"))) {
    try {
      await git(["worktree", "add", "--detach", dir, ref.sha]);
    } catch (error) {
      if (!existsSync(path.join(dir, ".git"))) throw error; // người khác vừa tạo xong thì dùng luôn
    }
  }
  const now = new Date();
  await utimes(dir, now, now);
  for (const name of await readdir(root).catch(() => [] as string[])) {
    if (name.startsWith(`${slug}@`) && name !== path.basename(dir)) {
      const usedAt = await stat(path.join(root, name)).then((s) => s.mtimeMs, () => Infinity);
      if (now.getTime() - usedAt < TREE_IDLE_MS) continue;
      await git(["worktree", "remove", "--force", path.join(root, name)]).catch(() => undefined);
    }
  }
  return { ...repo, path: dir, ref: refLabel(ref) };
}
