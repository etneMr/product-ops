import { execFile } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { EvidenceItem, IncomingMessage } from "../../contracts";
import type { Branch, Finding } from "../branch";
import { searchBrief, sanitizeSearchAnswer, type SearchRepo, type SymptomSearch } from "./source-search";

const run = promisify(execFile);
const MAX_ANCHORS = 3;
const MAX_HITS = 3;
const MAX_SEARCH_REPOS = 3;
const WINDOW = 10;
const EXT = "(?:tsx?|jsx?|mjs|cjs|vue|py|go|java|kt|rb|php)";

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
  /** Other repositories searched with the project's own one (for example the backend). */
  extraRepos?: () => Promise<SearchRepo[]>;
  /** Repositories chosen for this symptom (repo map). A non-empty answer replaces the project's own and extra ones. */
  pickRepos?: (input: { messages: readonly IncomingMessage[]; evidence: readonly EvidenceItem[] }) => Promise<SearchRepo[]>;
  projectName?: (project: string) => Promise<string | undefined>;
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

export function sourceBranch(deps: SourceDeps): Branch {
  return {
    id: "source",
    async run({ messages, project, evidence }): Promise<Finding[]> {
      // Without a project only the repo map can say where to look.
      if (!project && !(deps.pickRepos && deps.search)) return [];
      const repo = project ? await deps.repoPath(project) : undefined;
      if (project && !repo) throw new Error(`no repository path for project ${project}`);
      const anchors = repo ? extractAnchors(messages.filter((m) => !m.deleted).map((m) => m.content)) : [];
      const out: Finding[] = [];
      for (const anchor of anchors) {
        for (const hit of (await deps.locate(repo!, anchor)).slice(0, MAX_HITS)) {
          out.push({
            source: `repo:${project}`,
            excerpt: hit.text,
            reference: hit.line ? `${hit.file}:${hit.line}` : hit.file,
            provenance: `git ls-files match for ${anchor.file}${anchor.line ? `:${anchor.line}` : ""} named in the thread; working tree, not the deployed build`,
            freshness: "live",
            status: "success",
          });
        }
      }
      if (deps.search && out.length === 0) {
        const own: SearchRepo | undefined = project && repo ? { id: (await deps.projectName?.(project)) ?? project, path: repo } : undefined;
        const picked = (await deps.pickRepos?.({ messages, evidence: evidence ?? [] })) ?? [];
        const fallback = own ? [own, ...((await deps.extraRepos?.()) ?? []).filter((r) => r.path !== repo)] : [];
        const repos = (picked.length ? picked : fallback).slice(0, MAX_SEARCH_REPOS);
        const failures: string[] = [];
        for (const r of repos) {
          try {
            const answer = sanitizeSearchAnswer(await deps.search(r, searchBrief(messages, evidence ?? [], r)), r);
            if (!answer.text.trim()) continue;
            out.push({
              source: `repo:${r.id}`,
              excerpt: answer.text,
              reference: r.path,
              provenance: `model đọc code read-only (Read/Grep/Glob) trong working tree của ${r.id} theo triệu chứng trong thread; chưa chạy, không phải bản deploy${answer.missing.length ? `; ${answer.missing.length} đường dẫn model nêu không tồn tại và đã bị đánh dấu` : ""}`,
              freshness: "live",
              status: "success",
            });
          } catch (error) {
            failures.push(`${r.id}: ${error instanceof Error ? error.message : "lỗi"}`.slice(0, 160));
          }
        }
        if (out.length === 0 && failures.length > 0) throw new Error(`tìm source theo triệu chứng lỗi (${failures.join("; ")})`);
      }
      return out;
    },
  };
}

async function git(repo: string, args: string[]): Promise<string> {
  const { stdout } = await run("git", ["-C", repo, ...args], { timeout: 10_000, maxBuffer: 1 << 20 });
  return stdout;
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
    const at = anchor.line ? Math.min(Math.max(anchor.line, 1), lines.length) : 1;
    const from = Math.max(0, at - 1 - WINDOW);
    hits.push({ file, line: anchor.line, text: lines.slice(from, at + WINDOW).join("\n").slice(0, 2_500) });
  }
  return hits;
};
