// MCP server (stdio) cho một vai trong đường chạy Claude.
// Chỉ mở các tool của vai đó, và gọi tool product-ops qua POST /v1/tools/:name
// với continuationToken claude:<run>.<role>, để tool trên server biết người gọi.
// usage: node scripts/claude-mcp.mjs --base http://127.0.0.1:3021/product-ops --run <run> --role <role> --tools room,prd-table
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const arg = (name) => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};
const base = arg("--base");
const run = arg("--run");
const role = arg("--role");
const allowed = (arg("--tools") ?? "").split(",").filter(Boolean);
if (!base || !/^[A-Za-z0-9_-]+$/.test(run ?? "") || !/^[a-z][a-z0-9-]*$/.test(role ?? "")) {
  process.stderr.write("claude-mcp: cần --base, --run, --role hợp lệ\n");
  process.exit(2);
}
const token = `claude:${run}.${role}`;

/** API Claude không nhận oneOf ở gốc schema: gộp các nhánh thành một object. */
function flatSchema(schema) {
  const branches = schema?.oneOf ?? schema?.anyOf;
  if (!Array.isArray(branches)) return { type: "object", ...schema };
  const properties = {};
  let required;
  for (const branch of branches) {
    for (const [key, value] of Object.entries(branch.properties ?? {})) {
      const prev = properties[key];
      if (prev?.const !== undefined && value.const !== undefined) {
        properties[key] = { type: value.type, enum: [prev.const, value.const] };
      } else if (prev?.enum && value.const !== undefined) {
        properties[key] = { ...prev, enum: [...prev.enum, value.const] };
      } else if (prev === undefined) {
        properties[key] = value;
      }
    }
    const req = branch.required ?? [];
    required = required === undefined ? req : required.filter((key) => req.includes(key));
  }
  return { type: "object", properties, required: required ?? [] };
}

let toolList;
async function listTools() {
  if (toolList) return toolList;
  toolList = [];
  for (const name of allowed) {
    const response = await fetch(`${base}/v1/tools/${encodeURIComponent(name)}`);
    if (!response.ok) throw new Error(`Không đọc được schema của tool ${name} (HTTP ${response.status}).`);
    const tool = await response.json();
    toolList.push({ name, description: tool.description ?? name, inputSchema: flatSchema(tool.inputSchema) });
  }
  return toolList;
}

async function callTool(name, input) {
  if (!allowed.includes(name)) return { isError: true, text: `Vai ${role} không được gọi tool ${name}.` };
  const response = await fetch(`${base}/v1/tools/${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ input: input ?? {}, continuationToken: token }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.ok === false) {
    return { isError: true, text: JSON.stringify({ error: body.error ?? `HTTP ${response.status}`, message: body.message }) };
  }
  return { isError: body.isError === true, text: JSON.stringify(body.result ?? null) };
}

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

async function handle(message) {
  const { id, method, params } = message;
  if (id === undefined) return;
  try {
    if (method === "initialize") {
      return send({ jsonrpc: "2.0", id, result: {
        protocolVersion: params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: `product-ops-${role}`, version: "0.1.0" },
      } });
    }
    if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
    if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools: await listTools() } });
    if (method === "tools/call") {
      const out = await callTool(params?.name, params?.arguments);
      return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: out.text }], isError: out.isError } });
    }
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Không hỗ trợ ${method}` } });
  } catch (error) {
    send({ jsonrpc: "2.0", id, error: { code: -32000, message: error instanceof Error ? error.message : String(error) } });
  }
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (line.trim() === "") return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  void handle(message);
});
