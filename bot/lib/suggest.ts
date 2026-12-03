import { foldMention } from "./mention";

export type SuggestItem = {
  kind: "project" | "prd";
  mention: string;
  label: string;
  detail: string;
};

type SuggestProject = {
  name: string;
  path: string;
  keywords: readonly string[];
  graph?: readonly string[];
};

type SuggestRow = {
  id: string;
  requirement: string;
};

const PROJECT_CAP = 6;
const TOTAL_CAP = 8;

export function suggestMentions(input: {
  query: string;
  projects: readonly SuggestProject[];
  rows: readonly SuggestRow[];
}): SuggestItem[] {
  const query = foldMention(input.query).slice(0, 80);
  const projects = input.projects
    .map((project) => ({
      score: scoreProject(project, query),
      item: {
        kind: "project" as const,
        mention: `@${project.name}`,
        label: project.name,
        detail: project.path,
      },
    }))
    .filter((row) => row.score > 0)
    .sort(byRank);
  const prds =
    query === ""
      ? []
      : input.rows
          .map((row) => ({
            score: scorePrd(row, query),
            item: {
              kind: "prd" as const,
              mention: `@${row.id}`,
              label: row.id,
              detail: clip(row.requirement),
            },
          }))
          .filter((row) => row.score > 0)
          .sort(byRank);
  const picked: SuggestItem[] = [];
  for (const row of projects) {
    if (picked.length >= PROJECT_CAP) break;
    picked.push(row.item);
  }
  for (const row of prds) {
    if (picked.length >= TOTAL_CAP) break;
    picked.push(row.item);
  }
  for (const row of projects.slice(PROJECT_CAP)) {
    if (picked.length >= TOTAL_CAP) break;
    picked.push(row.item);
  }
  return picked;
}

function scoreProject(project: SuggestProject, query: string): number {
  if (query === "") return 1;
  const name = foldMention(project.name);
  if (name.startsWith(query)) return 100;
  if (name.includes(query)) return 80;
  const labels = [...project.keywords, ...(project.graph ?? [])];
  if (labels.some((keyword) => foldMention(keyword).startsWith(query))) return 70;
  if (labels.some((keyword) => foldMention(keyword).includes(query))) return 50;
  const base = foldMention(project.path.split(/[/\\]/).pop() ?? "");
  if (base.includes(query)) return 40;
  return 0;
}

function scorePrd(row: SuggestRow, query: string): number {
  const id = foldMention(row.id);
  if (id.startsWith(query)) return 90;
  if (foldMention(row.requirement).includes(query)) return 30;
  return 0;
}

function byRank(a: { score: number; item: SuggestItem }, b: { score: number; item: SuggestItem }): number {
  if (b.score !== a.score) return b.score - a.score;
  return a.item.label.localeCompare(b.item.label);
}

function clip(value: string): string {
  const text = value.trim();
  if (text.length <= 90) return text;
  return `${text.slice(0, 89)}…`;
}
