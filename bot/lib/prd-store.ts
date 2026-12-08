import {
  assignPassagePaths,
  diffPrdDigest,
  parsePrdDigest,
  passageBody,
  prdItemPath,
  renderPrdChanges,
  renderPrdIndex,
  renderPrdItem,
  renderPrdOutline,
  renderPrdSection,
  splitPage,
  wikiToken,
  type PrdDigest,
  type PrdLang,
  type PrdRow,
} from "./prd-text";

export const PRD_TABLE_PATH = "prd/digest.md";
export const PRD_INDEX_PATH = "prd/index.md";
export const PRD_CHANGES_PATH = "prd/changes.md";

const FILE_SCOPE = { scope: "deployment" as const };
const ITEM_PREFIX = "prd/items/";
const SOURCE_PREFIX = "prd/sources/";
const DOC_PREFIX = "prd/docs/";
const PAGE_PREFIX = "prd/pages/";

export type PrdFiles = {
  read(path: string, options: { scope: "deployment" }): Promise<string | undefined>;
  write(path: string, data: string, options: { scope: "deployment" }): Promise<void>;
  list(prefix: string, options: { scope: "deployment" }): Promise<{ path: string }[]>;
  remove(path: string, options: { scope: "deployment" }): Promise<void>;
};

export async function loadPrdDigest(files: Pick<PrdFiles, "read" | "list">): Promise<PrdDigest> {
  const markdown = (await files.read(PRD_TABLE_PATH, FILE_SCOPE)) ?? "";
  const digest = parsePrdDigest(markdown);
  await fillPassageTexts(files, digest.rows);
  return digest;
}

export async function ensurePrdOutline(files: PrdFiles): Promise<void> {
  const markdown = (await files.read(PRD_TABLE_PATH, FILE_SCOPE)) ?? "";
  if (isFlatPrdDigest(markdown)) await persistPrdDigest(files, parsePrdDigest(markdown));
  await splitLegacySources(files);
}

export function isFlatPrdDigest(markdown: string): boolean {
  return markdown.split(/\r?\n/).some((line) => {
    const cells = line.trim().split("|").map((cell) => cell.trim()).filter((cell) => cell !== "");
    return line.trim().startsWith("|") && cells[0]?.toLowerCase() === "id";
  });
}

export async function persistPrdDigest(files: PrdFiles, digest: PrdDigest): Promise<void> {
  const previous = await loadPrdDigest(files);
  const edits = diffPrdDigest(previous, digest);
  assignPassagePaths(digest);
  const keepItems = new Set<string>();
  for (const row of digest.rows) {
    const path = prdItemPath(row.id);
    if (path === undefined) continue;
    keepItems.add(path);
    await files.write(path, renderPrdItem(row), FILE_SCOPE);
  }
  for (const entry of await files.list(ITEM_PREFIX, FILE_SCOPE)) {
    if (!keepItems.has(entry.path)) await files.remove(entry.path, FILE_SCOPE);
  }
  const keepDocs = new Set<string>();
  const grouped = new Map<string, PrdRow[]>();
  for (const row of digest.rows) {
    for (const passage of row.passages) {
      if (passage.path === "" || passage.text.trim() === "") continue;
      const list = grouped.get(passage.path) ?? [];
      list.push(row);
      grouped.set(passage.path, list);
    }
  }
  for (const [path, rows] of grouped) {
    const lang = path.includes("/zh/") ? "zh" : "en";
    keepDocs.add(path);
    await files.write(path, renderPrdSection(rows, lang), FILE_SCOPE);
  }
  for (const entry of await files.list(DOC_PREFIX, FILE_SCOPE)) {
    if (!keepDocs.has(entry.path)) await files.remove(entry.path, FILE_SCOPE);
  }
  await files.write(PRD_INDEX_PATH, renderPrdIndex(digest), FILE_SCOPE);
  await files.write(PRD_CHANGES_PATH, renderPrdChanges(edits, digest), FILE_SCOPE);
  await files.write(PRD_TABLE_PATH, renderPrdOutline(digest), FILE_SCOPE);
  await deleteUnusedPrdSources(files, digest);
}

export async function deleteUnusedPrdSources(files: PrdFiles, digest: PrdDigest): Promise<void> {
  const used = new Set<string>();
  for (const link of [...digest.sources, ...digest.rows.map((row) => row.link)]) {
    const token = wikiToken(link);
    if (token !== undefined) used.add(token);
  }
  for (const entry of await files.list(SOURCE_PREFIX, FILE_SCOPE)) {
    const token = SOURCE_PATH.exec(entry.path)?.[1];
    if (token !== undefined && !used.has(token)) await files.remove(entry.path, FILE_SCOPE);
  }
  const seen = new Set<string>();
  for (const entry of await files.list(PAGE_PREFIX, FILE_SCOPE)) {
    const token = PAGE_TOKEN.exec(entry.path)?.[1];
    if (token === undefined || seen.has(token)) continue;
    seen.add(token);
    if (used.has(token)) continue;
    for (const page of await files.list(`${PAGE_PREFIX}${token}/`, FILE_SCOPE)) {
      await files.remove(page.path, FILE_SCOPE);
    }
  }
}

export type SavedPrdFile = {
  path: string;
  kind: "index" | "change" | "section" | "item" | "page";
  label: string;
};

const ITEM_PATH = /^prd\/items\/([A-Za-z0-9][A-Za-z0-9._-]{0,80})\.md$/;
const SOURCE_PATH = /^prd\/sources\/([A-Za-z0-9]{8,80})\.md$/;
const PAGE_TOKEN = /^prd\/pages\/([A-Za-z0-9]{8,80})\//;
const PAGE_INDEX = /^prd\/pages\/[A-Za-z0-9]{8,80}\/index\.md$/;
const SECTION_PATH = /^prd\/docs\/[A-Za-z0-9]{1,80}\/(zh|en)\/\d{2}\.md$/;

export function prdPageIndexPath(url: string): string | undefined {
  const token = wikiToken(url);
  if (token === undefined) return undefined;
  return `${PAGE_PREFIX}${token}/index.md`;
}

export async function listSavedPrdPaths(files: Pick<PrdFiles, "read" | "list">): Promise<string[]> {
  return (await listSavedPrdFiles(files)).map((file) => file.path);
}

export async function listSavedPrdFiles(files: Pick<PrdFiles, "read" | "list">): Promise<SavedPrdFile[]> {
  const saved: SavedPrdFile[] = [];
  const index = ((await files.read(PRD_INDEX_PATH, FILE_SCOPE)) ?? "").trim();
  if (index !== "") saved.push({ path: PRD_INDEX_PATH, kind: "index", label: "Mục lục" });
  const changes = ((await files.read(PRD_CHANGES_PATH, FILE_SCOPE)) ?? "").trim();
  if (changes !== "") saved.push({ path: PRD_CHANGES_PATH, kind: "change", label: "Thay đổi" });

  const sections: SavedPrdFile[] = [];
  for (const entry of await files.list(DOC_PREFIX, FILE_SCOPE)) {
    if (!SECTION_PATH.test(entry.path)) continue;
    const markdown = (await files.read(entry.path, FILE_SCOPE)) ?? "";
    sections.push({ path: entry.path, kind: "section", label: sectionLabel(entry.path, markdown) });
  }
  sections.sort((a, b) => a.path.localeCompare(b.path));

  const itemFiles: SavedPrdFile[] = [];
  for (const entry of await files.list(ITEM_PREFIX, FILE_SCOPE)) {
    const id = ITEM_PATH.exec(entry.path)?.[1];
    if (id === undefined) continue;
    itemFiles.push({ path: entry.path, kind: "item", label: id });
  }
  itemFiles.sort((a, b) => idRank(a.label) - idRank(b.label) || a.label.localeCompare(b.label));

  const pages: SavedPrdFile[] = [];
  for (const entry of await files.list(PAGE_PREFIX, FILE_SCOPE)) {
    if (!entry.path.endsWith(".md")) continue;
    const markdown = (await files.read(entry.path, FILE_SCOPE)) ?? "";
    if (markdown.trim() === "") continue;
    pages.push({ path: entry.path, kind: "page", label: pageLabel(entry.path, markdown) });
  }
  for (const entry of await files.list(SOURCE_PREFIX, FILE_SCOPE)) {
    if (SOURCE_PATH.exec(entry.path) === null) continue;
    const markdown = (await files.read(entry.path, FILE_SCOPE)) ?? "";
    const parsed = parsePrdSource(markdown);
    if (parsed.title === "" && parsed.text === "") continue;
    const token = entry.path.slice(SOURCE_PREFIX.length, -".md".length);
    pages.push({ path: entry.path, kind: "page", label: parsed.title !== "" ? parsed.title : token });
  }
  pages.sort((a, b) => a.path.localeCompare(b.path));
  return [...saved, ...sections, ...itemFiles, ...pages];
}

export function renderPrdSource(url: string, title: string, text: string): string {
  return `URL: ${url}\nTitle: ${title}\n\n${text.trim()}\n`;
}

export function renderPageSection(title: string, url: string, lang: PrdLang, heading: string, text: string): string {
  return [`# ${heading}`, "", `- Tài liệu: ${title}`, `- Ngôn ngữ: ${lang}`, `- Link: ${url}`, "", text.trim(), ""].join("\n");
}

export async function loadPrdSources(files: Pick<PrdFiles, "list" | "read">): Promise<Map<string, string>> {
  const sources = new Map<string, string>();
  for (const entry of await files.list(SOURCE_PREFIX, FILE_SCOPE)) {
    if (!entry.path.endsWith(".md")) continue;
    const markdown = (await files.read(entry.path, FILE_SCOPE)) ?? "";
    const parsed = parsePrdSource(markdown);
    const token = wikiToken(parsed.url);
    if (token === undefined || parsed.text === "") continue;
    sources.set(token, parsed.text);
  }
  const pages = await files.list(PAGE_PREFIX, FILE_SCOPE);
  const tokens = new Set<string>();
  for (const entry of pages) {
    const token = PAGE_TOKEN.exec(entry.path)?.[1];
    if (token !== undefined) tokens.add(token);
  }
  for (const token of tokens) {
    const parts: string[] = [];
    const index = (await files.read(`${PAGE_PREFIX}${token}/index.md`, FILE_SCOPE)) ?? "";
    const parsed = parsePrdSource(index);
    const bodies = pages
      .map((entry) => entry.path)
      .filter((path) => path.startsWith(`${PAGE_PREFIX}${token}/`) && path !== `${PAGE_PREFIX}${token}/index.md`)
      .sort();
    for (const path of bodies) {
      const markdown = (await files.read(path, FILE_SCOPE)) ?? "";
      if (markdown.trim() !== "") parts.push(markdown.trim());
    }
    const text = parts.join("\n\n").trim();
    if (text !== "") sources.set(token, text);
    else if (parsed.text !== "") sources.set(token, parsed.text);
  }
  return sources;
}

export async function saveListedPrdSource(files: PrdFiles, url: string, title: string, text: string): Promise<boolean> {
  const token = wikiToken(url);
  if (token === undefined || text.trim() === "") return false;
  const digest = await loadPrdDigest(files);
  const listed = digest.sources.some((source) => wikiToken(source) === token) || digest.rows.some((row) => wikiToken(row.link) === token);
  if (!listed) return false;
  await writePrdPage(files, url, title, text);
  await files.remove(`${SOURCE_PREFIX}${token}.md`, FILE_SCOPE);
  return true;
}

export function parsePrdSource(markdown: string): { url: string; title: string; text: string } {
  const lines = markdown.split(/\r?\n/);
  let url = "";
  let title = "";
  let index = 0;
  if (lines[0]?.startsWith("URL: ")) {
    url = lines[0].slice(5).trim();
    index = 1;
  }
  if (lines[index]?.startsWith("Title: ")) {
    title = lines[index].slice(7).trim();
    index += 1;
  }
  if (lines[index] === "") index += 1;
  return { url, title, text: lines.slice(index).join("\n").trim() };
}

async function fillPassageTexts(files: Pick<PrdFiles, "read">, rows: PrdRow[]): Promise<void> {
  const cache = new Map<string, string>();
  for (const row of rows) {
    for (const passage of row.passages) {
      if (passage.text.trim() !== "" || passage.path === "" || !SECTION_PATH.test(passage.path)) continue;
      let markdown = cache.get(passage.path);
      if (markdown === undefined) {
        markdown = (await files.read(passage.path, FILE_SCOPE)) ?? "";
        cache.set(passage.path, markdown);
      }
      passage.text = passageBody(markdown, row.id);
    }
  }
}

async function splitLegacySources(files: PrdFiles): Promise<void> {
  for (const entry of await files.list(SOURCE_PREFIX, FILE_SCOPE)) {
    if (SOURCE_PATH.exec(entry.path) === null) continue;
    const markdown = (await files.read(entry.path, FILE_SCOPE)) ?? "";
    const parsed = parsePrdSource(markdown);
    if (parsed.url === "" || parsed.text === "") continue;
    await writePrdPage(files, parsed.url, parsed.title, parsed.text);
    await files.remove(entry.path, FILE_SCOPE);
  }
}

async function writePrdPage(files: PrdFiles, url: string, title: string, text: string): Promise<void> {
  const token = wikiToken(url);
  if (token === undefined) return;
  const prefix = `${PAGE_PREFIX}${token}/`;
  const sections = splitPage(text);
  const keep = new Set<string>();
  const indexPath = `${prefix}index.md`;
  keep.add(indexPath);
  const lines = [`URL: ${url}`, `Title: ${title}`, "", "# Mục lục trang", ""];
  sections.forEach((section, index) => {
    const order = String(index + 1).padStart(2, "0");
    lines.push(`## ${order}. ${section.heading}`);
    for (const lang of ["zh", "en"] as const) {
      const body = lang === "zh" ? section.zh : section.en;
      if (body.trim() === "") continue;
      const path = `${prefix}${lang}/${order}.md`;
      keep.add(path);
      lines.push(`- ${lang}: ${path}`);
    }
    lines.push("");
  });
  for (const section of sections) {
    const order = String(sections.indexOf(section) + 1).padStart(2, "0");
    if (section.zh.trim() !== "") {
      await files.write(`${prefix}zh/${order}.md`, renderPageSection(title, url, "zh", section.heading, section.zh), FILE_SCOPE);
    }
    if (section.en.trim() !== "") {
      await files.write(`${prefix}en/${order}.md`, renderPageSection(title, url, "en", section.heading, section.en), FILE_SCOPE);
    }
  }
  await files.write(indexPath, `${lines.join("\n").trim()}\n`, FILE_SCOPE);
  for (const entry of await files.list(prefix, FILE_SCOPE)) {
    if (!keep.has(entry.path)) await files.remove(entry.path, FILE_SCOPE);
  }
}

function sectionLabel(path: string, markdown: string): string {
  const lang = path.includes("/zh/") ? "zh" : "en";
  const heading = /^#\s+(.+)$/m.exec(markdown)?.[1]?.trim() ?? path;
  return `${lang} · ${heading}`;
}

function pageLabel(path: string, markdown: string): string {
  if (PAGE_INDEX.test(path)) {
    const parsed = parsePrdSource(markdown);
    return parsed.title !== "" ? `${parsed.title} · mục lục` : "Mục lục trang";
  }
  const lang = path.includes("/zh/") ? "zh" : "en";
  const heading = /^#\s+(.+)$/m.exec(markdown)?.[1]?.trim() ?? path;
  return `trang ${lang} · ${heading}`;
}

function idRank(id: string): number {
  const match = /\d+/.exec(id);
  return match === null ? 0 : Number(match[0]);
}
