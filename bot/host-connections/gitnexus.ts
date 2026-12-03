import { defineConnection } from "@grok/agent-sdk/connections";

export default defineConnection({
  command: "npx",
  args: ["-y", "gitnexus@latest", "mcp"],
  description: "Graph GitNexus trên máy này. Host gọi khi cần vị trí cho báo cáo bug.",
  tools: ["list_repos", "query", "context", "cypher"],
  disallowedTools: ["rename", "group_sync", "mcp_auth", "impact"],
});
