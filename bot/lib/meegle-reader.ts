import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { MEEGLE_READ_TOOL } from "./investigate/branches/meegle";
import type { McpReader } from "./investigate/branches/meegle";

const URL_MEEGLE = "https://project.larksuite.com/mcp_server/v1";

/**
 * Meegle MCP for the terminal gate, which has no `host.mcp`. Same server
 * and header as `bot/mcp-connections/meegle.ts`. Only the one read tool is
 * callable; anything else is refused here, not just by convention.
 */
export function createMeegleReader(token: string | undefined): McpReader {
  let client: Promise<Client> | undefined;
  const connect = () =>
    (client ??= (async () => {
      const c = new Client({ name: "product-ops-terminal-gate", version: "1.0.0" });
      await c.connect(new StreamableHTTPClientTransport(new URL(URL_MEEGLE), { requestInit: { headers: { "X-Mcp-Token": token ?? "" } } }));
      return c;
    })());
  return {
    names: () => (token ? ["meegle"] : []),
    async callTool(connection, tool, args) {
      if (connection !== "meegle" || tool !== MEEGLE_READ_TOOL) throw new Error(`refused: ${connection}/${tool} is not allowed here`);
      const result = await (await connect()).callTool({ name: tool, arguments: args ?? {} });
      return { isError: result.isError === true, content: (result.content as Array<{ type: string; text?: string }>) ?? [] };
    },
  };
}

const URL_BIFROST = "https://bifrost.stacktech.org/mcp";
const GRAFANA_READ_TOOLS = new Set(["Grafana-list_datasources", "Grafana-list_loki_label_names", "Grafana-list_loki_label_values", "Grafana-query_loki_stats", "Grafana-query_loki_logs"]);

/**
 * Grafana through the Bifrost gateway for the terminal gate and the candidate CLI. Same URL and header as
 * `bot/host-connections/grafana.ts`; only its five Loki read tools are callable, the gateway's write tools are refused here.
 */
export function createGrafanaReader(token: string | undefined): McpReader {
  let client: Promise<Client> | undefined;
  const connect = () =>
    (client ??= (async () => {
      const c = new Client({ name: "product-ops-terminal-gate", version: "1.0.0" });
      await c.connect(new StreamableHTTPClientTransport(new URL(URL_BIFROST), { requestInit: { headers: { Authorization: `Bearer ${token ?? ""}` } } }));
      return c;
    })());
  return {
    names: () => (token ? ["grafana"] : []),
    async callTool(connection, tool, args) {
      if (connection !== "grafana" || !GRAFANA_READ_TOOLS.has(tool)) throw new Error(`refused: ${connection}/${tool} is not allowed here`);
      const result = await (await connect()).callTool({ name: tool, arguments: args ?? {} });
      return { isError: result.isError === true, content: (result.content as Array<{ type: string; text?: string }>) ?? [] };
    },
  };
}

/** Route each connection to the reader that owns it. */
export function combineReaders(...readers: McpReader[]): McpReader {
  return {
    names: () => readers.flatMap((r) => r.names()),
    callTool(connection, tool, args) {
      const owner = readers.find((r) => r.names().includes(connection));
      if (!owner) return Promise.reject(new Error(`no connection named ${connection}`));
      return owner.callTool(connection, tool, args);
    },
  };
}
