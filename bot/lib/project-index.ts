import { createHash } from "node:crypto";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";

const SKIP_DIRS = new Set(["node_modules", ".git"]);
const MAX_DEPTH = 8;
const MAX_DIRS = 2000;
const MAX_PROJECTS = 500;
const MAX_FOLDERS = 100;
const MAX_KEYWORDS = 40;
const GENERIC_KEYWORDS = new Set([
  "src",
  "app",
  "apps",
  "packages",
  "package",
  "lib",
  "dist",
  "build",
  "public",
  "node_modules",
  "components",
  "hooks",
  "utils",
  "types",
  "styles",
  "ui",
  "common",
  "commons",
  "shared",
  "core",
  "test",
  "tests",
  "__tests__",
  "e2e",
  "docs",
  "scripts",
  "config",
  "assets",
  "data",
  "constants",
  "index",
  "pages",
  "routes",
  "features",
  "frontend",
  "backend",
  "web",
  "node",
  "internal",
  "layout",
  "layouts",
]);

export type ScannedProject = {
  id: string;
  name: string;
  path: string;
  relativePath: string;
  areas: string[];
  remote: string;
  keywords: string[];
};

export type ProjectScan = {
  root: string;
  projects: ScannedProject[];
  folders: string[];
  folderCount: number;
  truncated: boolean;
};

type WalkState = {
  root: string;
  projects: ScannedProject[];
  folders: string[];
  folderCount: number;
  truncated: boolean;
  seen: Set<string>;
  dirs: number;
};

export async function scanProjectTree(root: string): Promise<ProjectScan> {
  const state: WalkState = {
    root,
    projects: [],
    folders: [],
    folderCount: 0,
    truncated: false,
    seen: new Set(),
    dirs: 0,
  };
  await walk(state, root, 0);
  state.projects.sort((a, b) => a.path.localeCompare(b.path));
  state.folders.sort((a, b) => a.localeCompare(b));
  return {
    root,
    projects: state.projects,
    folders: state.folders,
    folderCount: state.folderCount,
    truncated: state.truncated,
  };
}

export async function readRepoIdentity(projectPath: string): Promise<{ name: string; remote: string } | undefined> {
  let root: string;
  try {
    const info = await stat(projectPath);
    if (!info.isDirectory()) return undefined;
    root = await realpath(projectPath);
  } catch {
    return undefined;
  }
  if (!(await hasGit(root))) return undefined;
  return { name: path.basename(root), remote: await readOrigin(root) };
}

export function identityKeywords(name: string, remote: string): string[] {
  const keywords: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string, minLength: number) => {
    const token = raw.trim().toLowerCase();
    if (keywords.length >= MAX_KEYWORDS || seen.has(token) || !isKeyword(token, minLength)) return;
    seen.add(token);
    keywords.push(token);
  };
  add(name, 2);
  const slug = remoteSlug(remote);
  if (slug !== "") add(slug, 2);
  for (const part of splitToken(name)) add(part, 3);
  if (slug !== "") {
    for (const part of splitToken(slug)) add(part, 3);
  }
  return keywords;
}

export function featureKeywords(labels: readonly string[]): string[] {
  const keywords: string[] = [];
  const seen = new Set<string>();
  for (const label of labels) {
    const token = label.trim().toLowerCase();
    if (keywords.length >= MAX_KEYWORDS || seen.has(token) || !isKeyword(token, 3)) continue;
    seen.add(token);
    keywords.push(token);
  }
  return keywords;
}

async function walk(state: WalkState, dir: string, depth: number): Promise<void> {
  let real: string;
  try {
    real = await realpath(dir);
  } catch {
    return;
  }
  if (state.seen.has(real)) return;
  state.seen.add(real);

  const inside = isInside(state.root, real);
  if (await hasGit(dir)) {
    if (state.projects.length >= MAX_PROJECTS) {
      state.truncated = true;
      return;
    }
    const projectPath = inside ? real : dir;
    const remote = await readOrigin(dir);
    const name = path.basename(projectPath);
    state.projects.push({
      id: projectId(projectPath),
      name,
      path: projectPath,
      relativePath: relativeToRoot(state.root, projectPath),
      areas: areasOf(state.root, projectPath),
      remote,
      keywords: identityKeywords(name, remote),
    });
    return;
  }

  if (!inside) return;
  if (depth >= MAX_DEPTH || state.dirs >= MAX_DIRS) {
    state.truncated = true;
    return;
  }
  state.dirs += 1;
  if (dir !== state.root) {
    state.folderCount += 1;
    if (state.folders.length < MAX_FOLDERS) {
      state.folders.push(relativeToRoot(state.root, dir));
    }
  }

  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  const children = entries
    .filter((entry) => !SKIP_DIRS.has(entry.name))
    .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
    .map((entry) => path.join(dir, entry.name))
    .sort();

  for (const child of children) {
    let info;
    try {
      info = await stat(child);
    } catch {
      continue;
    }
    if (!info.isDirectory()) continue;
    await walk(state, child, depth + 1);
    if (state.truncated && state.projects.length >= MAX_PROJECTS) return;
  }
}

function projectId(realPath: string): string {
  const hex = createHash("sha256").update(realPath).digest("hex").slice(0, 12);
  return `proj_${hex}`;
}

function relativeToRoot(root: string, dir: string): string {
  const relative = path.relative(root, dir);
  if (relative === "") return ".";
  return relative.split(path.sep).join("/");
}

function areasOf(root: string, dir: string): string[] {
  const relative = relativeToRoot(root, dir);
  if (relative === ".") return [];
  const parts = relative.split("/");
  parts.pop();
  return parts.filter((part) => part !== "");
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

async function hasGit(dir: string): Promise<boolean> {
  try {
    const info = await stat(path.join(dir, ".git"));
    return info.isDirectory() || info.isFile();
  } catch {
    return false;
  }
}

async function readOrigin(dir: string): Promise<string> {
  try {
    const gitPath = path.join(dir, ".git");
    const info = await stat(gitPath);
    let configPath = path.join(gitPath, "config");
    if (info.isFile()) {
      const pointer = await readFile(gitPath, "utf8");
      const match = /^gitdir:\s*(.+)$/m.exec(pointer);
      const gitDir = match?.[1]?.trim();
      if (gitDir === undefined || gitDir === "") return "";
      configPath = path.join(path.resolve(dir, gitDir), "config");
    } else if (!info.isDirectory()) {
      return "";
    }
    const config = await readFile(configPath, "utf8");
    return originUrl(config.slice(0, 64_000));
  } catch {
    return "";
  }
}

function isKeyword(token: string, minLength: number): boolean {
  if (token.length < minLength || token.length > 48) return false;
  if (GENERIC_KEYWORDS.has(token)) return false;
  return /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(token);
}

function splitToken(value: string): string[] {
  return value.split(/[-_]+/).filter((part) => part !== "");
}

function remoteSlug(remote: string): string {
  const trimmed = remote.trim().replace(/\.git$/, "");
  if (trimmed === "") return "";
  const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf(":"));
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

function originUrl(config: string): string {
  let inOrigin = false;
  for (const line of config.split(/\r?\n/)) {
    const section = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (section?.[1] !== undefined) {
      inOrigin = section[1].trim().toLowerCase() === 'remote "origin"';
      continue;
    }
    if (!inOrigin) continue;
    const url = /^\s*url\s*=\s*(.+?)\s*$/.exec(line);
    if (url?.[1] !== undefined) return url[1];
  }
  return "";
}
