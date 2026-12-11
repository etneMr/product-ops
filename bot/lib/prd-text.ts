import { foldMention } from "./mention";

export type PrdLang = "src" | "zh" | "en";

export type PrdPassage = {
  lang: PrdLang;
  text: string;
  path: string;
};

export type PrdRow = {
  id: string;
  requirement: string;
  keywords: string;
  source: string;
  status: string;
  note: string;
  link: string;
  section: string;
  passages: PrdPassage[];
  excerpt: string;
};

export type PrdDigest = {
  sources: string[];
  rows: PrdRow[];
};

export type PrdEdit = {
  source: string;
  kind: "add" | "edit" | "drop";
  id: string;
  section: string;
  lines: string[];
};

export type PrdDocument = {
  source: string;
  link: string;
  sections: { section: string; rows: PrdRow[] }[];
};

const FALLBACK_SECTION = "Chưa chia mục";

export function parsePrdDigest(markdown: string): PrdDigest {
  const digest = isFlatTable(markdown) ? parseFlat(markdown) : parseOutline(markdown);
  for (const row of digest.rows) {
    if (row.section.trim() === "") row.section = FALLBACK_SECTION;
    if (row.passages.length === 0 && row.excerpt.trim() !== "") {
      row.passages = [{ lang: "src", text: row.excerpt.trim(), path: "" }];
    }
    collapseSource(row);
    row.excerpt = "";
  }
  return digest;
}

/** Một tài liệu: link nếu có, không thì tên. */
export function prdDocumentKey(row: Pick<PrdRow, "link" | "source">): string {
  const link = row.link.trim();
  if (link !== "") return `link\n${link}`;
  return `title\n${row.source.trim()}`;
}

/**
 * Gộp các tài liệu có trong `incoming` vào `existing`.
 * Tài liệu không có trong `incoming` được giữ. Id `R` + số còn trống được giữ.
 * Id trùng một thẻ đang giữ, hoặc không phải dạng đó, được đánh số tiếp.
 */
export function mergePrdDigest(existing: PrdDigest, incoming: PrdDigest): PrdDigest {
  const incomingKeys = new Set(incoming.rows.map(prdDocumentKey));
  const kept = existing.rows.filter((row) => !incomingKeys.has(prdDocumentKey(row)));
  const used = new Set(kept.map((row) => foldMention(row.id)));
  let next = maxRequirementNumber([...kept, ...incoming.rows]) + 1;
  const added: PrdRow[] = [];
  for (const row of incoming.rows) {
    const token = foldMention(row.id);
    if (/^r\d+$/.test(token) && !used.has(token)) {
      used.add(token);
      added.push(row);
      continue;
    }
    while (used.has(`r${next}`)) next += 1;
    const id = `R${next}`;
    next += 1;
    used.add(foldMention(id));
    added.push({ ...row, id });
  }
  const rows = [...kept, ...added];
  const sources: string[] = [];
  for (const row of rows) {
    if (row.link !== "" && !sources.includes(row.link)) sources.push(row.link);
  }
  return { sources, rows };
}

export function summarizeMergedPut(merged: PrdDigest, incoming: PrdDigest): string {
  const keys = new Set(incoming.rows.map(prdDocumentKey));
  const rows = merged.rows.filter((row) => keys.has(prdDocumentKey(row)));
  const names = [...new Set(rows.map((row) => row.source.trim() || row.link))];
  const label = names.length <= 3 ? names.join(", ") : `${names.slice(0, 3).join(", ")}, và ${names.length - 3} tài liệu khác`;
  return `Đã ghi ${rows.length} thẻ của ${names.length} tài liệu (${label}). Mục lục còn ${merged.rows.length} thẻ.`;
}

/** Các thẻ của một tài liệu. `query` là URL hoặc tên. Nhiều tên khớp thì trả các lựa chọn. */
export function selectPrdDocument(rows: readonly PrdRow[], query: string): PrdRow[] | { choices: string[] } {
  const q = query.trim();
  if (q === "") return [];
  const byLink = rows.filter((row) => sameDocumentLink(row.link, q));
  if (byLink.length > 0) return byLink;
  const matched = matchPrdDocument(rows, q);
  if (matched === undefined) return [];
  if ("choices" in matched) return matched;
  return rows.filter((row) => row.source === matched.source);
}

function maxRequirementNumber(rows: readonly PrdRow[]): number {
  let max = 0;
  for (const row of rows) {
    const match = /^R(\d+)$/i.exec(row.id.trim());
    if (match?.[1] !== undefined) max = Math.max(max, Number(match[1]));
  }
  return max;
}

function sameDocumentLink(left: string, right: string): boolean {
  if (left !== "" && left === right) return true;
  const a = wikiToken(left);
  const b = wikiToken(right);
  return a !== undefined && a === b;
}

export function prdDocuments(rows: readonly PrdRow[]): PrdDocument[] {
  const documents: PrdDocument[] = [];
  for (const row of rows) {
    let document = documents[documents.length - 1];
    if (document === undefined || document.source !== row.source) {
      document = { source: row.source, link: row.link, sections: [] };
      documents.push(document);
    }
    if (document.link === "" && row.link !== "") document.link = row.link;
    let section = document.sections[document.sections.length - 1];
    if (section === undefined || section.section !== row.section) {
      section = { section: row.section, rows: [] };
      document.sections.push(section);
    }
    section.rows.push(row);
  }
  return documents;
}

export function assignPassagePaths(digest: PrdDigest): void {
  const orders = new Map<string, Map<string, number>>();
  for (const row of digest.rows) {
    const doc = prdDocKey(row.link, row.source);
    let sections = orders.get(doc);
    if (sections === undefined) {
      sections = new Map();
      orders.set(doc, sections);
    }
    if (!sections.has(row.section)) sections.set(row.section, sections.size + 1);
    const order = sections.get(row.section) ?? 1;
    for (const passage of row.passages) {
      passage.path = passage.text.trim() === "" ? "" : passagePath(doc, order);
    }
  }
}

export function prdDocKey(link: string, source: string): string {
  const token = wikiToken(link);
  if (token !== undefined) return token;
  let hash = 2166136261;
  for (const char of source) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return `d${(hash >>> 0).toString(36)}`;
}

export function passagePath(doc: string, order: number): string {
  return `prd/docs/${doc}/src/${String(order).padStart(2, "0")}.md`;
}

export function findPrdRow(rows: readonly PrdRow[], id: string): PrdRow | undefined {
  const token = foldMention(id);
  if (token === "") return undefined;
  return rows.find((row) => foldMention(row.id) === token);
}

export function omitPrdRow(digest: PrdDigest, id: string): PrdDigest | undefined {
  const token = foldMention(id);
  if (token === "") return undefined;
  const rows = digest.rows.filter((row) => foldMention(row.id) !== token);
  if (rows.length === digest.rows.length) return undefined;
  return keepUsedSources(digest, rows);
}

export function matchPrdDocument(rows: readonly PrdRow[], query: string): { source: string } | { choices: string[] } | undefined {
  const q = query.trim();
  if (q === "" || q === "__none__") return undefined;
  const names = [...new Set(rows.map((row) => row.source))].filter((name) => name !== "");
  const exact = names.find((name) => name === q);
  if (exact !== undefined) return { source: exact };
  const folded = foldSearch(q);
  const same = names.filter((name) => foldSearch(name) === folded);
  if (same.length === 1) return { source: same[0] ?? "" };
  const partial = names.filter((name) => foldSearch(name).includes(folded));
  if (partial.length === 1) return { source: partial[0] ?? "" };
  if (partial.length > 1) return { choices: partial.slice(0, 8) };
  return undefined;
}

export function omitPrdDocument(digest: PrdDigest, sourceName: string): PrdDigest | undefined {
  const name = sourceName === "__none__" ? "" : sourceName;
  const rows = digest.rows.filter((row) => row.source !== name);
  if (rows.length === digest.rows.length) return undefined;
  return keepUsedSources(digest, rows);
}

export function omitPrdPage(digest: PrdDigest, page: { token?: string; title: string }): PrdDigest | undefined {
  const rows = digest.rows.filter((row) => {
    if (page.token !== undefined && wikiToken(row.link) === page.token) return false;
    if (page.title !== "" && row.source === page.title) return false;
    return true;
  });
  if (rows.length === digest.rows.length) return undefined;
  return keepUsedSources(digest, rows);
}

function keepUsedSources(digest: PrdDigest, rows: PrdRow[]): PrdDigest {
  const used = new Set(rows.map((row) => row.link).filter((link) => link !== ""));
  return {
    sources: digest.sources.filter((source) => used.has(source)),
    rows,
  };
}

export function renderPrdDigest(digest: PrdDigest): string {
  return renderOutline(digest, true);
}

export function renderPrdOutline(digest: PrdDigest): string {
  return renderOutline(digest, false);
}

export function renderPrdChanges(edits: readonly PrdEdit[], digest: PrdDigest): string {
  if (edits.length === 0) {
    const pending = digest.rows.length > 0 && digest.rows.every((row) => row.section === FALLBACK_SECTION);
    const note = pending
      ? "Chưa có thay đổi nội dung. Tên mục sẽ hiện khi PRD được cập nhật lại từ trang có heading."
      : "Chưa có thay đổi nội dung so với bản đã lưu.";
    return `# Thay đổi PRD\n\n${note}\n`;
  }
  const documents = new Map<string, PrdEdit[]>();
  for (const edit of edits) {
    const list = documents.get(edit.source) ?? [];
    list.push(edit);
    documents.set(edit.source, list);
  }
  const blocks = ["# Thay đổi PRD", "", "So với lần lưu trước.", ""];
  for (const [source, list] of documents) {
    blocks.push(`## ${source || "Không ghi nguồn"}`, "");
    for (const kind of ["add", "edit", "drop"] as const) {
      const group = list.filter((edit) => edit.kind === kind);
      if (group.length === 0) continue;
      blocks.push(`### ${kind === "add" ? "Thêm" : kind === "edit" ? "Sửa" : "Bỏ"}`, "");
      for (const edit of group) {
        blocks.push(`- **${edit.id}** · mục «${edit.section}»`);
        for (const line of edit.lines) blocks.push(`  - ${line}`);
      }
      blocks.push("");
    }
  }
  return `${blocks.join("\n").trim()}\n`;
}

export function diffPrdDigest(prev: PrdDigest, next: PrdDigest): PrdEdit[] {
  const before = new Map(prev.rows.map((row) => [foldMention(row.id), row]));
  const after = new Map(next.rows.map((row) => [foldMention(row.id), row]));
  const edits: PrdEdit[] = [];
  for (const row of next.rows) {
    const old = before.get(foldMention(row.id));
    if (old === undefined) {
      edits.push({
        source: row.source,
        kind: "add",
        id: row.id,
        section: row.section,
        lines: [`Yêu cầu: ${clip(row.requirement, 180)}`],
      });
      continue;
    }
    const lines: string[] = [];
    if (old.requirement !== row.requirement) {
      lines.push(`Yêu cầu: «${clip(old.requirement, 120)}» → «${clip(row.requirement, 120)}»`);
    }
    if (old.keywords !== row.keywords) {
      lines.push(`Từ khóa: «${clip(old.keywords, 120)}» → «${clip(row.keywords, 120)}»`);
    }
    if (old.status !== row.status) lines.push(`Trạng thái: «${old.status || "trống"}» → «${row.status || "trống"}»`);
    if (old.note !== row.note) lines.push(`Ghi chú: «${clip(old.note, 120)}» → «${clip(row.note, 120)}»`);
    if (old.section !== row.section) lines.push(`Mục: «${old.section}» → «${row.section}»`);
    if (sourceText(old) !== sourceText(row)) lines.push("Nguyên văn đổi.");
    if (lines.length > 0) edits.push({ source: row.source, kind: "edit", id: row.id, section: row.section, lines });
  }
  for (const row of prev.rows) {
    if (after.has(foldMention(row.id))) continue;
    edits.push({
      source: row.source,
      kind: "drop",
      id: row.id,
      section: row.section,
      lines: [`Yêu cầu: ${clip(row.requirement, 180)}`],
    });
  }
  return edits;
}

export function renderPrdSection(rows: readonly PrdRow[]): string {
  const first = rows[0];
  if (first === undefined) return "";
  const blocks = rows.map((row) => `## ${row.id}\n\n${sourceText(row)}`);
  return [`# ${first.section}`, "", `- Tài liệu: ${first.source}`, `- Link: ${first.link}`, "", blocks.join("\n\n"), ""].join("\n");
}

export function passageBody(markdown: string, id: string): string {
  const lines = markdown.split(/\r?\n/);
  const buf: string[] = [];
  let on = false;
  for (const line of lines) {
    const heading = /^##\s+(\S+)/.exec(line.trim());
    if (heading?.[1] !== undefined) {
      if (on) break;
      on = foldMention(heading[1]) === foldMention(id);
      continue;
    }
    if (on) buf.push(line);
  }
  return buf.join("\n").trim();
}

export function prdItemPath(id: string): string | undefined {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(id)) return undefined;
  return `prd/items/${id}.md`;
}

export function renderPrdAnswer(row: PrdRow, picked?: { excerpt: string }): string {
  const body = picked !== undefined && picked.excerpt.trim() !== "" ? picked.excerpt : sourceText(row);
  return [
    `# ${row.source}`,
    "",
    `- Tài liệu: ${row.source}`,
    `- Mục: ${row.section}`,
    `- Trạng thái: ${row.status}`,
    `- Từ khóa: ${row.keywords}`,
    `- Link: ${row.link}`,
    "",
    "## Yêu cầu",
    "",
    row.requirement,
    "",
    "## Ghi chú",
    "",
    row.note,
    "",
    "## Dẫn chứng",
    "",
    body.trim() === "" ? "Chưa lưu nguyên văn." : clip(body, 2200),
    "",
  ].join("\n");
}

export function renderPrdItem(row: PrdRow): string {
  const path = prdItemPath(row.id) ?? "";
  const links = row.passages
    .filter((passage) => passage.path !== "")
    .map((passage) => `- Nguyên văn: ${passage.path}`);
  return [
    `# ${row.id}`,
    "",
    `- File: ${path}`,
    `- Tài liệu: ${row.source}`,
    `- Mục: ${row.section}`,
    `- Trạng thái: ${row.status}`,
    `- Từ khóa: ${row.keywords}`,
    `- Link: ${row.link}`,
    "",
    "## Yêu cầu",
    "",
    row.requirement,
    "",
    "## Ghi chú",
    "",
    row.note,
    "",
    "## Nguyên văn",
    "",
    links.length === 0 ? "Chưa lưu nguyên văn." : links.join("\n"),
    "",
  ].join("\n");
}

export function renderPrdIndex(digest: PrdDigest): string {
  const documents = prdDocuments(digest.rows);
  const lines = ["# Mục lục PRD", "", `${digest.rows.length} yêu cầu, ${documents.length} tài liệu.`, ""];
  for (const document of documents) {
    lines.push(`## ${document.source || "Không ghi nguồn"}`, "");
    if (document.link !== "") lines.push(`- Link: ${document.link}`, "");
    for (const section of document.sections) {
      lines.push(`### ${section.section}`, "");
      for (const row of section.rows) {
        lines.push(`- **${row.id}** — ${clip(row.requirement, 160)}`);
        if (row.keywords.trim() !== "") lines.push(`  - Từ khóa: ${clip(row.keywords, 200)}`);
        for (const passage of row.passages) {
          if (passage.path !== "") lines.push(`  - Nguyên văn: ${passage.path}`);
        }
        const item = prdItemPath(row.id);
        if (item !== undefined) lines.push(`  - Thẻ: ${item}`);
      }
      lines.push("");
    }
  }
  return `${lines.join("\n").trim()}\n`;
}

export type PageSection = {
  heading: string;
  text: string;
};

export function splitPage(text: string): PageSection[] {
  const chunks: { heading: string; lines: string[] }[] = [];
  let current = { heading: "Toàn trang", lines: [] as string[] };
  for (const line of text.split(/\r?\n/)) {
    const heading = /^(#{1,4})\s+(.+)$/.exec(line.trim());
    if (heading?.[2] !== undefined) {
      if (current.lines.some((item) => item.trim() !== "") || chunks.length > 0) chunks.push(current);
      current = { heading: heading[2].trim(), lines: [] };
      continue;
    }
    current.lines.push(line);
  }
  chunks.push(current);
  return chunks
    .map((chunk) => ({ heading: chunk.heading, text: chunk.lines.join("\n").trim() }))
    .filter((section) => section.text !== "");
}

const QUESTION_WORDS = new Set(["đieu", "dieu", "kien", "chay", "xuat", "hien", "nao", "gi", "luc", "dau", "sao", "condition", "show"]);

const SEARCH_STOP = new Set([
  "cua",
  "va",
  "la",
  "cho",
  "voi",
  "trong",
  "khi",
  "mot",
  "cac",
  "nay",
  "the",
  "and",
  "for",
  "with",
  "no",
  "to",
  "thi",
  "duoc",
  "se",
  "roi",
]);

const SYNONYMS: Record<string, readonly string[]> = {
  welcome: ["welcome", "chao", "欢迎"],
  invitation: ["invitation", "邀请"],
  chao: ["chao", "welcome", "欢迎"],
};

export type PrdMatch = {
  row: PrdRow;
  excerpt: string;
  saved: boolean;
};

export function searchPrdRows(
  rows: readonly PrdRow[],
  query: string,
  limit = 4,
): { total: number; matches: PrdMatch[] } {
  const tokens = contentTokens(query);
  if (tokens.length === 0 || rows.length === 0) return { total: 0, matches: [] };
  const docs = rows.map((row) => ({
    row,
    haystack: foldSearch([row.keywords, row.requirement, row.section, sourceText(row)].join("\n")),
  }));
  const idf = new Map(tokens.map((token) => [token, Math.log((docs.length + 1) / (documentFrequency(docs, token) + 1)) + 1]));
  const ranked = docs
    .map((doc) => ({
      ...doc,
      score: scoreDoc(doc.haystack, tokens, idf),
    }))
    .filter((doc) => doc.score > 0)
    .sort((a, b) => b.score - a.score || idNumber(a.row.id) - idNumber(b.row.id));
  return {
    total: ranked.length,
    matches: ranked.slice(0, limit).map((doc) => ({
      row: doc.row,
      excerpt: bestPassage(doc.row, query),
      saved: sourceText(doc.row) !== "",
    })),
  };
}

export function wikiToken(url: string): string | undefined {
  try {
    const parts = new URL(url).pathname.split("/").filter((part) => part !== "");
    const token = parts[parts.length - 1] ?? "";
    return /^[A-Za-z0-9]{8,80}$/.test(token) ? token : undefined;
  } catch {
    return undefined;
  }
}

export function sourceExcerpt(text: string, query: string, maxChars = 2200): string {
  if (text.trim() === "") return "";
  const tokens = contentTokens(query);
  const lines = text.split(/\r?\n/);
  const hits = lines
    .map((line, index) => ({ index, score: lineScore(line, tokens) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index);
  if (hits.length === 0) return "";
  const picked = new Set<number>();
  for (const hit of hits.slice(0, 3)) {
    for (let index = Math.max(0, hit.index - 2); index <= Math.min(lines.length - 1, hit.index + 2); index += 1) {
      picked.add(index);
    }
  }
  const ordered = [...picked].sort((a, b) => a - b);
  const chunks: string[] = [];
  let current: string[] = [];
  let previous = -2;
  for (const index of ordered) {
    if (index > previous + 1 && current.length > 0) {
      chunks.push(current.join("\n"));
      current = [];
    }
    current.push(lines[index] ?? "");
    previous = index;
  }
  if (current.length > 0) chunks.push(current.join("\n"));
  let excerpt = chunks.join("\n\n").trim();
  if (excerpt.length > maxChars) excerpt = excerpt.slice(0, maxChars).trim();
  return excerpt;
}

function renderOutline(digest: PrdDigest, withBody: boolean): string {
  if (digest.rows.length === 0) return "";
  const blocks: string[] = [];
  for (const document of prdDocuments(digest.rows)) {
    if (document.link !== "") blocks.push(`Source: ${document.link}`, "");
    blocks.push(`# ${document.source || "Không ghi nguồn"}`, "");
    for (const section of document.sections) {
      blocks.push(`## ${section.section}`, "");
      for (const row of section.rows) {
        blocks.push(
          `### ${row.id}`,
          `- Trạng thái: ${row.status}`,
          `- Yêu cầu: ${row.requirement}`,
          `- Từ khóa: ${row.keywords}`,
          `- Ghi chú: ${row.note}`,
        );
        const passage = row.passages.find((item) => item.text.trim() !== "" || item.path !== "");
        if (passage !== undefined) {
          if (withBody && passage.text.trim() !== "") blocks.push("", "#### nguồn", "", fenceBody(passage.text));
          else if (passage.path !== "") blocks.push(`- Nguyên văn: ${passage.path}`);
        }
        blocks.push("");
      }
    }
  }
  return `${blocks.join("\n").trim()}\n`;
}

function parseFlat(markdown: string): PrdDigest {
  const sources: string[] = [];
  const rows: PrdRow[] = [];
  let header: string[] | undefined;
  for (const line of markdown.split(/\r?\n/)) {
    const source = /^Source:\s*(\S+)/.exec(line.trim());
    if (source?.[1] !== undefined) {
      sources.push(source[1]);
      continue;
    }
    if (!line.trim().startsWith("|")) continue;
    const cells = splitRow(line);
    if (cells.length === 0) continue;
    if (header === undefined) {
      if (foldMention(cells[0] ?? "") !== "id") continue;
      header = cells;
      continue;
    }
    if (cells.every((cell) => /^:?-+:?$/.test(cell))) continue;
    const id = cells[0] ?? "";
    if (id === "") continue;
    rows.push(emptyRow(id, cells[1] ?? "", cells[2] ?? "", cells[3] ?? "", cells[4] ?? "", cells[5] ?? ""));
  }
  const excerpts = parseExcerpts(markdown);
  for (const row of rows) row.excerpt = excerpts.get(foldMention(row.id)) ?? "";
  if (sources.length === 0) {
    for (const row of rows) {
      if (row.link !== "" && !sources.includes(row.link)) sources.push(row.link);
    }
  }
  return { sources, rows };
}

function parseOutline(markdown: string): PrdDigest {
  const sources: string[] = [];
  const rows: PrdRow[] = [];
  let pendingUrl = "";
  let title = "";
  let section = FALLBACK_SECTION;
  let row: PrdRow | undefined;
  let lang: PrdLang | undefined;
  let buf: string[] = [];

  const flushLang = () => {
    if (row === undefined || lang === undefined) {
      buf = [];
      lang = undefined;
      return;
    }
    const text = unfence(buf.join("\n"));
    if (text !== "") {
      const found = row.passages.find((passage) => passage.lang === lang);
      if (found === undefined) row.passages.push({ lang, text, path: "" });
      else found.text = found.text === "" ? text : `${found.text}\n\n${text}`;
    }
    buf = [];
    lang = undefined;
  };
  const flushRow = () => {
    flushLang();
    if (row === undefined) return;
    if (row.link === "" && pendingUrl !== "") row.link = pendingUrl;
    if (row.source === "") row.source = title;
    rows.push(row);
    row = undefined;
  };

  for (const line of markdown.split(/\r?\n/)) {
    const trimmed = line.trim();
    const structural = trimmed !== "" && !/^\s/.test(line);
    if (structural && (trimmed === "# Thay đổi" || trimmed === "# Thay đổi PRD")) {
      flushRow();
      break;
    }
    if (structural && lang !== undefined && /^(#{1,3}\s|Source:\s)/.test(trimmed)) flushLang();
    const source = /^Source:\s*(\S+)/.exec(trimmed);
    if (structural && source?.[1] !== undefined) {
      flushRow();
      pendingUrl = source[1];
      if (!sources.includes(pendingUrl)) sources.push(pendingUrl);
      continue;
    }
    const h1 = /^#\s+(.+)$/.exec(trimmed);
    if (structural && h1?.[1] !== undefined) {
      flushRow();
      title = h1[1].trim();
      section = FALLBACK_SECTION;
      continue;
    }
    const h2 = /^##\s+(.+)$/.exec(trimmed);
    if (structural && h2?.[1] !== undefined) {
      flushRow();
      section = h2[1].trim();
      continue;
    }
    const h3 = /^###\s+(\S+)/.exec(trimmed);
    if (structural && h3?.[1] !== undefined) {
      flushRow();
      row = emptyRow(h3[1], "", title, "", "", pendingUrl);
      row.section = section;
      continue;
    }
    const h4 = /^####\s+(zh|en|nguồn|src)\s*$/.exec(trimmed);
    if (structural && h4?.[1] !== undefined) {
      flushLang();
      lang = passageLang(h4[1]);
      continue;
    }
    if (lang !== undefined) {
      buf.push(line);
      continue;
    }
    if (row === undefined) continue;
    const field = /^(?:[-*]\s*)?(Trạng thái|Yêu cầu|Từ khóa|Ghi chú)\s*:\s*(.*)$/.exec(trimmed);
    if (field?.[1] === "Trạng thái") row.status = field[2] ?? "";
    else if (field?.[1] === "Yêu cầu") row.requirement = field[2] ?? "";
    else if (field?.[1] === "Từ khóa") row.keywords = field[2] ?? "";
    else if (field?.[1] === "Ghi chú") row.note = field[2] ?? "";
    const link = /^(?:[-*]\s*)?(zh|en|nguồn|src)\s*:\s*(\S+)\s*$/.exec(trimmed);
    const named = /^(?:[-*]\s*)?Nguyên văn\s*:\s*(\S+)\s*$/.exec(trimmed);
    const linked =
      link?.[1] !== undefined && link[2] !== undefined
        ? { lang: passageLang(link[1]), path: link[2] }
        : named?.[1] !== undefined
          ? { lang: "src" as const, path: named[1] }
          : undefined;
    if (linked !== undefined) {
      const found = row.passages.find((passage) => passage.lang === linked.lang);
      if (found === undefined) row.passages.push({ lang: linked.lang, text: "", path: linked.path });
      else found.path = linked.path;
    }
  }
  flushRow();
  return { sources, rows };
}

function emptyRow(id: string, requirement: string, source: string, status: string, note: string, link: string): PrdRow {
  return {
    id,
    requirement,
    keywords: "",
    source,
    status,
    note,
    link,
    section: FALLBACK_SECTION,
    passages: [],
    excerpt: "",
  };
}

function isFlatTable(markdown: string): boolean {
  return markdown.split(/\r?\n/).some((line) => {
    const cells = splitRow(line.trim());
    return foldMention(cells[0] ?? "") === "id" && line.trim().startsWith("|");
  });
}

function passageLang(value: string): PrdLang {
  if (value === "zh" || value === "en") return value;
  return "src";
}

function collapseSource(row: PrdRow): void {
  const rank = (lang: PrdLang) => (lang === "src" ? 0 : lang === "zh" ? 1 : 2);
  const ranked = [...row.passages].sort((a, b) => rank(a.lang) - rank(b.lang));
  const chosen = ranked.find((passage) => passage.text.trim() !== "" || passage.path !== "");
  if (chosen === undefined) {
    row.passages = [];
    return;
  }
  const same = ranked.filter((passage) => passage.lang === chosen.lang);
  const text = same
    .map((passage) => passage.text.trim())
    .filter((part) => part !== "")
    .join("\n\n");
  const path = same.find((passage) => passage.path !== "")?.path ?? "";
  row.passages = [{ lang: "src", text, path }];
}

function sourceText(row: PrdRow): string {
  return row.passages[0]?.text ?? "";
}

function fenceBody(text: string): string {
  return text
    .split(/\n/)
    .map((line) => (/^(#{1,6}\s|Source:\s)/.test(line) ? `  ${line}` : line))
    .join("\n");
}

function unfence(text: string): string {
  return text
    .split(/\n/)
    .map((line) => (/^  (#{1,6}\s|Source:\s)/.test(line) ? line.slice(2) : line))
    .join("\n")
    .trim();
}

function parseExcerpts(markdown: string): Map<string, string> {
  const excerpts = new Map<string, string[]>();
  let current: string | undefined;
  for (const line of markdown.split(/\r?\n/)) {
    const heading = /^##\s+(\S+)\s*$/.exec(line.trim());
    if (heading?.[1] !== undefined && /^[A-Za-z]/.test(heading[1])) {
      current = foldMention(heading[1]);
      excerpts.set(current, []);
      continue;
    }
    if (current !== undefined) excerpts.get(current)?.push(line);
  }
  const trimmed = new Map<string, string>();
  for (const [id, lines] of excerpts) {
    const text = lines.join("\n").trim();
    if (text !== "") trimmed.set(id, text);
  }
  return trimmed;
}

function bestPassage(row: PrdRow, query: string): string {
  return sourceExcerpt(sourceText(row), query);
}

function contentTokens(query: string): string[] {
  const tokens = searchTokens(query);
  const content = tokens.filter((token) => !QUESTION_WORDS.has(token));
  return content.length > 0 ? content : tokens;
}

function searchTokens(query: string): string[] {
  const tokens = foldSearch(query)
    .split(/[^\p{L}\p{N}]+/u)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2 && !SEARCH_STOP.has(token));
  return [...new Set(tokens)];
}

function documentFrequency(docs: readonly { haystack: string }[], token: string): number {
  const names = aliases(token);
  return docs.filter((doc) => names.some((name) => hasToken(doc.haystack, name))).length;
}

function scoreDoc(haystack: string, tokens: readonly string[], idf: ReadonlyMap<string, number>): number {
  return tokens.reduce((score, token) => {
    const hit = aliases(token).some((name) => hasToken(haystack, name));
    return score + (hit ? (idf.get(token) ?? 0) : 0);
  }, 0);
}

function lineScore(line: string, tokens: readonly string[]): number {
  const folded = foldSearch(line);
  const tokenScore = tokens.reduce((score, token) => {
    const hit = aliases(token).some((name) => hasToken(folded, name));
    return score + (hit ? 3 : 0);
  }, 0);
  const wantsWelcome = tokens.some((token) => token === "welcome" || token === "chao" || aliases(token).includes("chao"));
  const visitor = /访客打开/.test(line) || /欢迎消息/.test(line) || folded.includes("welcome message");
  return tokenScore + (wantsWelcome && visitor ? 8 : 0);
}

function aliases(token: string): readonly string[] {
  return SYNONYMS[token] ?? [token];
}

function hasToken(haystack: string, token: string): boolean {
  if (token === "") return false;
  if (/\p{Script=Han}/u.test(token)) return haystack.includes(token);
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:$|[^\\p{L}\\p{N}])`, "u").test(` ${haystack} `);
}

function idNumber(id: string): number {
  const match = /\d+/.exec(id);
  return match === null ? 0 : Number(match[0]);
}

function foldSearch(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function clip(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

function splitRow(line: string): string[] {
  const cells = line.split("|").map((cell) => cell.trim());
  if (cells[0] === "") cells.shift();
  if (cells[cells.length - 1] === "") cells.pop();
  return cells;
}
