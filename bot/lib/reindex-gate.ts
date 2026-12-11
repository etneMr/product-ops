export const REINDEX_WAIT_MS = 5 * 60 * 1000;

export function indexNeed(note: string): { needed: boolean; behind?: number } {
  if (note === "Chưa có graph GitNexus") return { needed: true };
  const match = /chậm (\d+) commit/.exec(note);
  if (match === null) return { needed: false };
  const behind = Number(match[1]);
  return { needed: behind > 0, behind };
}

export function reindexQuestion(name: string, behind: number | undefined): string {
  const state = behind === undefined ? "chưa có" : `chậm ${behind} commit`;
  return `Graph GitNexus của ${name} ${state}. Index lại trước khi đọc repo? Không trả lời trong 5 phút thì tôi sẽ index và làm tiếp.`;
}

export function timeoutReady(askedAt: number, now: number): boolean {
  return now >= askedAt + REINDEX_WAIT_MS;
}

export function userAnsweredSinceAsk(lines: readonly string[]): boolean {
  let askAt = -1;
  let userAt = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (!line.includes("reindex-repo") && !line.includes("message.received")) continue;
    let event: { type?: string; data?: Record<string, unknown> };
    try {
      event = JSON.parse(line) as { type?: string; data?: Record<string, unknown> };
    } catch {
      continue;
    }
    if (event.type === "message.received") userAt = index;
    if (isAsk(event)) askAt = index;
  }
  return askAt >= 0 && userAt > askAt;
}

function isAsk(event: { type?: string; data?: Record<string, unknown> }): boolean {
  const data = event.data;
  if (event.type === "action.result" && data?.toolName === "reindex-repo") {
    return actionOf(data.input) === "ask" || actionOf(data.args) === "ask";
  }
  if (event.type !== "actions.requested" || !Array.isArray(data?.calls)) return false;
  return data.calls.some((call) => isRecord(call) && call.name === "reindex-repo" && (actionOf(call.input) === "ask" || actionOf(call.arguments) === "ask"));
}

function actionOf(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  return typeof value.action === "string" ? value.action : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
