// Ghim repo ở một ref cố định (mặc định main) bằng worktree detached riêng của bot, để đọc code
// đúng commit đó thay vì working tree của owner. Không fetch: ref có thể cũ hơn remote, nên luôn ghi sha và ngày.
import { existsSync } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { SearchRepo } from "../investigate/branches/source-search";
import { runGit } from "./git";

export const DEFAULT_REFS = ["main", "origin/main"] as const;

export type ResolvedRef = { name: string; sha: string; date: string };

export function readTreeRoot(): string {
  return path.join(homedir(), ".product-ops", "read-trees");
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
  return `${ref.name}@${ref.sha.slice(0, 7)} (${ref.date.slice(0, 10)})`;
}

/**
 * Worktree detached của `repo` tại ref, đặt dưới `root`. Dùng lại nếu đã có đúng sha;
 * bỏ các bản cũ của cùng repo. Checkout chính của owner không bị đụng.
 */
export async function pinRepo(repo: SearchRepo, opts: { root?: string; refs?: readonly string[] } = {}): Promise<SearchRepo> {
  const root = opts.root ?? readTreeRoot();
  const ref = await resolveRef(repo.path, opts.refs);
  const slug = repo.id.replace(/[^\w.-]+/g, "_");
  const dir = path.join(root, `${slug}-${ref.sha.slice(0, 12)}`);
  const git = (args: string[]) => runGit(repo.path, args, { mode: "work", workRoot: root, timeoutMs: 120_000 });
  await mkdir(root, { recursive: true });
  if (!existsSync(path.join(dir, ".git"))) {
    try {
      await git(["worktree", "add", "--detach", dir, ref.sha]);
    } catch (error) {
      if (!existsSync(path.join(dir, ".git"))) throw error; // người khác vừa tạo xong thì dùng luôn
    }
  }
  for (const name of await readdir(root).catch(() => [] as string[])) {
    if (name.startsWith(`${slug}-`) && name !== path.basename(dir)) {
      await git(["worktree", "remove", "--force", path.join(root, name)]).catch(() => undefined);
    }
  }
  return { ...repo, path: dir, ref: refLabel(ref) };
}
