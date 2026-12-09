import { isRoomRoute, type RoomMarkShape, type RoomVerdict } from "./department";

export type RoomMark = RoomMarkShape & { at: number };

export function markKey(sessionId: string): string {
  return `room/mark/${sessionId}`;
}

export function labelKey(id: string): string {
  return `room/label/${id}`;
}

export function readMark(value: unknown): RoomMark | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const route = typeof record.route === "string" && isRoomRoute(record.route) ? record.route : undefined;
  const verdict = isVerdict(record.verdict) ? record.verdict : undefined;
  if (route === undefined && verdict === undefined) return undefined;
  return { route, verdict, at: typeof record.at === "number" ? record.at : 0 };
}

export function readLabel(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const label = (value as { label?: unknown }).label;
  if (typeof label !== "string") return undefined;
  const trimmed = label.trim();
  return trimmed === "" ? undefined : trimmed;
}

function isVerdict(value: unknown): value is RoomVerdict {
  return value === "pass" || value === "retry" || value === "ask";
}
