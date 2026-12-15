import type { IncomingMessage } from "./contracts";

/** One message as `lark-cli im +chat-messages-list` / `+threads-messages-list` print it. */
export type LarkRawMessage = {
  message_id?: string;
  chat_id?: string;
  thread_id?: string;
  root_id?: string;
  parent_id?: string;
  content?: string;
  create_time?: string | number;
  update_time?: string | number;
  updated?: boolean;
  deleted?: boolean;
  msg_type?: string;
  sender?: { id?: string; name?: string; sender_type?: string };
  thread_replies?: LarkRawMessage[];
  thread_has_more?: boolean;
  thread_replies_error?: boolean;
};

export const messageIdPattern = /^om_[A-Za-z0-9_-]+$/;
export const threadIdPattern = /^omt_[A-Za-z0-9_-]+$/;
const MAX_CONTENT = 6_000;

/**
 * lark-cli prints `YYYY-MM-DD HH:mm[:ss]` in the machine's local time
 * (minute precision); the raw API uses epoch milliseconds or seconds.
 */
export function parseLarkTime(value: string | number | undefined): string | undefined {
  if (value === undefined || value === "") return undefined;
  const text = String(value).trim();
  if (/^\d{10}$/.test(text)) return new Date(Number(text) * 1000).toISOString();
  if (/^\d{13}$/.test(text)) return new Date(Number(text)).toISOString();
  const local = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text);
  if (local) {
    const [, y, mo, d, h, mi, se] = local;
    return new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(se ?? 0)).toISOString();
  }
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? undefined : new Date(parsed).toISOString();
}

function senderType(raw: string | undefined): IncomingMessage["sender"]["type"] {
  if (raw === "user" || raw === "bot" || raw === "app") return raw;
  return raw ? "unknown" : "user";
}

/** Resource markers lark-cli leaves inline, e.g. `![Image](img_x)` or `<file key="file_x" name="a.log"/>`. */
function resources(content: string): IncomingMessage["resources"] {
  const out: IncomingMessage["resources"] = [];
  for (const m of content.matchAll(/!\[[^\]]*\]\((img_[A-Za-z0-9_-]+)\)/g)) out.push({ kind: "image", key: m[1] as string });
  for (const m of content.matchAll(/<(file|audio|video|media)\b[^>]*\bkey="([^"]+)"(?:[^>]*\bname="([^"]*)")?/g)) {
    out.push({ kind: m[1] as string, key: m[2] as string, ...(m[3] ? { name: m[3] } : {}) });
  }
  return out;
}

export type NormalizeContext = {
  chatId: string;
  ingestedAt: string;
  /** Set when the message was read from a thread listing. */
  threadId?: string;
  rootMessageId?: string;
  sourceCursor?: string;
};

/**
 * Normalize one raw Lark message. Returns undefined for records without a
 * usable id or time; those are dropped, never guessed.
 */
export function normalizeLarkMessage(raw: LarkRawMessage, ctx: NormalizeContext): IncomingMessage | undefined {
  const messageId = raw.message_id;
  if (typeof messageId !== "string" || !messageIdPattern.test(messageId)) return undefined;
  const createdAt = parseLarkTime(raw.create_time);
  if (!createdAt) return undefined;
  const threadId = ctx.threadId ?? (typeof raw.thread_id === "string" && raw.thread_id ? raw.thread_id : undefined);
  const rootMessageId =
    ctx.rootMessageId ??
    (typeof raw.root_id === "string" && raw.root_id ? raw.root_id : undefined) ??
    // A chat-list message carrying thread_id is the root of that thread.
    (threadId && !ctx.threadId ? messageId : undefined);
  const content = String(raw.content ?? "").slice(0, MAX_CONTENT);
  const edited = raw.updated === true || raw.update_time !== undefined;
  const updatedAt = edited ? parseLarkTime(raw.update_time) : undefined;
  return {
    schemaVersion: 1,
    chatId: ctx.chatId,
    messageId,
    ...(threadId ? { threadId } : {}),
    ...(rootMessageId ? { rootMessageId } : {}),
    sender: { id: raw.sender?.id || "unknown", name: raw.sender?.name ?? "", type: senderType(raw.sender?.sender_type) },
    createdAt,
    ...(updatedAt ? { updatedAt } : {}),
    messageType: raw.msg_type || "unknown",
    content: raw.deleted ? "" : content,
    resources: raw.deleted ? [] : resources(content),
    deleted: raw.deleted === true,
    edited,
    ingestedAt: ctx.ingestedAt,
    ...(ctx.sourceCursor ? { sourceCursor: ctx.sourceCursor } : {}),
  };
}

/**
 * Oldest first. Lark times have minute precision and message ids are not
 * time-ordered, so ties keep the source order (stable sort): callers pass
 * messages oldest-first as the API returned them.
 */
export function chronological<T extends { createdAt: string }>(messages: readonly T[]): T[] {
  return [...messages].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
