import { defineConnection } from "@grok/agent-sdk/connections";

/**
 * Grafana through the Bifrost MCP gateway. The gateway exposes many more tools,
 * some of which write (grafana_api_request, alerting_manage_routing), so only
 * the Loki read tools are listed here. Not advertised to the model: raw log
 * lines carry PII, so every read goes through bot/lib/investigate/grafana.ts.
 */
export default defineConnection({
  url: "https://bifrost.stacktech.org/mcp",
  headers: { Authorization: "Bearer ${BIFROST_API_KEY}" },
  tools: [
    "Grafana-list_datasources",
    "Grafana-list_loki_label_names",
    "Grafana-list_loki_label_values",
    "Grafana-query_loki_stats",
    "Grafana-query_loki_logs",
  ],
});
