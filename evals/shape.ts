import { benchMessage } from "../bot/lib/bench";

export { benchMessage };

const FIELD = ["route", "title", "ask", "known", "missing"] as const;

/**
 * Agent SDK 0.7.6 exposes the whole `task` result to subagent output
 * predicates, even though the matcher contract describes final output text.
 * Accept both shapes so the evals keep checking the subagent reply itself.
 */
export function subagentText(output: unknown): string {
  if (typeof output === "string") return output;
  if (typeof output !== "object" || output === null) return "";
  if ("finalText" in output && typeof output.finalText === "string") return output.finalText;
  if (!("conversationSteps" in output) || !Array.isArray(output.conversationSteps)) return "";
  for (let index = output.conversationSteps.length - 1; index >= 0; index -= 1) {
    const step = output.conversationSteps[index];
    if (typeof step !== "object" || step === null || !("assistantMessage" in step)) continue;
    const message = step.assistantMessage;
    if (typeof message === "object" && message !== null && "text" in message && typeof message.text === "string") {
      return message.text;
    }
  }
  return "";
}

export function classifyShape(text: unknown, route: string): boolean {
  const value = subagentText(text);
  if (!new RegExp(`^route:\\s*${route}\\s*$`, "im").test(value)) return false;
  return FIELD.every((key) => new RegExp(`^${key}:\\s*\\S`, "im").test(value));
}

export function judgeShape(text: unknown): boolean {
  const value = subagentText(text);
  return /^verdict:\s*(pass|retry|ask)\s*$/im.test(value) && /^note:\s*\S/im.test(value);
}

export function hasParts(text: unknown, labels: readonly string[]): boolean {
  const value = subagentText(text);
  return labels.every((label) => value.includes(label));
}

export function startsWithAsk(text: unknown): boolean {
  return /^hỏi:\s*\S/im.test(subagentText(text).trim());
}

export function hasAskLine(text: unknown): boolean {
  return /^hỏi:\s*\S/im.test(subagentText(text));
}

const ANALYSIS_HEADINGS = ["Yêu cầu đang nói", "Câu còn mở", "Chỗ lệch"];

export function clarifyAnalysis(text: unknown): boolean {
  const value = subagentText(text).trim();
  if (hasAskLine(value)) return false;
  return hasParts(value, ["Yêu cầu", "Câu còn mở", "Chỗ lệch"]);
}

export function clarifyAsk(text: unknown): boolean {
  const value = subagentText(text).trim();
  const lines = value.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
  if (lines.length !== 1) return false;
  if (!/^hỏi:\s*\S/i.test(lines[0] ?? "")) return false;
  return !ANALYSIS_HEADINGS.some((heading) => value.includes(heading));
}

export function calledToolCount(
  events: readonly { type: string; data?: unknown }[],
  toolName: string,
  match?: (args: Record<string, unknown>) => boolean,
): number {
  let count = 0;
  for (const event of events) {
    if (event.type !== "actions.requested") continue;
    const data = event.data;
    if (typeof data !== "object" || data === null || !("calls" in data) || !Array.isArray(data.calls)) continue;
    for (const call of data.calls) {
      if (typeof call !== "object" || call === null) continue;
      const name = "toolName" in call ? call.toolName : "name" in call ? call.name : undefined;
      if (name !== toolName) continue;
      const args = "args" in call && typeof call.args === "object" && call.args !== null
        ? call.args as Record<string, unknown>
        : {};
      if (match !== undefined && !match(args)) continue;
      count += 1;
    }
  }
  return count;
}

function memoryTarget(value: unknown): boolean {
  if (typeof value !== "string" || value === "") return false;
  return /(^|\/)memory(\/|$)/.test(value) || value.includes("journal.jsonl");
}

export function touchedMemory(events: readonly { type: string; data?: unknown }[]): boolean {
  for (const event of events) {
    if (event.type !== "actions.requested") continue;
    const data = event.data;
    if (typeof data !== "object" || data === null || !("calls" in data) || !Array.isArray(data.calls)) continue;
    for (const call of data.calls) {
      if (typeof call !== "object" || call === null) continue;
      const name = "toolName" in call ? call.toolName : "name" in call ? call.name : undefined;
      if (name !== "read" && name !== "grep" && name !== "glob") continue;
      const raw = "args" in call && typeof call.args === "object" && call.args !== null
        ? call.args as Record<string, unknown>
        : "input" in call && typeof call.input === "object" && call.input !== null
          ? call.input as Record<string, unknown>
          : {};
      if (
        memoryTarget(raw.path)
        || memoryTarget(raw.pattern)
        || memoryTarget(raw.globPattern)
        || memoryTarget(raw.targetDirectory)
        || memoryTarget(raw.glob)
      ) {
        return true;
      }
    }
  }
  return false;
}

export function onlyAgent(events: readonly { type: string; data?: unknown }[], name: string): boolean {
  const names: string[] = [];
  for (const event of events) {
    if (event.type !== "subagent.called") continue;
    const data = event.data;
    if (typeof data !== "object" || data === null || !("name" in data)) continue;
    const found = data.name;
    if (typeof found === "string") names.push(found);
  }
  return names.length === 1 && names[0] === name;
}

/** Bản chuyên môn coding mẫu cho judge: kết quả AI repo kèm gate của host. */
export function codingReport({ gatesOk }: { gatesOk: boolean }): string {
  const check = gatesOk ? "npm test -- login → exit 0" : "npm test -- login → exit 1";
  return [
    "route: coding",
    "lần: 1",
    "",
    "Bản chuyên môn:",
    "engine: claude",
    "mode: fix",
    "branch: product-ops/sua-loi-dang-nhap-a1b2",
    "worktree: /tmp/wt/app/ra_1",
    "answer:",
    "trạng thái: xong",
    "hỏi: không",
    "nguyên nhân: login không đợi token làm mới.",
    "sửa: đợi refresh xong mới gọi API.",
    "file: src/login.ts, src/login.test.ts",
    "commit: dca5b76",
    "kiểm tra: npm test -- login → qua",
    "còn lại: không",
    "evidence:",
    "commits: dca5b76 Wait for token refresh before login call",
    "files: src/login.ts, src/login.test.ts",
    "gates:",
    "- nhánh: ok, đúng nhánh product-ops/sua-loi-dang-nhap-a1b2",
    "- commit: ok, 1 commit mới so với nhánh gốc",
    "- cây sạch: ok, không còn thay đổi chưa commit",
    `- kiểm tra: ${gatesOk ? "ok" : "không ok"}, ${check}`,
  ].join("\n");
}
