import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { foldMention } from "../lib/mention";
import { scanProjectTree, type ScannedProject } from "../lib/project-index";

const CATALOG_KEY = "projects/catalog";

const inputSchema = z.object({
  action: z.enum(["index", "list", "resolve"]),
  path: z.string().min(1).optional(),
  mention: z.string().min(1).optional(),
});

type ProjectRecord = ScannedProject & {
  indexedFrom: string;
  indexedAt: string;
  graph: string[];
  graphNote: string;
};

type ProjectsResult = {
  action: "index" | "list" | "resolve";
  root: string;
  truncated: boolean;
  folderCount: number;
  folders: string[];
  projects: ProjectRecord[];
  mention?: string;
  match?: "one" | "many" | "none";
  gitnexus?: string;
  error?: string;
};

export default defineTool({
  description:
    "Nhận diện checkout git trên máy đang chạy agent. index nhận đường dẫn tuyệt đối hoặc file://, đi các folder con, dừng tại folder có .git, và lưu tên, path, areas, remote. keywords lúc nhận diện chỉ là tên repo. Cụm chức năng đến từ nút Index trên bản đồ, sau GitNexus analyze. list trả mọi dự án đã lưu. resolve nhận mention, kể cả dạng @tên, và chỉ trả dự án khớp tên, id, keyword, hoặc nhãn graph. match one là dùng path đó. match many là hỏi lại. Không đọc nội dung source và không chạy analyze. Không sửa file trong repo.",
  inputSchema,
  effect: (input) => (input.action === "index" ? "idempotent" : "read"),
  async execute(input, ctx): Promise<ProjectsResult> {
    if (input.action === "resolve") {
      const mention = input.mention?.trim() ?? "";
      if (mention === "") return empty("resolve", "Thiếu mention.");
      const loaded = await loadCatalog(ctx.host.kv);
      if (loaded.error !== undefined) return empty("resolve", loaded.error);
      const matched = resolveMention(loaded.projects, mention);
      const match = matched.length === 0 ? "none" : matched.length === 1 ? "one" : "many";
      return {
        action: "resolve",
        root: "",
        truncated: false,
        folderCount: 0,
        folders: [],
        mention,
        match,
        projects: match === "one" ? matched : matched.map((project) => ({ ...project, keywords: [], graph: [] })),
      };
    }

    if (input.action === "list") {
      const loaded = await loadCatalog(ctx.host.kv);
      if (loaded.error !== undefined) {
        return empty("list", loaded.error);
      }
      return {
        action: "list",
        root: "",
        truncated: false,
        folderCount: 0,
        folders: [],
        projects: loaded.projects,
      };
    }

    const located = locate(input.path ?? "");
    if (located.error !== undefined || located.path === undefined) {
      return empty("index", located.error ?? "Thiếu đường dẫn.");
    }
    let root: string;
    try {
      const info = await stat(located.path);
      if (!info.isDirectory()) {
        return empty("index", "Đường dẫn không phải thư mục.");
      }
      root = await realpath(located.path);
    } catch {
      return empty("index", "Không thấy thư mục này trên máy đang chạy agent.");
    }
    if (root === path.parse(root).root) {
      return empty("index", "Không index gốc ổ đĩa. Hãy chỉ một thư mục dự án hoặc thư mục cha của các dự án.");
    }

    const scan = await scanProjectTree(root);
    const indexedAt = new Date().toISOString();
    const found: ProjectRecord[] = scan.projects.map((project) => ({
      ...project,
      indexedFrom: root,
      indexedAt,
      graph: [],
      graphNote: "",
    }));

    const loaded = await loadCatalog(ctx.host.kv);
    if (loaded.error !== undefined) {
      return empty("index", loaded.error);
    }
    const projects = mergeCatalog(loaded.projects, root, found, scan.truncated);
    await ctx.host.kv.put(CATALOG_KEY, { projects });
    const saved = projects.filter((project) => found.some((item) => item.path === project.path));

    return {
      action: "index",
      root,
      truncated: scan.truncated,
      folderCount: scan.folderCount,
      folders: scan.folders,
      projects: saved,
    };
  },
});

function locate(input: string): { path?: string; error?: string } {
  const trimmed = input.trim();
  if (trimmed === "") return { error: "Thiếu đường dẫn thư mục." };
  if (trimmed.startsWith("file://")) {
    try {
      return { path: fileURLToPath(trimmed) };
    } catch {
      return { error: "Link file:// không hợp lệ." };
    }
  }
  if (trimmed === "~" || trimmed.startsWith("~/")) {
    const home = homedir();
    return { path: trimmed === "~" ? home : path.join(home, trimmed.slice(2)) };
  }
  if (!path.isAbsolute(trimmed)) {
    return { error: "Cần đường dẫn tuyệt đối trên máy local, hoặc link file://." };
  }
  return { path: trimmed };
}

function resolveMention(projects: readonly ProjectRecord[], mention: string): ProjectRecord[] {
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

function empty(action: "index" | "list" | "resolve", error: string): ProjectsResult {
  return {
    action,
    root: "",
    truncated: false,
    folderCount: 0,
    folders: [],
    projects: [],
    error,
  };
}

type CatalogLoad = {
  projects: ProjectRecord[];
  error?: string;
};

async function loadCatalog(kv: { get(key: string): Promise<unknown> }): Promise<CatalogLoad> {
  const value = await kv.get(CATALOG_KEY);
  if (value === undefined) return { projects: [] };
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { projects: [], error: "Kho dự án đã lưu không đọc được." };
  }
  const projects = Reflect.get(value, "projects");
  if (!Array.isArray(projects)) {
    return { projects: [], error: "Kho dự án đã lưu không đọc được." };
  }
  const parsed: ProjectRecord[] = [];
  for (const item of projects) {
    const record = parseRecord(item);
    if (record === undefined) {
      return { projects: [], error: "Kho dự án đã lưu không đọc được." };
    }
    parsed.push(record);
  }
  return { projects: parsed };
}

function parseRecord(value: unknown): ProjectRecord | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const id = field(value, "id");
  const name = field(value, "name");
  const projectPath = field(value, "path");
  const relativePath = field(value, "relativePath");
  const remote = field(value, "remote");
  const indexedFrom = field(value, "indexedFrom");
  const indexedAt = field(value, "indexedAt");
  const areasValue = Reflect.get(value, "areas");
  const keywords = keywordList(Reflect.get(value, "keywords"));
  const graph = keywordList(Reflect.get(value, "graph"));
  const graphNote = field(value, "graphNote") ?? "";
  if (
    id === undefined ||
    name === undefined ||
    projectPath === undefined ||
    relativePath === undefined ||
    remote === undefined ||
    indexedFrom === undefined ||
    indexedAt === undefined ||
    !Array.isArray(areasValue) ||
    areasValue.some((area) => typeof area !== "string") ||
    keywords === undefined ||
    graph === undefined
  ) {
    return undefined;
  }
  return {
    id,
    name,
    path: projectPath,
    relativePath,
    areas: areasValue.filter((area): area is string => typeof area === "string"),
    remote,
    indexedFrom,
    indexedAt,
    keywords,
    graph,
    graphNote,
  };
}

function keywordList(value: unknown): string[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) return undefined;
  return value.filter((item): item is string => typeof item === "string");
}

function field(value: object, key: string): string | undefined {
  const item = Reflect.get(value, key);
  return typeof item === "string" ? item : undefined;
}

function mergeCatalog(
  existing: readonly ProjectRecord[],
  root: string,
  found: readonly ProjectRecord[],
  truncated: boolean,
): ProjectRecord[] {
  const byPath = new Map(existing.map((project) => [project.path, project]));
  if (!truncated) {
    for (const project of existing) {
      if (isUnderRoot(root, project.path) && !found.some((item) => item.path === project.path)) {
        byPath.delete(project.path);
      }
    }
  }
  for (const project of found) {
    const previous = byPath.get(project.path);
    byPath.set(project.path, previous === undefined ? project : mergeRecord(previous, project));
  }
  return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
}

function mergeRecord(previous: ProjectRecord, next: ProjectRecord): ProjectRecord {
  const keepAreas = next.areas.length >= previous.areas.length;
  return {
    ...next,
    id: previous.id,
    remote: next.remote !== "" ? next.remote : previous.remote,
    areas: keepAreas ? next.areas : previous.areas,
    keywords: next.keywords.length >= previous.keywords.length ? next.keywords : previous.keywords,
    graph: next.graphNote !== "" ? next.graph : previous.graph,
    graphNote: next.graphNote !== "" ? next.graphNote : previous.graphNote,
    relativePath: keepAreas ? next.relativePath : previous.relativePath,
    indexedFrom: keepAreas ? next.indexedFrom : previous.indexedFrom,
  };
}

function isUnderRoot(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}
