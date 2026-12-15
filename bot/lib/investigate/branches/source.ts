import { execFile } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { Branch, Finding } from "../branch";

const run = promisify(execFile);
const MAX_ANCHORS = 3;
const MAX_HITS = 3;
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
    async run({ messages, project }): Promise<Finding[]> {
      if (!project) return [];
      const repo = await deps.repoPath(project);
      if (!repo) throw new Error(`no repository path for project ${project}`);
      const anchors = extractAnchors(messages.filter((m) => !m.deleted).map((m) => m.content));
      const out: Finding[] = [];
      for (const anchor of anchors) {
        for (const hit of (await deps.locate(repo, anchor)).slice(0, MAX_HITS)) {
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
