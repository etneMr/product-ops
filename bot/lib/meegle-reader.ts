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
