import type { AgentReport } from "./claude-handoff";

/**
 * Đổi stream-json của `claude -p` thành update mà event mapper của SDK đọc. Nhờ vậy khóa quyền theo
 * `subagent.called`, trace, tin tiến độ DM, và eval chạy y như khi dùng runner Cursor.
 */
export type RunnerUpdate = { type: string; [key: string]: unknown };
export type ClaudeUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Lượt chạy bằng gói Claude: trang Token không tính vào tiền Cursor. */
  provider: "claude";
};
export type ClaudeResult = { ok: boolean; text: string; usage?: ClaudeUsage };

type Block = {
  type?: string;
  id?: string;
  name?: string;
  text?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
};
export type ClaudeEvent = {
  type?: string;
  parent_tool_use_id?: string | null;
  message?: { content?: unknown };
  event?: {
    type?: string;
    message?: { id?: string };
    content_block?: { type?: string };
    delta?: { type?: string; text?: string };
    usage?: Record<string, unknown>;
  };
  subtype?: string;
  is_error?: boolean;
  result?: unknown;
  errors?: unknown;
  modelUsage?: Record<string, Record<string, unknown>>;
};

type Task = { name: string; startedAt: number; steps: unknown[] };
type Call = { block: Block; parent: string | null };

const BUILTIN: Record<string, string> = { Read: "read", Grep: "grep", Glob: "glob", Bash: "shell" };
export const mcpServerName = (role: string) => `po-${role}`;
export const mcpToolName = (role: string, tool: string) => `mcp__${mcpServerName(role)}__${tool}`;

export class ClaudeStream {
  result: ClaudeResult | undefined;
  /** Kết quả nguyên văn của từng agent con đã xong. */
  readonly reports: AgentReport[] = [];
  private readonly calls = new Map<string, Call>();
  private readonly tasks = new Map<string, Task>();
  private messageId = "";
  private thinkingSince: number | undefined;

  constructor(private readonly now: () => number = Date.now) {}

  read(event: ClaudeEvent): RunnerUpdate[] {
    if (event.type === "stream_event") return event.parent_tool_use_id == null ? this.partial(event.event ?? {}) : [];
    if (event.type === "result") {
      this.result = readResult(event);
      return [];
    }
    if ((event.type !== "assistant" && event.type !== "user") || !Array.isArray(event.message?.content)) return [];
    const parent = event.parent_tool_use_id ?? null;
    const updates: RunnerUpdate[] = [];
    for (const block of event.message.content as Block[]) {
      if (block.type === "tool_use" && block.id) updates.push(...this.started(block, block.id, parent));
      else if (block.type === "tool_result" && block.tool_use_id) updates.push(...this.completed(block, block.tool_use_id));
      // Chữ của cửa ngõ đã đi qua stream_event; ở đây chỉ còn chữ của agent con.
      else if (block.type === "text" && event.type === "assistant" && parent !== null && block.text) {
        this.tasks.get(parent)?.steps.push({ assistantMessage: { text: block.text } });
        updates.push(nested(parent, { type: "text-delta", text: block.text }));
      }
    }
    return updates;
  }

  private partial(event: NonNullable<ClaudeEvent["event"]>): RunnerUpdate[] {
    if (event.type === "message_start") this.messageId = event.message?.id ?? "";
    if (event.type === "content_block_start" && event.content_block?.type === "thinking") this.thinkingSince = this.now();
    if (event.type === "content_block_stop" && this.thinkingSince !== undefined) {
      const thinkingDurationMs = this.now() - this.thinkingSince;
      this.thinkingSince = undefined;
      return [{ type: "thinking-completed", thinkingDurationMs }];
    }
    if (event.type === "content_block_delta" && event.delta?.type === "text_delta" && event.delta.text) {
      return [{ type: "text-delta", text: event.delta.text }];
    }
    if (event.type === "message_delta" && event.usage !== undefined) {
      const usage = readUsage(event.usage, "input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens");
      return [{ type: "model-call-completed", modelCallId: this.messageId, usage }];
    }
    return [];
  }

  private started(block: Block, callId: string, parent: string | null): RunnerUpdate[] {
    if (this.calls.has(callId)) return [];
    this.calls.set(callId, { block, parent });
    if (parent === null && isTask(block)) {
      this.tasks.set(callId, { name: String(block.input?.subagent_type ?? ""), startedAt: this.now(), steps: [] });
    }
    const update = { type: "tool-call-started", callId, toolCall: toolCall(block) };
    return [parent === null ? update : nested(parent, update)];
  }

  private completed(block: Block, callId: string): RunnerUpdate[] {
    const call = this.calls.get(callId);
    if (call === undefined) return [];
    const text = blockText(block.content);
    const failed = block.is_error === true;
    const task = this.tasks.get(callId);
    const base = toolCall(call.block);
    let result: unknown;
    if (failed) result = { status: "error", error: text };
    else if (task !== undefined) {
      const report = handBack(text) ?? text;
      const last = task.steps.at(-1) as { assistantMessage?: { text?: string } } | undefined;
      if (last?.assistantMessage?.text?.trim() !== report.trim()) task.steps.push({ assistantMessage: { text: report } });
      this.reports.push({ agent: task.name, text: report });
      result = { status: "success", value: { conversationSteps: task.steps, isBackground: false, durationMs: this.now() - task.startedAt } };
    } else if (base.type === "mcp") result = { status: "success", value: { content: [{ text: { text } }], isError: false } };
    else result = { status: "success", value: { content: text } };
    const update = { type: "tool-call-completed", callId, toolCall: { ...base, result } };
    if (call.parent === null) return [update];
    const step = failed ? { error: text } : { success: { content: text } };
    const args = base.type === "mcp" ? base.args : { args: base.args };
    this.tasks.get(call.parent)?.steps.push({ toolCall: { [`${base.type}ToolCall`]: { args, result: step }, toolCallId: callId } });
    return [nested(call.parent, update)];
  }
}

const isTask = (block: Block) => block.name === "Agent" || block.name === "Task";
const nested = (parent: string, taskUpdate: RunnerUpdate): RunnerUpdate => ({ type: "tool-call-delta", callId: parent, taskUpdate });

function toolCall(block: Block): { type: string; args: Record<string, unknown> } {
  const input = block.input ?? {};
  const name = block.name ?? "";
  if (isTask(block)) {
    return { type: "task", args: { description: input.description, prompt: input.prompt, subagentType: { name: String(input.subagent_type ?? "") } } };
  }
  const mcp = /^mcp__po-[a-z0-9-]+?__(.+)$/.exec(name);
  if (mcp) return { type: "mcp", args: { providerIdentifier: "custom-user-tools", toolName: mcp[1], args: input } };
  if (name === "Read") return { type: "read", args: { ...input, path: input.file_path } };
  return { type: BUILTIN[name] ?? name, args: input };
}

function blockText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part: Block) => (part.type === "text" ? (part.text ?? "") : part.type === "image" ? "[ảnh]" : "")).filter(Boolean).join("\n");
}

/** Claude CLI bọc báo cáo của agent con: phần sau "The report follows:", mỗi dòng thụt hai dấu cách. */
function handBack(text: string): string | undefined {
  const marker = text.indexOf("The report follows:");
  if (marker === -1) return undefined;
  const lines = text.slice(text.indexOf("\n", marker) + 1).split("\n");
  const end = lines.findIndex((line) => /^(agentId:|<usage>)/.test(line));
  return lines.slice(0, end === -1 ? undefined : end).map((line) => line.replace(/^ {2}/, "")).join("\n");
}

function readUsage(raw: Record<string, unknown>, input: string, output: string, read: string, write: string): ClaudeUsage {
  const count = (key: string) => (typeof raw[key] === "number" ? (raw[key] as number) : 0);
  const cacheReadTokens = count(read);
  const cacheWriteTokens = count(write);
  // SDK tính cache đọc và cache ghi nằm trong input.
  return { inputTokens: count(input) + cacheReadTokens + cacheWriteTokens, outputTokens: count(output), cacheReadTokens, cacheWriteTokens, provider: "claude" };
}

function readResult(event: ClaudeEvent): ClaudeResult {
  const ok = event.is_error === false && event.subtype === "success";
  const errors = Array.isArray(event.errors) ? event.errors.map(String).join("; ") : "";
  const text = typeof event.result === "string" ? event.result.trim() : "";
  // modelUsage gồm cả agent con, usage của result chỉ có cửa ngõ.
  const models = Object.values(event.modelUsage ?? {}).map((row) => readUsage(row, "inputTokens", "outputTokens", "cacheReadInputTokens", "cacheCreationInputTokens"));
  const usage = models.length === 0 ? undefined : models.reduce((sum, row) => ({
    inputTokens: sum.inputTokens + row.inputTokens,
    outputTokens: sum.outputTokens + row.outputTokens,
    cacheReadTokens: sum.cacheReadTokens + row.cacheReadTokens,
    cacheWriteTokens: sum.cacheWriteTokens + row.cacheWriteTokens,
    provider: "claude",
  }));
  return { ok, text: ok ? text : text || errors || event.subtype || "không rõ", usage };
}
