import { foldMention } from "./mention";

export type PrdRow = {
  id: string;
  requirement: string;
  source: string;
  status: string;
  note: string;
  link: string;
};

export type PrdDigest = {
  sources: string[];
  rows: PrdRow[];
};

export function parsePrdDigest(markdown: string): PrdDigest {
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
    rows.push({
      id,
      requirement: cells[1] ?? "",
      source: cells[2] ?? "",
      status: cells[3] ?? "",
      note: cells[4] ?? "",
      link: cells[5] ?? "",
    });
  }
  return { sources, rows };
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
  const used = new Set(rows.map((row) => row.link).filter((link) => link !== ""));
  return {
    sources: digest.sources.filter((source) => used.has(source)),
    rows,
  };
}

export function renderPrdDigest(digest: PrdDigest): string {
  if (digest.rows.length === 0) return "";
  const sources = digest.sources.map((source) => `Source: ${source}`);
  const table = [
    "| ID | yêu cầu | nguồn | trạng thái | ghi chú | link |",
    "| --- | --- | --- | --- | --- | --- |",
    ...digest.rows.map(
      (row) =>
        `| ${cell(row.id)} | ${cell(row.requirement)} | ${cell(row.source)} | ${cell(row.status)} | ${cell(row.note)} | ${cell(row.link)} |`,
    ),
  ];
  return [...sources, "", ...table, ""].join("\n");
}

function cell(value: string): string {
  return value.replace(/\|/g, "/").replace(/\r?\n/g, " ").trim();
}

function splitRow(line: string): string[] {
  const cells = line.split("|").map((cell) => cell.trim());
  if (cells[0] === "") cells.shift();
  if (cells[cells.length - 1] === "") cells.pop();
  return cells;
}
