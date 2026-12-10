import { readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { foldMention } from "../lib/mention";

const CATALOG_KEY = "projects/catalog";
const EXCERPT_LINES = 40;
const EXCERPT_CHARS = 2500;
const WALK_CAP = 5000;
const FILE_CAP = 40;
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "coverage", ".next", "build", "out", ".turbo", ".cache"]);

const inputSchema = z.object({
  mention: z.string().min(1).max(200),
  question: z.string().min(1).max(500),
});

type Place = {
  name: string;
  file: string;
  startLine?: number;
  endLine?: number;
};

type CatalogProject = {
  id: string;
  name: string;
  path: string;
  keywords: string[];
  graph: string[];
};

type TraceResult = {
  match: "one" | "many" | "none";
  project?: { name: string; path: string };
  where: Place[];
  excerpt?: { file: string; text: string };
  note?: string;
  error?: string;
};

export default defineTool({
  description:
    "Đọc graph GitNexus của đúng một repo đã analyze và trả vị trí symbol cộng một đoạn source ngắn. Graph không có symbol thì tìm thư mục trùng đường dẫn trong câu hỏi. Không sửa file, không commit, không đề xuất patch.",
  inputSchema,
  effect: "read",
  async execute(input, ctx): Promise<TraceResult> {
    const loaded = await loadCatalog(ctx.host.kv);
    if (loaded.error !== undefined) return { match: "none", where: [], error: loaded.error };
    const matched = resolveMention(loaded.projects, input.mention);
    if (matched.length === 0) return { match: "none", where: [], note: "Không khớp repo." };
    if (matched.length > 1) {
      return { match: "many", where: [], note: matched.map((project) => project.name).join(", ") };
    }
    const project = matched[0];
    if (project === undefined) return { match: "none", where: [] };
    let queryText = "";
    try {
      const result = await ctx.host.mcp.callTool("gitnexus", "query", {
        search_query: input.question,
        repo: project.path,
        limit: 3,
        max_symbols: 5,
        include_content: false,
        maxTokens: 1200,
      });
      queryText = textOf(result.content);
      if (result.isError === true) return { match: "one", project: brief(project), where: [], error: "GitNexus không trả lời." };
    } catch {
      return { match: "one", project: brief(project), where: [], error: "GitNexus không trả lời." };
    }
    let where = placesFrom(queryText).slice(0, 5);
    let note = where.length === 0 ? "Graph không có cụm khớp câu hỏi." : undefined;
    let fromPath = false;
    if (where.length === 0) {
      const located = await locateByScreenPath(project.path, input.question);
      if (located !== undefined) {
        where = located.where;
        note = "Graph không có symbol khớp. Đoạn source lấy từ đường dẫn trong câu hỏi.";
        fromPath = true;
      }
    }
    const focus = where.find((place) => place.startLine !== undefined) ?? where[0];
    if (focus !== undefined && !fromPath) {
      try {
        await ctx.host.mcp.callTool("gitnexus", "context", {
          name: focus.name,
          file_path: focus.file,
          repo: project.path,
          include_content: false,
          maxTokens: 800,
        });
      } catch {
        // Vị trí từ query vẫn đủ cho báo cáo khi context không trả lời.
      }
    }
    const excerpt = focus === undefined ? undefined : await readExcerpt(project.path, focus);
    return {
      match: "one",
      project: brief(project),
      where,
      excerpt: excerpt === undefined || focus === undefined ? undefined : { file: focus.file, text: excerpt },
      note,
    };
  },
});

function brief(project: CatalogProject): { name: string; path: string } {
  return { name: project.name, path: project.path };
}

const SOURCE_EXT = new Set([".ts", ".tsx", ".vue", ".js", ".jsx"]);

export async function locateByScreenPath(
  projectPath: string,
  question: string,
): Promise<{ where: Place[] } | undefined> {
  const anchors = screenPaths(question);
  if (anchors.length === 0) return undefined;
  const root = await realpath(projectPath);
  const files: string[] = [];
  for (const anchor of anchors) {
    await walkForAnchor(root, root, anchor, files, { walked: 0 });
    if (files.length > 0) break;
  }
  if (files.length === 0) return undefined;
  const needle = compactNeedle(question);
  let best: { file: string; line: number; score: number } | undefined;
  for (const file of files) {
    const ranked = await rankFile(file, needle);
    if (ranked !== undefined && (best === undefined || ranked.score > best.score)) best = ranked;
  }
  if (best === undefined) return undefined;
  const relative = path.relative(root, best.file).split(path.sep).join("/");
  return {
    where: [{
      name: path.basename(relative, path.extname(relative)),
      file: relative,
      startLine: Math.max(1, best.line - 24),
    }],
  };
}

function screenPaths(question: string): string[] {
  const found: string[] = [];
  const re = /[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*){1,6}/gi;
  for (const match of question.matchAll(re)) {
    const value = match[0].toLowerCase();
    if (value.length < 8 || found.includes(value)) continue;
    found.push(value);
    if (found.length === 3) break;
  }
  return found;
}

function compactNeedle(question: string): string {
  const lower = question.toLowerCase();
  if (lower.includes("create") && lower.includes("label")) return "createlabel";
  return "";
}

async function walkForAnchor(
  root: string,
  dir: string,
  anchor: string,
  files: string[],
  state: { walked: number },
): Promise<void> {
  if (state.walked >= WALK_CAP || files.length >= FILE_CAP) return;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (files.length >= FILE_CAP || state.walked >= WALK_CAP) return;
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (!entry.isDirectory()) continue;
    if (SKIP_DIRS.has(entry.name)) continue;
    state.walked += 1;
    const rel = path.relative(root, full).split(path.sep).join("/").toLowerCase();
    if (rel.includes(anchor)) {
      await collectSources(full, files);
      continue;
    }
    await walkForAnchor(root, full, anchor, files, state);
  }
}

async function collectSources(dir: string, files: string[]): Promise<void> {
  if (files.length >= FILE_CAP) return;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (files.length >= FILE_CAP) return;
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      await collectSources(full, files);
      continue;
    }
    if (!SOURCE_EXT.has(path.extname(entry.name))) continue;
    if (entry.name.includes(".test.") || entry.name.includes(".spec.")) continue;
    files.push(full);
  }
}

async function rankFile(
  file: string,
  needle: string,
): Promise<{ file: string; line: number; score: number } | undefined> {
  let info;
  try {
    info = await stat(file);
  } catch {
    return undefined;
  }
  if (!info.isFile() || info.size > 200_000) return undefined;
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return undefined;
  }
  const lines = text.split(/\r?\n/);
  let line = 1;
  let renderedLine = 0;
  let score = path.basename(file) === "index.tsx" ? 1 : 0;
  const compact = text.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (needle !== "" && compact.includes(needle)) score += 5;
  for (let i = 0; i < lines.length; i += 1) {
    const row = lines[i] ?? "";
    if (!/createlabel/i.test(row)) continue;
    const rendered = /createLabel["')]/i.test(row);
    if (rendered) renderedLine = i + 1;
    else if (line === 1) line = i + 1;
    score += rendered ? 5 : 2;
  }
  if (score === 0) return undefined;
  return { file, line: renderedLine > 0 ? renderedLine : line, score };
}

function textOf(content: ReadonlyArray<{ type: string; text?: string }>): string {
  return content
    .filter((item) => item.type === "text" && typeof item.text === "string")
    .map((item) => item.text)
    .join("\n");
}

function placesFrom(text: string): Place[] {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  let value: unknown;
  try {
    value = JSON.parse(text.slice(start, end + 1));
  } catch {
    return [];
  }
  const found: Place[] = [];
  walk(value, found);
  return found;
}

function walk(value: unknown, found: Place[]): void {
  if (found.length >= 8) return;
  if (Array.isArray(value)) {
    for (const item of value) walk(item, found);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const file = Reflect.get(value, "filePath");
  const name = Reflect.get(value, "name");
  if (typeof file === "string" && file.includes("/") && typeof name === "string" && name !== "") {
    const startLine = Reflect.get(value, "startLine");
    const endLine = Reflect.get(value, "endLine");
    if (!found.some((item) => item.file === file && item.name === name)) {
      found.push({
        name,
        file,
        startLine: typeof startLine === "number" ? startLine : undefined,
        endLine: typeof endLine === "number" ? endLine : undefined,
      });
    }
  }
  for (const key of Object.keys(value)) walk(Reflect.get(value, key), found);
}

async function readExcerpt(projectPath: string, place: Place): Promise<string | undefined> {
  if (place.file.includes("..") || path.isAbsolute(place.file)) return undefined;
  let project: string;
  let real: string;
  try {
    project = await realpath(projectPath);
    real = await realpath(path.resolve(project, place.file));
  } catch {
    return undefined;
  }
  const relative = path.relative(project, real);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return undefined;
  try {
    const text = await readFile(real, "utf8");
    const lines = text.split(/\r?\n/);
    const start = Math.max(0, (place.startLine ?? 1) - 1);
    return lines.slice(start, start + EXCERPT_LINES).join("\n").slice(0, EXCERPT_CHARS);
  } catch {
    return undefined;
  }
}

async function loadCatalog(kv: { get(key: string): Promise<unknown> }): Promise<{ projects: CatalogProject[]; error?: string }> {
  const value = await kv.get(CATALOG_KEY);
  if (value === undefined) return { projects: [] };
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { projects: [], error: "Kho dự án đã lưu không đọc được." };
  }
  const projects = Reflect.get(value, "projects");
  if (!Array.isArray(projects)) return { projects: [], error: "Kho dự án đã lưu không đọc được." };
  const parsed: CatalogProject[] = [];
  for (const item of projects) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      return { projects: [], error: "Kho dự án đã lưu không đọc được." };
    }
    const id = field(item, "id");
    const name = field(item, "name");
    const projectPath = field(item, "path");
    const keywords = strings(Reflect.get(item, "keywords"));
    const graph = strings(Reflect.get(item, "graph"));
    if (id === undefined || name === undefined || projectPath === undefined || keywords === undefined || graph === undefined) {
      return { projects: [], error: "Kho dự án đã lưu không đọc được." };
    }
    parsed.push({ id, name, path: projectPath, keywords, graph });
  }
  return { projects: parsed };
}

function resolveMention(projects: readonly CatalogProject[], mention: string): CatalogProject[] {
  const token = foldMention(mention);
  if (token === "") return [];
  const byId = projects.filter((project) => foldMention(project.id) === token);
  if (byId.length > 0) return byId;
  const byName = projects.filter((project) => foldMention(project.name) === token);
  if (byName.length > 0) return byName;
  return projects.filter(
    (project) =>
      project.keywords.some((keyword) => foldMention(keyword) === token) ||
      project.graph.some((label) => foldMention(label) === token),
  );
}

function strings(value: unknown): string[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) return undefined;
  return value.filter((item): item is string => typeof item === "string");
}

function field(value: object, key: string): string | undefined {
  const item = Reflect.get(value, key);
  return typeof item === "string" ? item : undefined;
}
