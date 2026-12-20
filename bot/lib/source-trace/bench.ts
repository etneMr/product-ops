// Benchmark truy vết không cần dữ liệu khách: lấy các commit `fix` trong lịch sử git, dựng "báo lỗi" từ message,
// chạy truy vết trên CHA của commit fix, rồi so với chính diff của commit fix. Chạy hoàn toàn tất định (không model).
// Thiên lệch cần nhớ: message của dev thường gần với code hơn lời báo của người dùng, nên số này là cận trên.
import { redactSecrets, stripRich } from "../investigate/redact";
import { extractNeedles, type Needle } from "./fingerprint";
import { runGit } from "./git";
import { pickaxe, traceRegion } from "./history";
import { grepNeedles } from "./locate";

const CODE = /\.(?:go|tsx?|jsx?|mjs|py|java|kt|vue|rb|php)$/;
const TESTISH = /(^|\/)(__tests__|tests?|mocks?|fixtures?|e2e)\/|\.(test|spec)\.[a-z]+$|_test\.go$/i;
const MAX_FILES = 8;

export type TraceCase = {
  sha7: string;
  subject: string;
  needles: number;
  /** có kết quả git grep ở cha của commit fix */
  hits: number;
  /** có hit nằm trong file mà commit fix đã sửa */
  hitFile: boolean;
  /** hit đầu tiên nằm trong file mà commit fix đã sửa */
  top1: boolean;
  /** commit đưa vào do truy vết (pickaxe trên needle) trùng commit đưa vào theo dòng bị fix xóa; n/a nếu thiếu một trong hai */
  introduced: "match" | "differ" | "n/a";
  ms: number;
};

export type TraceSummary = { cases: number; withNeedles: number; withHits: number; hitFile: number; top1: number; introducedMatch: number; introducedGraded: number };

export function summarize(cases: readonly TraceCase[]): TraceSummary {
  return {
    cases: cases.length,
    withNeedles: cases.filter((c) => c.needles > 0).length,
    withHits: cases.filter((c) => c.hits > 0).length,
    hitFile: cases.filter((c) => c.hitFile).length,
    top1: cases.filter((c) => c.top1).length,
    introducedMatch: cases.filter((c) => c.introduced === "match").length,
    introducedGraded: cases.filter((c) => c.introduced !== "n/a").length,
  };
}

export function formatSummary(repo: string, s: TraceSummary, mode: BenchMode = "message"): string {
  const pct = (n: number, d: number) => (d ? `${n}/${d} (${Math.round((n / d) * 100)}%)` : `${n}/0`);
  return [
    `| repo | mốc từ | ca | có mốc | có hit | hit@file | top1@file | introducedBy khớp |`,
    `| --- | --- | --- | --- | --- | --- | --- | --- |`,
    `| ${repo} | ${mode} | ${s.cases} | ${pct(s.withNeedles, s.cases)} | ${pct(s.withHits, s.withNeedles)} | ${pct(s.hitFile, s.withNeedles)} | ${pct(s.top1, s.withNeedles)} | ${pct(s.introducedMatch, s.introducedGraded)} |`,
  ].join("\n");
}

type Fix = { sha: string; subject: string; body: string };

async function fixCommits(repo: string, rev: string, limit: number): Promise<Fix[]> {
  const raw = (await runGit(repo, ["log", rev, "--no-merges", "-i", "--grep=^fix", "--format=%H%x1f%s%x1f%b%x1e", "-n", String(limit * 4)], { timeoutMs: 60_000 })).stdout;
  return raw.split("\x1e").flatMap((rec) => {
    const [sha, subject, body] = rec.trim().split("\x1f");
    return sha && /^[0-9a-f]{40}$/.test(sha) ? [{ sha, subject: subject ?? "", body: body ?? "" }] : [];
  });
}

/** Một ca: truy vết trên cha của commit fix, chấm theo diff của commit fix. */
export type BenchMode = "message" | "message+literal";

/** Chuỗi hiển thị/mã lỗi nằm trong dòng bị commit fix xóa: thứ một người báo lỗi có thể đã thấy trên màn hình. Cận trên, vì lấy từ chính diff. */
export function removedLiterals(diff: string, max = 3): string[] {
  const out: string[] = [];
  for (const line of diff.split("\n")) {
    if (!line.startsWith("-") || line.startsWith("---")) continue;
    for (const m of line.matchAll(/["'`]([^"'`\n]{10,100})["'`]/g)) {
      const lit = m[1]!.trim();
      if ((/\s/.test(lit) || /^[A-Z][A-Z0-9_]{5,}$/.test(lit)) && !out.includes(lit)) out.push(lit);
      if (out.length >= max) return out;
    }
  }
  return out;
}

export async function benchOne(repo: string, fix: Fix, mode: BenchMode = "message"): Promise<TraceCase | undefined> {
  const started = Date.now();
  const files = (await runGit(repo, ["show", "--name-only", "--format=", fix.sha])).stdout.split("\n").filter((f) => CODE.test(f) && !TESTISH.test(f));
  if (files.length === 0 || files.length > MAX_FILES) return undefined;
  const parent = `${fix.sha}^`;
  const literals = mode === "message+literal" ? removedLiterals((await runGit(repo, ["show", "-U0", "--format=", fix.sha, "--", ...files], { timeoutMs: 30_000 })).stdout) : [];
  const report = redactSecrets(stripRich(`${fix.subject.replace(/^fix(\([^)]*\))?!?:\s*/i, "")}\n${fix.body}${literals.map((l) => `\nhiện "${l}"`).join("")}`)).slice(0, 2_000);
  const needles: Needle[] = extractNeedles([report]);
  const base: TraceCase = { sha7: fix.sha.slice(0, 7), subject: fix.subject.slice(0, 100), needles: needles.length, hits: 0, hitFile: false, top1: false, introduced: "n/a", ms: 0 };
  if (needles.length === 0) return { ...base, ms: Date.now() - started };
  const found = await grepNeedles(repo, needles, { rev: parent }).catch(() => undefined);
  const hits = found?.hits ?? [];
  base.hits = hits.length;
  base.hitFile = hits.some((h) => files.includes(h.file));
  base.top1 = hits.length > 0 && files.includes(hits[0]!.file);

  // introducedBy: so với commit đưa vào dòng đầu tiên mà commit fix xóa
  const hit = hits.find((h) => files.includes(h.file));
  if (hit) {
    const removed = await firstRemovedLine(repo, fix.sha, hit.file);
    const ours = await traceRegion(repo, { file: hit.file, line: hit.line, needle: hit.needle.value, rev: parent }).catch(() => undefined);
    const truth = removed ? (await pickaxe(repo, removed, hit.file, parent).catch(() => undefined))?.first : undefined;
    if (ours?.introducedBy && truth) base.introduced = ours.introducedBy.sha === truth.sha ? "match" : "differ";
  }
  return { ...base, ms: Date.now() - started };
}

async function firstRemovedLine(repo: string, sha: string, file: string): Promise<string | undefined> {
  const diff = (await runGit(repo, ["show", "-U0", "--format=", sha, "--", file], { timeoutMs: 30_000 })).stdout;
  for (const line of diff.split("\n")) {
    if (!line.startsWith("-") || line.startsWith("---")) continue;
    const text = line.slice(1).trim();
    if (text.length >= 12 && text.length <= 200 && !/^(\/\/|\/\*|\*|#)/.test(text)) return text;
  }
  return undefined;
}

export async function benchRepo(repo: string, opts: { limit?: number; rev?: string; mode?: BenchMode; log?: (l: string) => void } = {}): Promise<TraceCase[]> {
  const limit = opts.limit ?? 20;
  const out: TraceCase[] = [];
  for (const fix of await fixCommits(repo, opts.rev ?? "main", limit)) {
    if (out.length >= limit) break;
    const c = await benchOne(repo, fix, opts.mode).catch((error) => { opts.log?.(`bỏ ${fix.sha.slice(0, 7)}: ${error instanceof Error ? error.message.split("\n")[0] : "lỗi"}`); return undefined; });
    if (c) out.push(c);
  }
  return out;
}
