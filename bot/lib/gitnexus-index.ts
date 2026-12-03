import { realpath } from "node:fs/promises";
import { foldMention } from "./mention";

const GRAPH_CAP = 16;
const PAGE_CAP = 5;
const GENERIC = new Set([
  "service",
  "services",
  "util",
  "utils",
  "common",
  "commons",
  "type",
  "types",
  "index",
  "component",
  "components",
  "helper",
  "helpers",
  "shared",
  "core",
  "misc",
  "other",
  "general",
  "lib",
  "src",
  "app",
]);

const COMMUNITY_QUERY =
  "MATCH (c:Community) WHERE c.heuristicLabel IS NOT NULL RETURN c.heuristicLabel AS label, c.symbolCount AS symbols ORDER BY c.symbolCount DESC LIMIT 40";

export type McpCaller = {
  callTool(
    connectionName: string,
    toolName: string,
    args?: Record<string, unknown>,
  ): Promise<{
    content: ReadonlyArray<{ type: string; text?: string }>;
    isError?: boolean;
  }>;
};

export type GraphRead = {
  labels: string[];
  note: string;
  saved: boolean;
};

type ListedRepo = {
  name: string;
  path: string;
};

export async function readGitNexusGraphs(
  mcp: McpCaller,
  paths: readonly string[],
): Promise<{ byPath: Map<string, GraphRead>; error?: string }> {
  let repos: ListedRepo[];
  try {
    repos = await listRepos(mcp);
  } catch {
    return { byPath: new Map(), error: "GitNexus không trả lời." };
  }
  const byReal = new Map<string, ListedRepo>();
  for (const repo of repos) {
    byReal.set(await samePath(repo.path), repo);
  }
  const byPath = new Map<string, GraphRead>();
  for (const projectPath of paths) {
    const repo = byReal.get(await samePath(projectPath));
    if (repo === undefined) {
      byPath.set(projectPath, { labels: [], note: "Chưa có graph GitNexus", saved: true });
      continue;
    }
    try {
      const text = await callText(mcp, "cypher", { repo: repo.name, statement: COMMUNITY_QUERY });
      const parsed = parseCommunityLabels(text);
      byPath.set(projectPath, { labels: parsed.labels, note: graphNote(parsed), saved: true });
    } catch {
      byPath.set(projectPath, { labels: [], note: "", saved: false });
    }
  }
  return { byPath };
}

export function parseCommunityLabels(text: string): { labels: string[]; behind?: number } {
  const body = jsonBody(text);
  const markdown = typeof body?.markdown === "string" ? body.markdown : text;
  const behind = behindCount(body);
  return { labels: labelsFromTable(markdown), behind };
}

export function communityGraph(text: string): GraphRead {
  const parsed = parseCommunityLabels(text);
  return { labels: parsed.labels, note: graphNote(parsed), saved: true };
}

export function parseRepoPage(text: string): { repos: ListedRepo[]; nextOffset?: number } {
  const body = jsonBody(text);
  const repos: ListedRepo[] = [];
  const rows = body?.repositories;
  if (Array.isArray(rows)) {
    for (const row of rows) {
      if (!isRecord(row) || typeof row.name !== "string" || typeof row.path !== "string") continue;
      repos.push({ name: row.name, path: row.path });
    }
  }
  const page = body?.pagination;
  const nextOffset =
    isRecord(page) && page.hasMore === true && typeof page.nextOffset === "number" ? page.nextOffset : undefined;
  return { repos, nextOffset };
}

async function listRepos(mcp: McpCaller): Promise<ListedRepo[]> {
  const repos: ListedRepo[] = [];
  let offset = 0;
  for (let page = 0; page < PAGE_CAP; page += 1) {
    const text = await callText(mcp, "list_repos", { limit: 200, offset });
    const parsed = parseRepoPage(text);
    repos.push(...parsed.repos);
    if (parsed.nextOffset === undefined) break;
    offset = parsed.nextOffset;
  }
  return repos;
}

async function callText(mcp: McpCaller, toolName: string, args: Record<string, unknown>): Promise<string> {
  const result = await mcp.callTool("gitnexus", toolName, args);
  if (result.isError === true) throw new Error(toolName);
  const text = result.content
    .filter((item) => item.type === "text" && typeof item.text === "string")
    .map((item) => item.text)
    .join("\n")
    .trim();
  if (text === "") throw new Error(toolName);
  return text;
}

function graphNote(parsed: { labels: string[]; behind?: number }): string {
  if (parsed.labels.length === 0) return "GitNexus chưa có vùng chức năng";
  const count = `GitNexus: ${parsed.labels.length} vùng`;
  if (parsed.behind !== undefined && parsed.behind > 0) return `${count} · chậm ${parsed.behind} commit`;
  return count;
}

function labelsFromTable(markdown: string): string[] {
  const lines = markdown.split("\n").filter((line) => line.trim().startsWith("|"));
  if (lines.length < 2) return [];
  const header = cells(lines[0] ?? "");
  const labelIndex = header.findIndex((cell) => foldMention(cell) === "label");
  if (labelIndex < 0) return [];
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const line of lines.slice(1)) {
    const row = cells(line);
    if (row.every((cell) => /^:?-+:?$/.test(cell))) continue;
    const label = (row[labelIndex] ?? "").trim();
    const key = foldMention(label);
    if (label.length < 3 || label.length > 60 || key === "" || GENERIC.has(key) || seen.has(key)) continue;
    seen.add(key);
    labels.push(label);
    if (labels.length >= GRAPH_CAP) break;
  }
  return labels;
}

function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function jsonBody(text: string): Record<string, unknown> | undefined {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  try {
    const value: unknown = JSON.parse(text.slice(start, end + 1));
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function behindCount(body: Record<string, unknown> | undefined): number | undefined {
  const stale = body?.staleness;
  if (!isRecord(stale) || typeof stale.commitsBehind !== "number") return undefined;
  return stale.commitsBehind;
}

async function samePath(input: string): Promise<string> {
  try {
    return await realpath(input);
  } catch {
    return input;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
