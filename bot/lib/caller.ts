import { onlySubagentOpen } from "./open-subagent";

/**
 * Đường chạy Claude (`scripts/claude-room.mjs`) gọi tool trực tiếp qua `POST /v1/tools/:name`
 * với continuationToken `claude:<run>.<role>`. Mỗi vai có một MCP proxy riêng do host dựng,
 * nên model không tự chọn được vai. Kênh Cursor/SDK vẫn khóa bằng event subagent của phiên.
 */
export const CLAUDE_CHANNEL = "claude";
const KEY = /^([A-Za-z0-9_-]+)\.([a-z][a-z0-9-]*)$/;

type Session = { id: string; channelId: string; continuationKey?: string | null; purpose?: string };

export function claudeCall(session: Session): { run: string; role: string } | undefined {
  if (session.channelId !== CLAUDE_CHANNEL) return undefined;
  const match = KEY.exec(session.continuationKey ?? "");
  return match ? { run: match[1], role: match[2] } : undefined;
}

/** Khóa phiên dùng chung cho mọi vai trong một lượt Claude; phiên SDK dùng id của chính nó. */
export function runKey(session: Session): string {
  const claude = claudeCall(session);
  return claude ? `${CLAUDE_CHANNEL}:${claude.run}` : session.id;
}

/** Lượt eval: phiên SDK có purpose eval, lượt Claude có run bắt đầu bằng `eval-`. */
export function isEvalSession(session: Session): boolean {
  return session.purpose === "eval" || (claudeCall(session)?.run.startsWith("eval-") ?? false);
}

/** True khi người gọi đúng là agent `name`. Kênh claude không có token hợp lệ thì từ chối. */
export async function callerIs(ctx: { stateRoot: string; session: Session }, name: string): Promise<boolean> {
  if (ctx.session.channelId === CLAUDE_CHANNEL) return claudeCall(ctx.session)?.role === name;
  return await onlySubagentOpen(ctx.stateRoot, ctx.session.id, name);
}
