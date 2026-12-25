import { readFileSync } from "node:fs";

/**
 * Model Claude của từng vai và khoảng thời gian chỉ dùng Claude, đọc từ `scripts/claude-runtime.json`.
 * Tới hết `until`, `claude-runner.ts` chạy mọi lượt bằng Claude CLI (quota gói Claude) và không gọi Cursor.
 */
export type RoleSpec = {
  model: string;
  effort?: string;
  tools?: string[];
  builtin?: string[];
  skills?: string[];
  /** Mở lệnh git chỉ đọc và lệnh giải mã. */
  shell?: boolean;
};
export type ClaudeRuntime = {
  until: string;
  gateway: RoleSpec & { hide?: string[] };
  agents: Record<string, RoleSpec>;
};

const CONFIG_URL = new URL("../../scripts/claude-runtime.json", import.meta.url);

export function loadClaudeRuntime(): ClaudeRuntime {
  return JSON.parse(readFileSync(CONFIG_URL, "utf8")) as ClaudeRuntime;
}

/** `until` hỏng thì báo lỗi ngay: im lặng coi là hết hạn sẽ đẩy lượt chạy về Cursor. */
export function claudeOnly(now = Date.now(), until = loadClaudeRuntime().until): boolean {
  // "7/1" vẫn parse được, thành năm 2001: chỉ nhận ngày giờ đầy đủ kèm múi giờ.
  const end = /^\d{4}-\d\d-\d\dT.*([+-]\d\d:\d\d|Z)$/.test(until) ? Date.parse(until) : NaN;
  if (Number.isNaN(end)) throw new Error(`scripts/claude-runtime.json: until không phải thời điểm hợp lệ: ${until}`);
  return now < end;
}

export const GATEWAY = "gateway";

/** Agent mới chưa ghi trong file thì dùng sonnet và không có tool riêng. */
export function agentSpec(runtime: ClaudeRuntime, role: string): RoleSpec {
  return runtime.agents[role] ?? { model: "sonnet", effort: "medium" };
}

/**
 * Trường `model` cho `defineAgent`. Trong hạn là model Claude của vai (để `info` và trace ghi đúng),
 * hết hạn là `cursor`; vai không có `cursor` thì kế thừa model của cửa ngõ như cũ.
 */
export function roleModel<T extends { id: string }>(role: string, cursor?: T): { model?: T | { id: string } } {
  const runtime = loadClaudeRuntime();
  if (!claudeOnly(Date.now(), runtime.until)) return cursor === undefined ? {} : { model: cursor };
  const spec = role === GATEWAY ? runtime.gateway : agentSpec(runtime, role);
  // Bí danh haiku, sonnet, opus do Claude CLI trên máy chọn phiên bản, nên không ghi số phiên bản ở đây.
  return { model: { id: spec.model.startsWith("claude-") ? spec.model : `claude-${spec.model}` } };
}
