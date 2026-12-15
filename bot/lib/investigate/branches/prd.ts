import type { Branch, Finding } from "../branch";
import { foldMention, nameNeedles } from "../../mention";
import { foldAccents } from "../../signal-features";

export type PrdRowLite = { id: string; requirement: string; keywords: string; source: string; status: string; link: string; excerpt: string; note?: string };
export type PrdDeps = {
  loadRows: () => Promise<PrdRowLite[]>;
  /**
   * Catalog name of a project. When given, only rows that name the incident's project count (same rule as the atlas map),
   * and an unresolved or unknown project yields no PRD evidence instead of a keyword guess.
   */
  projectName?: (project: string) => Promise<string | undefined>;
};

const MAX_ROWS = 3;
const CAP = 1_500;

function terms(keywords: string): string[] {
  return keywords.split(/[,;|\n]/).map((t) => foldAccents(t.trim().toLowerCase())).filter((t) => t.length >= 3);
}

/** Saved PRD rows whose keywords appear in the thread. Saved text only; nothing is fetched or rewritten. */
export function prdBranch(deps: PrdDeps): Branch {
  return {
    id: "prd",
    async run({ messages, project }): Promise<Finding[]> {
      let rowsOf = async () => deps.loadRows();
      if (deps.projectName) {
        const name = project ? await deps.projectName(project) : undefined;
        if (!name) return [];
        const needles = nameNeedles(name);
        rowsOf = async () =>
          (await deps.loadRows()).filter((row) => {
            const hay = foldMention(`${row.requirement} ${row.source} ${row.note ?? ""}`);
            return needles.some((n) => hay.includes(n));
          });
      }
      const body = foldAccents(messages.filter((m) => !m.deleted).map((m) => m.content).join("\n").toLowerCase());
      const rows = await rowsOf();
      const scored = rows
        .map((row) => ({ row, hits: terms(row.keywords).filter((t) => body.includes(t)).length }))
        .filter((x) => x.hits > 0)
        .sort((a, b) => b.hits - a.hits || a.row.id.localeCompare(b.row.id))
        .slice(0, MAX_ROWS);
      return scored.map(({ row, hits }) => ({
        source: `prd:${row.source || row.id}`,
        excerpt: [`${row.id}: ${row.requirement}`, `status: ${row.status}`, row.excerpt].filter(Boolean).join("\n").slice(0, CAP),
        reference: row.link || undefined,
        provenance: `saved PRD digest row ${row.id}, names project ${project ?? "(none)"} and matched ${hits} keyword(s) from the thread; saved text, not re-read from the source`,
        freshness: "cached" as const,
        status: "success" as const,
      }));
    },
  };
}
