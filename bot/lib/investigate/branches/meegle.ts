import type { Branch, Finding } from "../branch";
import { BranchUnavailable } from "../branch";
import { MEEGLE_LINK } from "../plan";

/** The only Meegle tool this branch may call. Reads one work item; cannot write. */
export const MEEGLE_READ_TOOL = "get_workitem_brief";
const MAX_LINKS = 3;
const CAP = 3_000;

export type McpReader = {
  names(): string[];
  callTool(connection: string, tool: string, args?: Record<string, unknown>): Promise<{ isError?: boolean; content: Array<{ type: string; text?: string }> }>;
};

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
          excerpt: text.slice(0, CAP),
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
