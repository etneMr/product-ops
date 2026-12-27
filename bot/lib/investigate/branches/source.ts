import { existsSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { extractNeedles } from "../../source-trace/fingerprint";
import { runGit } from "../../source-trace/git";
import { formatHistory, formatTicketCommit, ticketCommits, traceRegion, TEST_FILE, verifyCommits } from "../../source-trace/history";
import { formatHits, grepNeedles, type NeedleHit } from "../../source-trace/locate";
import { formatHops, traceRoute } from "../../source-trace/route";
import type { EvidenceItem, IncomingMessage } from "../../contracts";
import type { Branch, Finding } from "../branch";
import { linkShapes } from "../link-shape";
import { searchBrief, sanitizeSearchAnswer, type SearchRepo, type SymptomSearch } from "./source-search";

const MAX_ANCHORS = 3;
const MAX_HITS = 3;
const MAX_MODEL_SEARCHES = 3;
const SEARCH_BUDGET_MS = 90_000;
/** Dưới giới hạn 120 giây của nhánh: quá giới hạn đó thì mất cả bằng chứng đã tìm được. */
const SEARCH_DEADLINE_MS = 110_000;
/** Còn ít hơn chừng này thì không mở thêm repo: không kịp đọc mà vẫn tốn hạn mức. */
const MIN_SEARCH_MS = 15_000;
const WINDOW = 10;
const EXT = "(?:tsx?|jsx?|mjs|cjs|vue|py|go|dart|java|kt|rb|php)";
/** Chữ chỉ thấy trong tài liệu hay file ngôn ngữ thì chưa ra chỗ xử lý. */
const NOT_CODE = /\.(?:json|arb|ya?ml|po|properties|md)$/i;
const MAX_TICKETS = 2;
const MAX_REGIONS = 2;
/** Lịch sử git là phần thêm: chậm thì bỏ, không để mất câu trả lời đã có. */
const HISTORY_GRACE_MS = 3_000;
const HISTORY_MAX_MS = 10_000;
const HISTORY_CAP = 1_000;

export type Anchor = { file: string; line?: number };
export type SourceHit = { file: string; line?: number; text: string };
/** Read-only lookup of an anchor inside one repository. */
export type SourceLocator = (repoPath: string, anchor: Anchor) => Promise<SourceHit[]>;
export type SourceDeps = {
  /** Repository path of a resolved project id, or undefined when unknown. */
  repoPath: (project: string) => Promise<string | undefined>;
  locate: SourceLocator;
  /** Symptom search for threads without a stack frame or path. Absent = anchors only. */
  search?: SymptomSearch;
  /** Tổng thời gian cho mọi lượt đọc code, mặc định 110 giây. */
  searchDeadlineMs?: number;
  /** Other repositories searched with the project's own one (for example the backend). */
  extraRepos?: () => Promise<SearchRepo[]>;
  /** Repositories chosen for this symptom (repo map). A non-empty answer replaces the project's own and extra ones. */
  pickRepos?: (input: { messages: readonly IncomingMessage[]; evidence: readonly EvidenceItem[] }) => Promise<SearchRepo[]>;
  projectName?: (project: string) => Promise<string | undefined>;
  /** Ghim repo ở một ref cố định (vd main) và trả repo đọc được ở đó. Nếu đã cấu hình mà ghim lỗi thì branch phải báo thiếu, không đọc nhầm working tree. */
  pin?: (repo: SearchRepo) => Promise<SearchRepo>;
  /** Repo theo id trong repo map (vd proto-repo, cs-agent-rpc), để lần URL → service → RPC kế. */
  repoByName?: (id: string) => Promise<SearchRepo | undefined>;
};

/** File:line pairs named by stack frames or paths in the thread. Pure. */
export function extractAnchors(texts: readonly string[]): Anchor[] {
  const found: Anchor[] = [];
  const add = (file: string, line?: string) => {
    const clean = file.replace(/^(?:file:\/\/)?/, "").replace(/^[A-Za-z]:/, "").replace(/\\/g, "/");
    if (!/^[\w./@-]+$/.test(clean) || clean.includes("node_modules/") || clean.includes("..")) return;
    if (found.some((a) => a.file === clean)) return;
    found.push({ file: clean, ...(line ? { line: Number(line) } : {}) });
  };
  for (const text of texts) {
    for (const m of text.matchAll(/File "([^"]+)", line (\d+)/g)) add(m[1], m[2]);
    for (const m of text.matchAll(new RegExp(`([\\w./@\\\\:-]+\\.${EXT}):(\\d+)(?::\\d+)?`, "g"))) add(m[1], m[2]);
    for (const m of text.matchAll(new RegExp(`(?<![\\w./:-])((?:[\\w@-]+/)+[\\w.-]+\\.${EXT})(?![\\w:])`, "g"))) add(m[1]);
    if (found.length >= MAX_ANCHORS) break;
  }
  return found.slice(0, MAX_ANCHORS);
}

/** Mã ticket trong link Meegle của thread và của evidence meegle. Thuần. */
export function ticketIds(texts: readonly string[]): string[] {
  return [...new Set(texts.flatMap((t) => [...t.matchAll(/project\.(?:larksuite|feishu)\.\w+\/[\w-]+\/\w+\/detail\/(\d{6,12})\b/g)].map((m) => m[1]!)))].slice(0, MAX_TICKETS);
}

/** Vùng code (file:dòng) mà model nêu và có thật trong repo, mỗi file một vùng, bỏ test. */
export function citedRegions(text: string, repoPath: string): { file: string; line: number }[] {
  const out = new Map<string, { file: string; line: number }>();
  // Chỗ host đã đánh dấu là không có thật thì không lần theo.
  const real = text.replace(/\[không thấy[^\]]*\]/g, " ");
  for (const m of real.matchAll(new RegExp(`(?<![\\w./@:-])((?:[\\w@.-]+/)+[\\w@.-]+\\.${EXT}):(\\d+)`, "g"))) {
    const file = m[1]!;
    if (out.has(file) || file.split("/").includes("..") || TEST_FILE.test(file) || !existsSync(path.join(repoPath, file))) continue;
    out.set(file, { file, line: Number(m[2]) });
    if (out.size >= MAX_REGIONS) break;
  }
  return [...out.values()];
}

export function sourceBranch(deps: SourceDeps): Branch {
  return {
    id: "source",
    async run({ messages, project, evidence }): Promise<Finding[]> {
      const deadline = Date.now() + (deps.searchDeadlineMs ?? SEARCH_DEADLINE_MS);
      const minSearch = Math.min(MIN_SEARCH_MS, (deps.searchDeadlineMs ?? SEARCH_DEADLINE_MS) / 2);
      // Without a project only the repo map can say where to look.
      if (!project && !(deps.pickRepos && deps.search)) return [];
      const repo = project ? await deps.repoPath(project) : undefined;
      if (project && !repo) throw new Error(`no repository path for project ${project}`);
      const pinned = async (r: SearchRepo): Promise<SearchRepo> => (deps.pin ? deps.pin(r) : r);
      const own0 = repo ? await pinned({ id: project!, path: repo }) : undefined;
      const anchors = repo ? extractAnchors(messages.filter((m) => !m.deleted).map((m) => m.content)) : [];
      const out: Finding[] = [];
      for (const anchor of anchors) {
        for (const hit of (await deps.locate(own0!.path, anchor)).slice(0, MAX_HITS)) {
          const history = hit.line
            ? `\n\nLịch sử ${hit.file}:${hit.line}\n${formatHistory(await traceRegion(own0!.path, { file: hit.file, line: hit.line }))}`
            : "";
          out.push({
            source: `repo:${project}`,
            excerpt: `${hit.text}${history}`.slice(0, 3_800),
            reference: hit.line ? `${hit.file}:${hit.line}` : hit.file,
            provenance: `git ls-files match for ${anchor.file}${anchor.line ? `:${anchor.line}` : ""} named in the thread; ${own0!.ref ? `ref ${own0!.ref}, chưa biết đã deploy chưa` : "working tree, not the deployed build"}`,
            freshness: "live",
            status: "success",
          });
        }
      }
      if (deps.search && out.length === 0) {
        const own: SearchRepo | undefined = project && repo ? { id: (await deps.projectName?.(project)) ?? project, path: own0!.path, ...(own0!.ref ? { ref: own0!.ref } : {}) } : undefined;
        const picked = (await deps.pickRepos?.({ messages, evidence: evidence ?? [] })) ?? [];
        const fallback = own ? [own, ...((await deps.extraRepos?.()) ?? []).filter((r) => r.path !== repo)] : [];
        const repos = picked.length ? picked : fallback;
        const failures: string[] = [];
        const searchStartedAt = Date.now();
        let modelSearches = 0;
        const live = messages.filter((m) => !m.deleted);
        const needles = extractNeedles([...live.map((m) => m.content), ...(evidence ?? []).filter((e) => e.type !== "source" && (e.status === "success" || e.status === "conflict")).map((e) => e.excerpt)]);
        // Chữ hiển thị chỉ nói màn hình nào, không nói vì sao. Mã lỗi, route, khóa, symbol, hoặc câu lỗi chính người báo trích
        // thì đủ chỉ ra chỗ xử lý; chữ chỉ có trên ảnh, hoặc link người báo đưa có điều bất thường, thì vẫn phải đọc code.
        const quotedByReporter = new Set(extractNeedles(live.map((m) => m.content)).map((n) => n.value));
        const oddLink = linkShapes(messages).some((l) => l.odd);
        const settles = (hits: readonly NeedleHit[]) => !oddLink && hits.some((h) => h.needle.kind !== "message" || (quotedByReporter.has(h.needle.value) && !NOT_CODE.test(h.file)));
        const reportedAt = live.map((m) => new Date(m.createdAt)).filter((d) => !Number.isNaN(d.getTime())).sort((a, b) => a.getTime() - b.getTime())[0];
        if (deps.repoByName) {
          const chain = await routeChain(deps.repoByName, pinned, needles.filter((n) => n.kind === "route").slice(0, 2).map((n) => n.value), reportedAt).catch(() => undefined);
          if (chain) out.push(chain);
        }
        const tickets = ticketIds([...live.map((m) => m.content), ...(evidence ?? []).filter((e) => e.type === "meegle").map((e) => e.source)]);
        const extraTime = () => Math.min(HISTORY_MAX_MS, Math.max(HISTORY_GRACE_MS, deadline - Date.now()));
        for (const candidate of repos) {
          if (Date.now() - searchStartedAt >= SEARCH_BUDGET_MS || deadline - Date.now() < minSearch) {
            failures.push(`hết ngân sách thời gian trước ${candidate.id}`);
            break;
          }
          try {
            const r = candidate.ref ? candidate : await pinned(candidate);
            // Commit nhắc mã ticket chỉ thẳng tới chỗ đã sửa. Không thay việc đọc code: lỗi có thể còn, hoặc ticket chỉ được nhắc kèm.
            const mentioned = tickets.length ? await within(Promise.all(tickets.map((t) => ticketCommits(r.path, t))), extraTime()).then((x) => x.flat()).catch(() => []) : [];
            const ticketText = mentioned.map(formatTicketCommit).join("\n\n");
            if (ticketText) {
              out.push({
                source: `repo:${r.id}`,
                excerpt: ticketText.slice(0, 3_800),
                reference: r.ref ? `${r.id}@${r.ref}` : r.path,
                provenance: `git log do host chạy ${r.ref ? `ở ref ${r.ref}` : "trong working tree"}: commit nhắc mã ticket có trong thread; ticket có thể chỉ được nhắc kèm; chưa biết prod đang chạy bản nào`,
                freshness: "live",
                status: "success",
              });
            }
            // Bước tất định trước: git grep mốc tìm trong cây đã ghim, rồi lịch sử git của vùng tìm được. Mốc đủ mạnh (`settles`) thì không gọi model.
            const found = needles.length ? await grepNeedles(r.path, needles).catch(() => undefined) : undefined;
            if (found && found.hits.length > 0) {
              const top = found.hits.filter((h) => !NOT_CODE.test(h.file)).slice(0, 2);
              const history = await Promise.all(top.map(async (h) => `Lịch sử ${h.file}:${h.line}\n${formatHistory(await traceRegion(r.path, { file: h.file, line: h.line, needle: h.needle.value, reportedAt }))}`));
              out.push({
                source: `repo:${r.id}`,
                excerpt: [formatHits(found.hits), ...history, found.ambiguous.length ? `Mốc quá chung nên bỏ: ${found.ambiguous.join(", ")}` : ""].filter(Boolean).join("\n\n").slice(0, 3_800),
                reference: r.ref ? `${r.id}@${r.ref}` : r.path,
                provenance: `git grep tất định ${r.ref ? `ở ref ${r.ref}` : "trong working tree"} theo mốc (${needles.map((n) => n.kind).join(", ")}) rút từ thread; lịch sử do host chạy git; chưa biết đã deploy chưa${found.truncated ? "; kết quả bị cắt" : ""}`,
                freshness: "live",
                status: "success",
              });
              if (settles(found.hits)) continue;
            }
            if (modelSearches >= MAX_MODEL_SEARCHES) {
              failures.push(`${r.id}: bỏ model fallback vì đã dùng ${MAX_MODEL_SEARCHES} lượt`);
              continue;
            }
            const remaining = deadline - Date.now();
            if (remaining < minSearch) {
              failures.push(`${r.id}: không đủ thời gian đọc code`);
              continue;
            }
            modelSearches += 1;
            const raw = sanitizeSearchAnswer(await within(deps.search(r, searchBrief(messages, evidence ?? [], r, ticketText), remaining), remaining), r);
            const commits = await verifyCommits(raw.text, r.path).catch(() => ({ text: raw.text, missing: [] as string[] }));
            const answer = { text: commits.text, missing: raw.missing };
            if (!answer.text.trim()) continue;
            const history = await within(Promise.all(citedRegions(answer.text, r.path).map(async (at) => `Lịch sử ${at.file}:${at.line}\n${formatHistory(await traceRegion(r.path, { ...at, reportedAt }))}`.slice(0, HISTORY_CAP))), extraTime()).catch(() => []);
            out.push({
              source: `repo:${r.id}`,
              // Hai tiền tố này là của khối do host dựng (source-trace/report.ts), nên chữ của model không được mở đầu bằng chúng.
              excerpt: [answer.text.replace(/^(?=Lịch sử |Ticket )/gm, "· "), ...history].join("\n\n"),
              reference: r.ref ? `${r.id}@${r.ref}` : r.path,
              provenance: `model đọc code read-only (Read/Grep/Glob) ${r.ref ? `ở ref ${r.ref}` : "trong working tree"} của ${r.id} theo triệu chứng trong thread; chưa chạy, chưa biết đã deploy chưa${history.length ? "; lịch sử do host chạy git" : ""}${answer.missing.length ? `; ${answer.missing.length} đường dẫn model nêu không tồn tại và đã bị đánh dấu` : ""}`,
              freshness: "live",
              status: "success",
            });
          } catch (error) {
            failures.push(`${candidate.id}: ${error instanceof Error ? error.message : "lỗi"}`.slice(0, 160));
          }
        }
        if (out.length === 0 && failures.length > 0) throw new Error(`tìm source theo triệu chứng lỗi (${failures.join("; ")})`);
        const last = out.at(-1);
        if (last && failures.length > 0) last.provenance = `${last.provenance}; phần chưa đọc được: ${failures.join("; ")}`;
      }
      return out;
    },
  };
}

async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("hết giờ đọc code")), Math.max(0, ms)); })]);
  } finally {
    clearTimeout(timer);
  }
}

/** URL trong thread → proto-repo → handler → RPC kế (tối đa 3 nhảy), kèm lịch sử git của từng handler. Không có route hoặc không thấy trong proto thì không có finding. */
async function routeChain(byName: NonNullable<SourceDeps["repoByName"]>, pin: (r: SearchRepo) => Promise<SearchRepo>, urls: string[], reportedAt?: Date): Promise<Finding | undefined> {
  if (urls.length === 0) return undefined;
  const proto = await byName("proto-repo");
  if (!proto) return undefined;
  const protoPinned = await pin(proto);
  const roots = new Map<string, string | undefined>();
  const serviceRoot = async (id: string) => {
    if (!roots.has(id)) { const r = await byName(id); roots.set(id, r ? (await pin(r)).path : undefined); }
    return roots.get(id);
  };
  const blocks: string[] = [];
  for (const url of urls) {
    const hops = await traceRoute(url, { protoRoot: protoPinned.path, serviceRoot });
    if (hops.length === 0) continue;
    blocks.push(formatHops(url, hops));
    for (const h of hops.filter((x) => x.file && x.line).slice(0, 3)) {
      const root = await serviceRoot(h.service);
      if (root) blocks.push(`Lịch sử ${h.service}/${h.file}:${h.line}\n${formatHistory(await traceRegion(root, { file: h.file!, line: h.line, reportedAt }))}`);
    }
  }
  if (blocks.length === 0) return undefined;
  return {
    source: "repo:route-trace",
    excerpt: blocks.join("\n\n").slice(0, 3_800),
    reference: protoPinned.ref ? `proto-repo@${protoPinned.ref}` : "proto-repo",
    provenance: `đường đi URL → proto-repo (google.api.http) → file logic → lời gọi RPC kế, ${protoPinned.ref ? `ở ref ${protoPinned.ref} cho proto-repo` : "working tree"}; tối đa 3 nhảy; lịch sử do host chạy git; chưa biết đã deploy chưa`,
    freshness: "live",
    status: "success",
  };
}

async function git(repo: string, args: string[]): Promise<string> {
  return (await runGit(repo, args, { timeoutMs: 10_000, maxBuffer: 1 << 20 })).stdout;
}

/** git ls-files + a bounded read. Never writes, never leaves the repository. */
export const gitLocator: SourceLocator = async (repoPath, anchor) => {
  const root = await realpath(repoPath);
  const parts = anchor.file.split("/").filter(Boolean);
  const patterns = [parts.slice(-3).join("/"), parts.slice(-1).join("/")].filter((p, i, a) => a.indexOf(p) === i);
  let files: string[] = [];
  for (const pattern of patterns) {
    files = (await git(root, ["ls-files", "--", `*${pattern}`])).split("\n").filter(Boolean);
    if (files.length > 0 && files.length <= MAX_HITS) break;
    if (files.length > MAX_HITS) files = []; // too ambiguous to be evidence
  }
  const hits: SourceHit[] = [];
  for (const file of files.slice(0, MAX_HITS)) {
    const full = await realpath(path.resolve(root, file)).catch(() => undefined);
    if (!full || path.relative(root, full).startsWith("..")) continue;
    const lines = (await readFile(full, "utf8")).split(/\r?\n/);
    if (lines.at(-1) === "") lines.pop();
    if (anchor.line && (anchor.line < 1 || anchor.line > lines.length)) continue;
    const at = anchor.line ?? 1;
    const from = Math.max(0, at - 1 - WINDOW);
    hits.push({ file, line: anchor.line, text: lines.slice(from, at + WINDOW).join("\n").slice(0, 2_500) });
  }
  return hits;
};
