// Đọc dần transcript phiên claude của AI repo (~/.claude/projects/<cwd>/<session>.jsonl) thành từng bước ngắn,
// để owner thấy AI repo đang làm gì như khi ngồi trong phiên Claude. Chỉ đọc, không ghi.
import { open, stat } from "node:fs/promises";

export type EngineStep = { at: string; kind: "text" | "tool" | "error"; text: string };

const clip = (value: unknown, n: number): string => {
  const one = String(value ?? "").replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
};

/** Các bước trong một dòng transcript: lời của AI, tool nó gọi, tool trả lỗi. Dòng khác bỏ qua. */
export function stepsFromLine(line: string): EngineStep[] {
  let entry: { type?: string; timestamp?: string; message?: { content?: unknown } };
  try {
    entry = JSON.parse(line);
  } catch {
    return [];
  }
  const content = entry.message?.content;
  if (!Array.isArray(content)) return [];
  const at = entry.timestamp ?? "";
  const steps: EngineStep[] = [];
  for (const block of content as Record<string, unknown>[]) {
    if (entry.type === "assistant" && block.type === "text" && String(block.text ?? "").trim()) {
      steps.push({ at, kind: "text", text: clip(block.text, 220) });
    }
    if (entry.type === "assistant" && block.type === "tool_use") {
      const input = (block.input ?? {}) as Record<string, unknown>;
      const detail = input.command ?? input.file_path ?? input.pattern ?? input.path ?? input.description ?? "";
      steps.push({ at, kind: "tool", text: `${String(block.name)} ${clip(String(detail).replace(/^\/.*?\/(apps|src|packages)\//, "$1/"), 110)}`.trim() });
    }
    if (entry.type === "user" && block.type === "tool_result" && block.is_error === true) {
      const raw = Array.isArray(block.content) ? (block.content as { text?: string }[]).map((c) => c.text ?? "").join(" ") : block.content;
      steps.push({ at, kind: "error", text: clip(raw, 140) });
    }
  }
  return steps;
}

/** Đọc phần mới của transcript từ `offset`. Dòng cuối chưa trọn được giữ lại cho lần sau. */
export class TranscriptTail {
  private offset = 0;
  private rest = "";
  constructor(private readonly file: string) {}

  async read(): Promise<EngineStep[]> {
    const size = (await stat(this.file).catch(() => undefined))?.size ?? 0;
    if (size <= this.offset) return [];
    const handle = await open(this.file, "r");
    try {
      const buffer = Buffer.alloc(size - this.offset);
      await handle.read(buffer, 0, buffer.length, this.offset);
      this.offset = size;
      const lines = (this.rest + buffer.toString("utf8")).split("\n");
      this.rest = lines.pop() ?? "";
      return lines.flatMap(stepsFromLine);
    } finally {
      await handle.close();
    }
  }
}

const MARK: Record<EngineStep["kind"], string> = { text: "·", tool: "→", error: "✗" };

export function engineProgressText(input: { jobId: string; engine: string; model: string; branch: string; startedAt: string; steps: EngineStep[]; end?: string }, maxSteps = 8): string {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(input.startedAt)) / 60_000));
  const head = input.end
    ? `AI repo ${input.end} · job ${input.jobId} · ${minutes} phút`
    : `AI repo đang làm · job ${input.jobId} · ${input.engine}${input.model ? ` (${input.model})` : ""} · ${minutes} phút`;
  const lines = input.steps.slice(-maxSteps).map((step) => `${MARK[step.kind]} ${step.text}`);
  const foot = input.end ? "" : "\nNhắn bất cứ lúc nào để chen ngang hoặc đổi hướng. Nhắn \"dừng job\" để dừng hẳn.";
  return [head, `nhánh ${input.branch}`, ...lines].join("\n") + foot;
}
