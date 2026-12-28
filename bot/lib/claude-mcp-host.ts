import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mcpServerName } from "./claude-stream";

/** Tool của SDK cho một lượt. Duyệt, khóa quyền, và kiểm input đều nằm trong `execute`. */
export type HostTool = {
  description?: string;
  inputSchema?: Record<string, unknown>;
  execute(args: Record<string, unknown>, context: { toolCallId?: string; sessionId?: string }): unknown;
};
export type TurnTools = {
  sessionId: string;
  /** Tool từng vai được thấy. Vai không có trong đây thì không có server. */
  roles: Map<string, Record<string, HostTool>>;
  /** Chờ event `tool-call-started` của lời gọi đi trước, để khóa quyền đọc được agent con đang mở. */
  announced(callId: string): Promise<void>;
  /** Bản giao đã bổ sung cho agent con sắp chạy; `undefined` thì giữ nguyên. */
  handoff?(agent: string, prompt: string): string | undefined;
  /** Lời nhắc cho cửa ngõ ngay sau khi agent con trả kết quả. */
  reported?(agent: string): string | undefined;
};

type Rpc = { id?: unknown; method?: string; params?: { protocolVersion?: string; name?: string; arguments?: Record<string, unknown>; _meta?: Record<string, unknown> } };
type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

type AgentHook = { hook_event_name?: string; tool_use_id?: string; tool_input?: { subagent_type?: string; prompt?: string } };

const PING_MS = 15_000;
const HOOK_PATH = "/hook/agent";
/** Dài hơn thời gian chờ event của lời gọi trong runner. */
const HOOK_TIMEOUT_S = 15;

/**
 * MCP server trên loopback cho Claude CLI. Mỗi lượt có khóa ngẫu nhiên riêng, mỗi vai một đường dẫn,
 * nên model không gọi được tool của vai khác và khóa hết hiệu lực khi lượt kết thúc.
 */
export class ClaudeMcpHost {
  private server: Server | undefined;
  private starting: Promise<number> | undefined;
  private readonly turns = new Map<string, TurnTools>();

  async open(turn: TurnTools): Promise<{ servers(role: string): Record<string, unknown>; settings: Record<string, unknown>; close(): void }> {
    this.starting ??= this.listen();
    const port = await this.starting;
    const key = randomUUID();
    this.turns.set(key, turn);
    const headers = { Authorization: `Bearer ${key}` };
    const hook = [{ matcher: "Agent", hooks: [{ type: "http", url: `http://127.0.0.1:${port}${HOOK_PATH}`, headers, timeout: HOOK_TIMEOUT_S }] }];
    return {
      servers: (role) => ({ [mcpServerName(role)]: { type: "http", url: `http://127.0.0.1:${port}/${role}`, headers } }),
      settings: { hooks: { PreToolUse: hook, PostToolUse: hook } },
      close: () => void this.turns.delete(key),
    };
  }

  async dispose(): Promise<void> {
    this.turns.clear();
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
    this.server = undefined;
    this.starting = undefined;
  }

  private listen(): Promise<number> {
    const server = createServer((req, res) => void this.handle(req, res).catch(() => res.destroy()));
    this.server = server;
    // Lệnh chờ duyệt có thể lâu hơn giới hạn mặc định của Node.
    server.requestTimeout = 0;
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.unref();
        resolve((server.address() as AddressInfo).port);
      });
    });
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const turn = this.turns.get(/^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "");
    const tools = turn?.roles.get((req.url ?? "").slice(1));
    if (turn === undefined || (tools === undefined && req.url !== HOOK_PATH)) return void res.writeHead(401).end();
    if (req.method !== "POST") return void res.writeHead(405).end();
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (tools === undefined) return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(await agentHook(body as AgentHook, turn)));
    const message = body as Rpc;
    if (message.id === undefined) return void res.writeHead(202).end();
    const reply = (body: Record<string, unknown>) => JSON.stringify({ jsonrpc: "2.0", id: message.id, ...body });
    const json = (body: Record<string, unknown>) => void res.writeHead(200, { "content-type": "application/json" }).end(reply(body));
    if (message.method === "initialize") {
      return json({ result: { protocolVersion: message.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "product-ops", version: "1" } } });
    }
    if (message.method === "ping") return json({ result: {} });
    if (message.method === "tools/list") {
      return json({ result: { tools: Object.entries(tools).map(([name, tool]) => ({ name, description: tool.description ?? name, inputSchema: flatSchema(tool.inputSchema) })) } });
    }
    if (message.method !== "tools/call") return json({ error: { code: -32601, message: `Không hỗ trợ ${message.method}` } });

    // Trả dạng SSE kèm ping: tool chờ duyệt hoặc chạy lâu không bị client cắt.
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    res.write(": ok\n\n");
    const ping = setInterval(() => res.write(": ping\n\n"), PING_MS);
    try {
      const result = await callTool(tools[message.params?.name ?? ""], message.params ?? {}, turn);
      res.end(`event: message\ndata: ${reply({ result })}\n\n`);
    } finally {
      clearInterval(ping);
    }
  }
}

/** Hook trước và sau tool Agent. Chỉ thêm chữ vào bản giao, không mở quyền cho agent nào ngoài phòng. */
async function agentHook({ hook_event_name: event, tool_use_id: callId, tool_input: input }: AgentHook, turn: TurnTools): Promise<Record<string, unknown>> {
  if (event === "PostToolUse") {
    const note = turn.reported?.(input?.subagent_type ?? "");
    return note === undefined ? {} : { hookSpecificOutput: { hookEventName: event, additionalContext: note } };
  }
  if (callId !== undefined) await turn.announced(callId);
  const prompt = turn.handoff?.(input?.subagent_type ?? "", input?.prompt ?? "");
  if (prompt === undefined) return {};
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: { ...input, prompt } } };
}

async function callTool(tool: HostTool | undefined, params: NonNullable<Rpc["params"]>, turn: TurnTools): Promise<{ content: Content[]; isError: boolean }> {
  if (tool === undefined) return failure(`Vai này không có tool ${params.name}.`);
  const callId = params._meta?.["claudecode/toolUseId"];
  const toolCallId = typeof callId === "string" ? callId : undefined;
  if (toolCallId !== undefined) await turn.announced(toolCallId);
  try {
    return toContent(await tool.execute(params.arguments ?? {}, { toolCallId, sessionId: turn.sessionId }));
  } catch (error) {
    return failure(error instanceof Error ? error.message : String(error));
  }
}

const failure = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

function toContent(value: unknown): { content: Content[]; isError: boolean } {
  if (typeof value === "object" && value !== null && Array.isArray((value as { content?: unknown }).content)) {
    const result = value as { content: { type?: string; text?: string; data?: string; mimeType?: string }[]; isError?: boolean };
    const content = result.content.flatMap((part): Content[] =>
      part.type === "image" && part.data ? [{ type: "image", data: part.data, mimeType: part.mimeType ?? "image/png" }] : [{ type: "text", text: part.text ?? "" }]);
    return { content, isError: result.isError === true };
  }
  return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value ?? null) }], isError: false };
}

type Schema = Record<string, unknown> & { properties?: Record<string, Schema>; required?: string[] };

/** API Claude không nhận oneOf ở gốc schema: gộp các nhánh thành một object, `execute` vẫn kiểm đúng nhánh. */
export function flatSchema(schema: Schema | undefined): Schema {
  const branches = (schema?.oneOf ?? schema?.anyOf) as Schema[] | undefined;
  if (!Array.isArray(branches)) return { type: "object", ...schema };
  const properties: Record<string, Schema> = {};
  let required: string[] | undefined;
  for (const branch of branches) {
    for (const [key, value] of Object.entries(branch.properties ?? {})) {
      const prev = properties[key];
      if (prev === undefined || choices(value).length === 0) properties[key] = value;
      else if (choices(prev).length > 0) properties[key] = { type: prev.type, enum: [...new Set([...choices(prev), ...choices(value)])] };
    }
    const own = branch.required ?? [];
    required = required === undefined ? own : required.filter((key) => own.includes(key));
  }
  return { type: "object", properties, required: required ?? [] };
}

const choices = (schema: Schema): unknown[] => (schema.const !== undefined ? [schema.const] : Array.isArray(schema.enum) ? schema.enum : []);
