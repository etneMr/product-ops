import type { IncomingMessage } from "../../contracts";
import { foldMention, nameNeedles } from "../../mention";
import type { PrdAnswer, PrdPassageHit, PrdService } from "../../prd-service";
import { foldAccents } from "../../signal-features";
import { BranchUnavailable, type Branch, type Finding } from "../branch";
import { redactSecrets, stripRich } from "../redact";

export type PrdRowLite = { id: string; requirement: string; keywords: string; source: string; status: string; link: string; excerpt: string; note?: string };
export type PrdDeps = {
  loadRows: () => Promise<PrdRowLite[]>;
  /**
   * Catalog name of a project. When given, only rows that name the incident's project count (same rule as the atlas map),
   * and an unresolved or unknown project yields no PRD evidence instead of a keyword guess.
   */
  projectName?: (project: string) => Promise<string | undefined>;
  /** Asked first for a project it holds PRDs for. The saved rows answer when it cannot. */
  service?: PrdService;
};

const MAX_ROWS = 3;
const CAP = 1_500;
const SERVICE_CAP = 3_000;
const PASSAGE_CAP = 1_200;
const RELATED_CAP = 400;
const LIVE: Record<string, string> = { on_production: "yes", not_on_production: "NOT YET" };
const UNRESOLVED = new Set(["newer_unconfirmed", "conflict_unresolved"]);

function terms(keywords: string): string[] {
  return keywords.split(/[,;|\n]/).map((t) => foldAccents(t.trim().toLowerCase())).filter((t) => t.length >= 3);
}

/** Words of the thread. Links go: their paths can carry access tokens, and the meegle branch reads linked tickets. */
function threadQuery(messages: readonly IncomingMessage[]): string {
  const text = messages.filter((m) => !m.deleted).map((m) => m.content).join("\n");
  return redactSecrets(stripRich(text)).replace(/\[(?:link: [^\]]*|image|table removed|redacted: [^\]]*)\]/g, " ").replace(/\s+/g, " ").trim();
}

function passage(item: PrdPassageHit): string {
  const related = item.matched_by.includes("related");
  return [
    `[${item.source_type} ${item.release ?? "release unknown"}] ${[item.source_title, ...item.heading_path].join(" / ")}`,
    `on production: ${LIVE[item.deployment_status] ?? "unknown"}${item.warnings.length ? `; warnings: ${item.warnings.join(", ")}` : ""}`,
    ...(item.superseded ? ["SUPERSEDED, not current"] : []),
    ...(item.relation_note ? [item.relation_note] : []),
    ...item.superseded_rules.map((rule) => `replaced, no longer holds as written: ${rule}`),
    ...item.planned_rules.map((rule) => `will be replaced, the change is not on production yet: ${rule}`),
    item.original_text.slice(0, related ? RELATED_CAP : PASSAGE_CAP),
  ].join("\n");
}

/** One finding per result. Text is quoted as the service returned it; its doubts are written above the quote. */
function serviceFindings(answer: PrdAnswer, project: string): Finding[] {
  const weak = answer.warnings.includes("low_confidence");
  return answer.groups.slice(0, weak ? 1 : MAX_ROWS).map((group) => {
    const lead = group.items.find((i) => !i.matched_by.includes("related")) ?? group.items[0]!;
    const unresolved = UNRESOLVED.has(group.group_status);
    return {
      source: `prd:${lead.source_title}`,
      excerpt: [
        ...(weak ? ["low_confidence: weak match, this passage may not be about the reported problem"] : []),
        ...(answer.warnings.includes("degraded") ? ["degraded: matched by words only"] : []),
        ...(unresolved ? [`UNRESOLVED (${group.group_status}): these sources differ and nobody has settled which applies`] : []),
        ...[lead, ...group.items.filter((i) => i !== lead)].map(passage),
      ].join("\n").slice(0, SERVICE_CAP),
      reference: lead.url,
      provenance: `PRD service search in project ${project}, section ${lead.section_id}, last synced ${lead.last_synced_at ?? "unknown"}; original text matched to the thread without a model`,
      freshness: group.items.some((i) => i.warnings.includes("stale")) ? ("stale" as const) : ("cached" as const),
      status: unresolved ? ("conflict" as const) : ("success" as const),
    };
  });
}

/**
 * PRD passages about the thread: from the PRD service when it holds the project's PRDs, otherwise saved rows whose
 * keywords appear in the thread. Nothing is rewritten.
 */
export function prdBranch(deps: PrdDeps): Branch {
  return {
    id: "prd",
    async run({ messages, project, signal }): Promise<Finding[]> {
      let rowsOf = async () => deps.loadRows();
      let down: string | undefined;
      if (deps.projectName) {
        const name = project ? await deps.projectName(project) : undefined;
        if (!name) return [];
        const key = deps.service?.projectKey(name);
        if (deps.service && key) {
          const query = threadQuery(messages);
          if (query === "") return [];
          try {
            return serviceFindings(await deps.service.search(query, key, signal), key);
          } catch (error) {
            down = `PRD service: ${error instanceof Error ? error.message : "no answer"}`;
          }
        }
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
      if (down && scored.length === 0) throw new BranchUnavailable(`${down}; the saved PRD digest has no match either`);
      return scored.map(({ row, hits }) => ({
        source: `prd:${row.source || row.id}`,
        excerpt: [`${row.id}: ${row.requirement}`, `status: ${row.status}`, row.excerpt].filter(Boolean).join("\n").slice(0, CAP),
        reference: row.link || undefined,
        provenance: `${down ? `${down}, so this is the older copy: ` : ""}saved PRD digest row ${row.id}, names project ${project ?? "(none)"} and matched ${hits} keyword(s) from the thread; saved text, not re-read from the source`,
        freshness: "cached" as const,
        status: "success" as const,
      }));
    },
  };
}
