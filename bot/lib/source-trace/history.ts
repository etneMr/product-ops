// Lịch sử git của một vùng code, do host chạy (không phải model). Chỉ lệnh đọc qua runGit.
// Không bao giờ kết luận nhân quả: "commit đưa vào" chỉ khi pickaxe/blame chỉ ra một commit; còn lại là "nghi vấn".
import { redactSecrets } from "../investigate/redact";
import { runGit } from "./git";

export type Commit = { sha: string; sha7: string; date: string; subject: string; author: string; pr?: string };
export type DeployState = "yes" | "no" | "unknown";
export type History = {
  introducedBy?: Commit;
  lastChangedBy?: Commit;
  windowCommits: Commit[];
  inDeployRef: DeployState;
  /** Tag đã so. Suy ra từ tag phát hành trên máy, không phải bằng chứng prod đang chạy bản đó. */
  release?: Release;
  /** Tag phát hành đầu tiên chứa commit đưa vào (hoặc sửa gần nhất). null: repo có tag phát hành nhưng chưa tag nào chứa commit. */
  since?: Release | null;
  /** Phần thân của commit đó: lý do đổi, nếu người viết có ghi. */
  why?: string;
  /** commit-đưa-vào: pickaxe tìm ra điểm xuất hiện; nghi-vấn: chỉ có commit đổi gần nhất/trong cửa sổ. */
  confidence: "commit-đưa-vào" | "nghi-vấn" | "không-rõ";
  notes: string[];
};

export type Release = { name: string; date: string };

const FIELD = "\x1f";
const FORMAT = `--format=%H${FIELD}%an${FIELD}%cI${FIELD}%s`;
const MAX_WINDOW = 8;

export function parseCommits(raw: string): Commit[] {
  return raw.split("\n").flatMap((line) => {
    const [sha, author, date, ...rest] = line.split(FIELD);
    if (!sha || !/^[0-9a-f]{40}$/.test(sha) || !date) return [];
    const subject = redactSecrets(rest.join(FIELD)).slice(0, 160);
    return [{ sha, sha7: sha.slice(0, 7), date, subject, author: (author ?? "").slice(0, 60), ...pr(subject) }];
  });
}

/** Số PR/MR trong subject: `(#123)` kiểu GitHub squash, `!123` kiểu GitLab. */
function pr(subject: string): { pr?: string } {
  const m = /\(#(\d+)\)|(?:^|[\s(])!(\d+)\b/.exec(subject);
  return m ? { pr: m[1] ?? m[2]! } : {};
}

/** Commit sửa dòng `line` gần nhất. -w -M -C bỏ qua đổi khoảng trắng, dời và sao chép dòng. */
export async function blameLine(repo: string, file: string, line: number, rev = "HEAD"): Promise<Commit | undefined> {
  const { stdout } = await runGit(repo, ["blame", "-w", "-M", "-C", "-L", `${line},${line}`, "--porcelain", rev, "--", file]);
  const sha = /^([0-9a-f]{40}) /.exec(stdout)?.[1];
  return sha ? commitInfo(repo, sha) : undefined;
}

export async function commitInfo(repo: string, sha: string): Promise<Commit | undefined> {
  const { stdout } = await runGit(repo, ["show", "-s", FORMAT, sha]);
  return parseCommits(stdout.trim())[0];
}

/** Commit cũ nhất đưa chuỗi vào (git log -S). Trả cả commit đổi gần nhất chạm chuỗi. */
export async function pickaxe(repo: string, needle: string, file?: string, rev = "HEAD"): Promise<{ first?: Commit; last?: Commit; count: number }> {
  const args = ["log", `-S${needle}`, FORMAT, rev, ...(file ? ["--", file] : [])];
  const commits = parseCommits((await runGit(repo, args, { timeoutMs: 60_000 })).stdout);
  return { first: commits.at(-1), last: commits[0], count: commits.length };
}

/** Commit đổi file trong [until - days, until]. Cửa sổ trước lúc lỗi, không chứng minh nhân quả. */
export async function windowCommits(repo: string, file: string, until: Date, days = 14, rev = "HEAD"): Promise<Commit[]> {
  const since = new Date(until.getTime() - days * 86_400_000);
  const out = await runGit(repo, ["log", `--since=${since.toISOString()}`, `--until=${until.toISOString()}`, "--no-merges", FORMAT, rev, "--", file], { timeoutMs: 30_000 });
  return parseCommits(out.stdout).slice(0, MAX_WINDOW);
}

/** Commit đã nằm trong deployRef chưa. Không có deployRef = unknown (không suy từ "mới nhất trên main"). */
export async function inDeploy(repo: string, sha: string, deployRef?: string): Promise<DeployState> {
  if (!deployRef) return "unknown";
  try {
    await runGit(repo, ["merge-base", "--is-ancestor", sha, deployRef]);
    return "yes";
  } catch (error) {
    return (error as { code?: unknown }).code === 1 ? "no" : "unknown";
  }
}

const RELEASE_TAG = /^release-v\d+\.\d+\.\d+$/;

/** Tag phát hành mới nhất trên máy, tạo trước lúc báo lỗi nếu biết giờ báo. Không fetch nên có thể cũ hơn remote. */
export async function latestRelease(repo: string, before?: Date): Promise<Release | undefined> {
  const { stdout } = await runGit(repo, ["tag", "--list", "release-v*", "--sort=-creatordate", `--format=%(refname:short)${FIELD}%(creatordate:iso-strict)`]);
  const tags = stdout.split("\n").flatMap((line) => {
    const [name, date] = line.split(FIELD);
    return name && date && RELEASE_TAG.test(name) ? [{ name, date }] : [];
  });
  return before ? tags.find((t) => Date.parse(t.date) <= before.getTime()) : tags[0];
}

/** Tag phát hành đầu tiên chứa commit, suy từ tag trên máy. null: chưa tag nào chứa nó. undefined: repo không dùng tag phát hành, nên không biết. */
export async function firstRelease(repo: string, sha: string): Promise<Release | null | undefined> {
  const { stdout } = await runGit(repo, ["tag", "--list", "release-v*", "--contains", sha, "--sort=creatordate", `--format=%(refname:short)${FIELD}%(creatordate:iso-strict)`]);
  for (const line of stdout.split("\n")) {
    const [name, date] = line.split(FIELD);
    if (name && date && RELEASE_TAG.test(name)) return { name, date };
  }
  return (await latestRelease(repo)) ? null : undefined;
}

const TRAILER = /^(?:[A-Z][\w-]*-by|See merge request|Closes (?:#|!|Meegle|https?:)|Change-Id|Merge branch).*$/gim;

/** Thân commit gộp thành một dòng, bỏ trailer và dòng giống credential. */
export async function commitBody(repo: string, sha: string, max = 400): Promise<string | undefined> {
  const { stdout } = await runGit(repo, ["show", "-s", "--format=%b", sha]);
  const text = redactSecrets(stdout.replace(TRAILER, "")).replace(/\s+/g, " ").trim();
  return text === "" ? undefined : text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export type TicketCommit = { ticket: string; commit: Commit; files: string[]; since?: Release | null; why?: string };

export const TEST_FILE = /(^|\/)(__tests__|tests?|e2e|fixtures?)\/|\.(test|spec)\.[a-z]+$|_test\.(go|dart)$/i;
const MAX_TICKET_COMMITS = 3;
const MAX_TICKET_FILES = 10;

/** Commit nhắc mã ticket trong message. Có commit thường thì bỏ merge, vì merge chỉ lặp lại chúng. */
export async function ticketCommits(repo: string, ticket: string, rev = "HEAD"): Promise<TicketCommit[]> {
  if (!/^\d{6,12}$/.test(ticket)) return [];
  const find = async (kind: string) => parseCommits((await runGit(repo, ["log", "-E", `--grep=(^|[^0-9])${ticket}([^0-9]|$)`, kind, `--max-count=${MAX_TICKET_COMMITS}`, FORMAT, rev])).stdout);
  const plain = await find("--no-merges");
  const commits = plain.length ? plain : await find("--merges");
  return Promise.all(commits.map(async (commit) => {
    const files = (await runGit(repo, ["show", "-m", "--first-parent", "--name-only", "--format=", commit.sha])).stdout.split("\n").filter((f) => f && !TEST_FILE.test(f));
    const [since, why] = await Promise.all([firstRelease(repo, commit.sha).catch(() => undefined), commitBody(repo, commit.sha).catch(() => undefined)]);
    if (why && commit.subject.startsWith("Merge ")) return { ticket, commit: { ...commit, subject: why.slice(0, 160) }, files: files.slice(0, MAX_TICKET_FILES), ...(since === undefined ? {} : { since }) };
    return { ticket, commit, files: files.slice(0, MAX_TICKET_FILES), ...(since === undefined ? {} : { since }), ...(why ? { why } : {}) };
  }));
}

export type TraceInput = { file: string; line?: number; needle?: string; reportedAt?: Date; deployRef?: string; /** Commit/ref để đọc lịch sử; mặc định HEAD của cây đang đọc. */ rev?: string };

export async function traceRegion(repo: string, input: TraceInput): Promise<History> {
  const notes: string[] = [];
  const result: History = { windowCommits: [], inDeployRef: "unknown", confidence: "không-rõ", notes };
  const step = async <T>(what: string, fn: () => Promise<T>): Promise<T | undefined> => {
    try { return await fn(); } catch (error) { notes.push(`${what}: ${error instanceof Error && !error.message.startsWith("Command failed") ? error.message.split("\n")[0]!.slice(0, 120) : "git lỗi"}`); return undefined; }
  };

  if (input.line) result.lastChangedBy = await step("blame", () => blameLine(repo, input.file, input.line!, input.rev));
  if (input.needle) {
    const px = await step("pickaxe", () => pickaxe(repo, input.needle!, input.file, input.rev));
    if (px?.first) {
      result.introducedBy = px.first;
      result.lastChangedBy ??= px.last;
      result.confidence = "commit-đưa-vào";
      if (px.count > 1) notes.push(`chuỗi bị đổi ${px.count} lần; commit đưa vào là lần cũ nhất thấy được trong lịch sử`);
    }
  }
  if (!result.introducedBy && result.lastChangedBy) {
    result.confidence = "nghi-vấn";
    notes.push("chỉ biết commit sửa dòng gần nhất (có thể chỉ là format/rename), chưa chứng minh là commit đưa điều kiện vào");
  }
  if (input.reportedAt) result.windowCommits = (await step("cửa sổ thời gian", () => windowCommits(repo, input.file, input.reportedAt!, 14, input.rev))) ?? [];
  const probe = result.introducedBy ?? result.lastChangedBy;
  if (!input.deployRef) result.release = await step("tag phát hành", () => latestRelease(repo, input.reportedAt));
  if (probe) {
    result.since = await step("bản phát hành đầu tiên", () => firstRelease(repo, probe.sha));
    result.why = await step("thân commit", () => commitBody(repo, probe.sha));
  }
  if (probe) result.inDeployRef = await inDeploy(repo, probe.sha, input.deployRef ?? result.release?.name);
  return result;
}

const c = (x: Commit) => `${x.sha7} ${x.date.slice(0, 10)} ${x.subject}${x.pr ? ` (PR ${x.pr})` : ""} — ${x.author}`;
const sinceLine = (r: Release | null | undefined) => (r === null ? "Có từ bản: chưa bản phát hành nào trên máy chứa commit này" : r ? `Có từ bản: ${r.name} (${r.date.slice(0, 10)}; suy từ tag trên máy)` : undefined);
const whyLine = (why: string | undefined) => (why ? `Lý do ghi trong commit: ${why}` : undefined);

export function formatTicketCommit(t: TicketCommit): string {
  return [`Ticket ${t.ticket} — ${c(t.commit)}`, sinceLine(t.since), t.files.length ? `File đổi: ${t.files.join(", ")}` : undefined, whyLine(t.why)].filter(Boolean).join("\n");
}

export function formatHistory(h: History): string {
  return [
    `Độ tin cậy: ${h.confidence}; đã vào bản deploy: ${h.inDeployRef}${h.release ? ` (so với ${h.release.name}, ${h.release.date.slice(0, 10)}; suy từ tag trên máy, chưa chứng minh prod chạy bản này)` : ""}`,
    h.introducedBy ? `Đưa vào: ${c(h.introducedBy)}` : undefined,
    h.lastChangedBy ? `Sửa gần nhất: ${c(h.lastChangedBy)}` : undefined,
    sinceLine(h.since),
    whyLine(h.why),
    h.windowCommits.length ? `Đổi trong 14 ngày trước lúc báo:\n${h.windowCommits.map((x) => `  - ${c(x)}`).join("\n")}` : undefined,
    ...h.notes.map((n) => `Lưu ý: ${n}`),
  ].filter(Boolean).join("\n");
}

/**
 * Hash trong câu trả lời của model phải là commit có thật; hash không có bị thay bằng dấu hiệu.
 * Chuỗi toàn chữ số là mã hội thoại, ticket, cid: giữ nguyên, vì đó là mốc để tra log.
 */
export async function verifyCommits(text: string, repo: string): Promise<{ text: string; missing: string[] }> {
  const missing: string[] = [];
  const seen = new Map<string, boolean>();
  for (const m of text.matchAll(/(?<![\w/.-])([0-9a-f]{7,40})(?![\w-])/g)) {
    const h = m[1]!;
    if (seen.has(h) || /^\d+$/.test(h)) continue;
    seen.set(h, await runGit(repo, ["cat-file", "-e", `${h}^{commit}`]).then(() => true, () => false));
  }
  const out = text.replace(/(?<![\w/.-])([0-9a-f]{7,40})(?![\w-])/g, (whole, h: string) => {
    if (seen.get(h) !== false) return whole;
    missing.push(h);
    return `[không thấy commit: ${h}]`;
  });
  return { text: out, missing };
}
