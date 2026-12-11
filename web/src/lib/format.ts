export function formatNum(value: number): string {
  return new Intl.NumberFormat("vi-VN").format(value);
}

export function formatUsd(value: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 }).format(value);
}

export function formatWhen(at: number | string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("vi-VN", {
    hour: "2-digit",
    minute: "2-digit",
    day: "2-digit",
    month: "2-digit",
    timeZone: "Asia/Ho_Chi_Minh",
  }).format(date);
}

export function formatClock(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("vi-VN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Ho_Chi_Minh" }).format(date);
}

export function formatStamp(ms?: number): string {
  if (!ms) return "—";
  return new Intl.DateTimeFormat("vi-VN", { dateStyle: "short", timeStyle: "medium", timeZone: "Asia/Ho_Chi_Minh" }).format(new Date(ms));
}

/** Grok 4.7 Fast. Khớp bot/lib/usage-index.ts. */
export function cursorCharge(row: { inputTokens: number; outputTokens: number; cacheReadTokens: number }) {
  const cacheReadTokens = row.cacheReadTokens;
  const freshInputTokens = Math.max(0, row.inputTokens - cacheReadTokens);
  const outputTokens = row.outputTokens;
  const usd = (freshInputTokens * 4 + cacheReadTokens * 1 + outputTokens * 12) / 1_000_000;
  return { freshInputTokens, cacheReadTokens, outputTokens, usd };
}
