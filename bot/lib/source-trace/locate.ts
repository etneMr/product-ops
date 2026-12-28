// Định vị tất định: git grep từng mốc tìm trong cây đã ghim (repo ở một ref). Model chỉ chạy khi bước này không đủ.
import path from "node:path";
import type { Needle } from "./fingerprint";
import { runGit } from "./git";

export type NeedleHit = { needle: Needle; file: string; line: number; text: string; via?: string };
export type GrepResult = { hits: NeedleHit[]; ambiguous: string[]; truncated: boolean };

const EXCLUDE = [":(exclude)node_modules", ":(exclude)vendor", ":(exclude)*.lock", ":(exclude)package-lock.json", ":(exclude)*.min.js", ":(exclude)*.map", ":(exclude)dist", ":(exclude)*.pb.go", ":(exclude)*.pb.gw.go"];
const LOCALE = /(^|\/)(locales?|i18n|lang(?:uages?)?|translations?)\//i;
const DATA_FILE = /\.(?:json|arb|ya?ml|po|properties)$/i;
const TESTISH = /(^|\/)(__tests__|test|tests|mocks?|fixtures?|e2e)\/|\.(test|spec)\.[a-z]+$|_test\.go$/i;

export type GrepOptions = { perNeedle?: number; ambiguousOver?: number; timeoutMs?: number; /** Tìm trong cây của commit/ref này thay vì working tree (benchmark, không cần checkout). */ rev?: string };

/** Mỗi mốc tìm một lần `git grep -F`. Mốc có quá nhiều kết quả bị loại vì không đủ đặc hiệu. Khóa i18n tìm thấy trong file ngôn ngữ được lần tiếp sang code dùng khóa đó. */
export async function grepNeedles(repoPath: string, needles: readonly Needle[], opts: GrepOptions = {}): Promise<GrepResult> {
  const perNeedle = opts.perNeedle ?? 5;
  const ambiguousOver = opts.ambiguousOver ?? 25;
  const out: NeedleHit[] = [];
  const ambiguous: string[] = [];
  let truncated = false;

  for (const needle of needles) {
    const found = await grep(repoPath, needle.value, opts.timeoutMs, false, opts.rev);
    truncated ||= found.truncated;
    if (found.rows.length === 0) continue;
    if (found.rows.length > ambiguousOver) { ambiguous.push(needle.value); continue; }
    const ranked = [...found.rows].sort((a, b) => Number(TESTISH.test(a.file)) - Number(TESTISH.test(b.file)));
    for (const row of ranked.slice(0, perNeedle)) out.push({ needle, ...row });

    // chuỗi hiển thị nằm trong file ngôn ngữ: lấy khóa rồi tìm nơi code dùng khóa
    for (const row of ranked.filter((r) => DATA_FILE.test(r.file) && (LOCALE.test(r.file) || needle.kind === "message")).slice(0, 2)) {
      const key = /^\s*"?([\w.-]{3,80})"?\s*[:=]/.exec(row.text)?.[1];
      if (!key) continue;
      const users = await grep(repoPath, key, opts.timeoutMs, true, opts.rev);
      truncated ||= users.truncated;
      if (users.rows.length === 0 || users.rows.length > ambiguousOver) continue;
      for (const u of users.rows.filter((r) => !TESTISH.test(r.file)).slice(0, 3)) out.push({ needle, ...u, via: `khóa ${key} trong ${row.file}` });
    }
  }
  return { hits: out, ambiguous, truncated };
}

async function grep(repoPath: string, value: string, timeoutMs = 20_000, skipData = false, rev?: string): Promise<{ rows: { file: string; line: number; text: string }[]; truncated: boolean }> {
  const exclude = skipData ? [...EXCLUDE, ":(exclude)*.json", ":(exclude)*.arb", ":(exclude)*.yaml", ":(exclude)*.yml", ":(exclude)*.po", ":(exclude)*.md"] : EXCLUDE;
  let res;
  try {
    res = await runGit(repoPath, ["grep", "-n", "-I", "-F", "--no-color", "-e", value, ...(rev ? [rev] : []), "--", ".", ...exclude], { timeoutMs, maxBuffer: 1 << 20 });
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return { rows: [], truncated: false }; // không có kết quả
    throw error;
  }
  const rows = res.stdout.split("\n").flatMap((l) => {
    const m = /^(.+?):(\d+):(.*)$/.exec(rev && l.startsWith(`${rev}:`) ? l.slice(rev.length + 1) : l);
    return m && !path.isAbsolute(m[1]!) ? [{ file: m[1]!, line: Number(m[2]), text: m[3]!.slice(0, 300) }] : [];
  });
  return { rows, truncated: res.truncated };
}

export function formatHits(hits: readonly NeedleHit[]): string {
  return hits.map((h) => `- ${h.file}:${h.line} [${h.needle.kind}: ${h.needle.value}]${h.via ? ` (qua ${h.via})` : ""} ${h.text.trim().slice(0, 160)}`).join("\n");
}
