import { createHash } from "node:crypto";
import type { ConversationRef, IncomingMessage } from "./contracts";

/** JSON with sorted object keys, so equal data always hashes equal. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function hashOf(value: unknown, length = 24): string {
  return createHash("sha256").update(stableJson(value)).digest("hex").slice(0, length);
}

/**
 * Canonical conversation key: a thread is `(chat_id, thread_id)`, a
 * top-level message without a thread is `(chat_id, message_id)`.
 */
export function conversationKey(ref: ConversationRef): string {
  return ref.kind === "thread" ? `thread:${ref.chatId}:${ref.threadId}` : `msg:${ref.chatId}:${ref.rootMessageId}`;
}

/** The conversation a message belongs to, before alias resolution. */
export function conversationOf(msg: IncomingMessage): ConversationRef {
  if (msg.threadId) {
    return {
      schemaVersion: 1,
      kind: "thread",
      chatId: msg.chatId,
      threadId: msg.threadId,
      rootMessageId: msg.rootMessageId,
      aliases: [],
    };
  }
  return { schemaVersion: 1, kind: "top_level", chatId: msg.chatId, rootMessageId: msg.rootMessageId ?? msg.messageId };
}

/**
 * Ingestion: one key per message revision. Replaying the same poll page
 * repeats the key; an edit or delete is a new revision and a new key.
 */
export function ingestionKey(msg: Pick<IncomingMessage, "chatId" | "messageId" | "updatedAt" | "createdAt" | "deleted" | "content">): string {
  // Lark times have minute precision, so the content is part of the revision.
  const revision = msg.deleted ? ["deleted"] : [msg.updatedAt ?? msg.createdAt, msg.content];
  return `ingest:${hashOf([msg.chatId, msg.messageId, revision])}`;
}

/** One batch per conversation and exact set of message revisions. */
export function batchKey(conversation: string, ingestionKeys: readonly string[]): string {
  return `batch:${hashOf([conversation, [...ingestionKeys].sort()])}`;
}

/** Incident update: same incident, target state and inputs means the same write. */
export function incidentUpdateKey(incidentId: string, to: string, inputIds: readonly string[]): string {
  return `update:${hashOf([incidentId, to, [...inputIds].sort()])}`;
}

/** Delivery: at most one send per incident, report version and recipient. */
export function deliveryKey(incidentId: string, reportVersion: number, recipient: string): string {
  return `delivery:${hashOf([incidentId, reportVersion, recipient])}`;
}

/** Stable incident id for the first conversation that opened it. */
export function incidentIdFor(canonicalConversationKey: string): string {
  return `inc_${hashOf(canonicalConversationKey, 20)}`;
}
