import { spawn } from "node:child_process";
import { mkdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { communityGraph, type GraphRead } from "./gitnexus-index";

const ANALYZE_TIMEOUT_MS = 45 * 60 * 1000;
const QUERY_TIMEOUT_MS = 60_000;
const OUTPUT_CAP = 200_000;

const COMMUNITY_QUERY =
  "MATCH (c:Community) WHERE c.heuristicLabel IS NOT NULL RETURN c.heuristicLabel AS label, c.symbolCount AS symbols ORDER BY c.symbolCount DESC LIMIT 40";

export function gitnexusStorageRoot(): string {
  return path.join(homedir(), ".product-ops", "gitnexus");
}

export async function analyzeRepo(repoPath: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const located = await locateRepo(repoPath);
  if (!located.ok) return located;
  const storage = gitnexusStorageRoot();
  if (overlaps(located.path, storage)) {
    return { ok: false, error: "Chỗ lưu graph không được nằm trong thư mục repo." };
  }
  await mkdir(storage, { recursive: true });
  const ran = await runGitnexus(["analyze", located.path, "--index-only"], storage, ANALYZE_TIMEOUT_MS);
  if (!ran.ok) return ran;
  return { ok: true };
}

export async function readAnalyzedLabels(repoPath: string): Promise<GraphRead> {
  const located = await locateRepo(repoPath);
  if (!located.ok) return { labels: [], note: "", saved: false };
  const ran = await runGitnexus(
    ["cypher", "-r", located.path, "-l", "40", COMMUNITY_QUERY],
    gitnexusStorageRoot(),
    QUERY_TIMEOUT_MS,
  );
  if (!ran.ok) return { labels: [], note: "", saved: false };
  return communityGraph(ran.stdout);
}

async function locateRepo(repoPath: string): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  try {
    const info = await stat(repoPath);
    if (!info.isDirectory()) return { ok: false, error: "Không thấy thư mục repo." };
    const root = await realpath(repoPath);
    if (root === path.parse(root).root) return { ok: false, error: "Không analyze gốc ổ đĩa." };
    return { ok: true, path: root };
  } catch {
    return { ok: false, error: "Không thấy thư mục repo." };
  }
}

function overlaps(repo: string, storage: string): boolean {
  return isInside(storage, repo) || isInside(repo, storage);
}

function isInside(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function runGitnexus(
  args: string[],
  storageRoot: string,
  timeoutMs: number,
): Promise<{ ok: true; stdout: string } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    const child = spawn("npx", ["-y", "gitnexus@latest", ...args], {
      cwd: storageRoot,
      env: {
        ...process.env,
        GITNEXUS_STORAGE_ROOT: storageRoot,
        GITNEXUS_CONTENT_RETENTION: "symbol",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: { ok: true; stdout: string } | { ok: false; error: string }) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve(result);
    };
    const take = (current: string, chunk: Buffer) => {
      const next = current + chunk.toString("utf8");
      return next.length > OUTPUT_CAP ? next.slice(next.length - OUTPUT_CAP) : next;
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout = take(stdout, chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = take(stderr, chunk);
    });
    timer = setTimeout(() => {
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 2000);
      finish({ ok: false, error: "Analyze quá thời gian." });
    }, timeoutMs);
    child.on("error", (error) => {
      finish({ ok: false, error: error.message });
    });
    child.on("close", (code) => {
      if (code === 0) {
        finish({ ok: true, stdout });
        return;
      }
      const line = (stderr.trim() || stdout.trim()).split("\n").pop()?.trim() ?? "";
      finish({ ok: false, error: line === "" ? `gitnexus thoát ${code ?? "null"}.` : line.slice(0, 300) });
    });
  });
}
