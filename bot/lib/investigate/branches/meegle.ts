import type { Branch, Finding } from "../branch";
import { BranchUnavailable } from "../branch";
import { MEEGLE_LINK } from "../plan";
import { redactSecrets, stripRich } from "../redact";

/** The only Meegle tool this branch may call. Reads one work item; cannot write. */
export const MEEGLE_READ_TOOL = "get_workitem_brief";
const MAX_LINKS = 3;
const CAP = 3_000;
const DESCRIPTION_CAP = 1_500;

export type McpReader = {
  names(): string[];
  callTool(connection: string, tool: string, args?: Record<string, unknown>): Promise<{ isError?: boolean; content: Array<{ type: string; text?: string }> }>;
};

type Person = { name?: string };
type Brief = {
  work_item_attribute?: {
    work_item_id?: string;
    work_item_name?: string;
    work_item_type?: { name?: string };
    work_item_status?: { name?: string };
    owned_project?: { name?: string };
    role_members?: { name?: string; members?: Person[] }[];
    create_time?: string;
    update_time?: string;
  };
  work_item_fields?: { key?: string; name?: string; value?: unknown }[];
};

/**
 * Compact, sanitized reading of a get_workitem_brief answer: identity, status,
 * people (names only), priority and the description without tables, images,
 * link paths or credential-looking lines. Falls back to the sanitized raw text.
 */
export function summarizeBrief(raw: string): string {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  let brief: Brief | undefined;
  if (start >= 0 && end > start) {
    try {
      brief = JSON.parse(raw.slice(start, end + 1)) as Brief;
    } catch {
      brief = undefined;
    }
  }
  const a = brief?.work_item_attribute;
  if (!a) return redactSecrets(stripRich(raw)).slice(0, CAP);
  const field = (key: string) => brief?.work_item_fields?.find((f) => f.key === key)?.value;
  const priority = (field("priority") as { label?: string } | undefined)?.label;
  const description = typeof field("description") === "string" ? redactSecrets(stripRich(field("description") as string)).replace(/\n{3,}/g, "\n\n").trim() : "";
  const people = (a.role_members ?? []).map((r) => `${r.name}: ${(r.members ?? []).map((m) => m.name).filter(Boolean).join(", ")}`);
  return [
    `#${a.work_item_id} ${a.work_item_name ?? ""}`.trim(),
    `type: ${a.work_item_type?.name ?? "?"}; status: ${a.work_item_status?.name ?? "?"}${priority ? `; priority: ${priority}` : ""}; project: ${a.owned_project?.name ?? "?"}`,
    ...(people.length ? [people.join(" | ")] : []),
    `created: ${a.create_time ?? "?"}; updated: ${a.update_time ?? "?"}`,
    ...(description ? ["description:", description.slice(0, DESCRIPTION_CAP)] : []),
  ].join("\n");
}

export function meegleBranch(mcp: McpReader): Branch {
  return {
    id: "meegle",
    async run({ messages }): Promise<Finding[]> {
      if (!mcp.names().includes("meegle")) throw new BranchUnavailable("Meegle connection is not configured (MEEGLE_MCP_TOKEN)");
      const urls = new Set<string>();
      for (const m of messages) {
        if (m.deleted) continue;
        for (const hit of m.content.match(new RegExp(MEEGLE_LINK.source, "gi")) ?? []) urls.add(`https://${hit.replace(/^https?:\/\//, "")}`);
      }
      const out: Finding[] = [];
      for (const url of [...urls].slice(0, MAX_LINKS)) {
        const result = await mcp.callTool("meegle", MEEGLE_READ_TOOL, { url });
        const text = result.content.map((c) => (c.type === "text" ? (c.text ?? "") : "")).join("\n").trim();
        if (result.isError) throw new Error(text || "Meegle returned an error");
        if (!text) continue;
        out.push({
          source: `meegle:${url}`,
          excerpt: summarizeBrief(text).slice(0, CAP),
          reference: url,
          provenance: `Meegle ${MEEGLE_READ_TOOL}, read with the owner's token`,
          freshness: "live",
          status: "success",
        });
      }
      return out;
    },
  };
}
