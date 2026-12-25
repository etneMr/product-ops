import { defineConnection } from "@grok/agent-sdk/connections";
import { prdServiceUrl } from "../lib/prd-service";

/** rag-be: original PRD and ticket passages. Read tools only; without the service or token the gateway falls back to `prd-table`. */
export default defineConnection({
  url: `${prdServiceUrl()}/mcp`,
  headers: { Authorization: "Bearer ${PRD_TOKEN}" },
  advertiseTools: true,
  optional: true,
  tools: ["search_requirements", "get_requirement", "get_outline", "list_sources", "list_changes"],
});
