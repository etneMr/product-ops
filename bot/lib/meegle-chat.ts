import { createHash } from "node:crypto";
import type { HostKvApi } from "@grok/agent-sdk/kv";
import { meegleDeliveryKey, type MeegleDelivery } from "./meegle-events";

/** Private chat where the Meegle app already sends the owner every change on their tickets. */
export const meegleBotChatId = "oc_87ec290d3c59f070d3c5d093d7a0d87d";
export const meegleBotAppId = "cli_a34a7161b639d00a";

export type ChatMessage = {
  message_id?: string;
  create_time?: string;
  content?: string;
  deleted?: boolean;
  sender?: { id?: string };
};
export type CardKind = "mention" | "comment" | "reopen" | "assigned";
export type MeegleCard = {
  messageId: string;
  at: number;
  projectKey: string;
  workItemTypeKey: string;
  workItemId: string;
  kinds: CardKind[];
  content: string;
};

const TICKET = /project\.larksuite\.com\/([\w-]+)\/([\w-]+)\/detail\/(\d+)/;
const DONE = /^(resolved|closed|done|已完成|已关闭|已解决)$/i;
const REOPENED = /reopen|重新打开|重开/i;
const HANDLER = /assignee|经办人|负责人|current owner|developer/i;
const ARROW = "👉";
const MAX_CONTENT = 8_000;
const plain = (text: string) => text.replace(/\u00a0/g, " ").replace(/[*:：]/g, "").trim();

/** Which owner-chosen triggers a card matches. This only gates cost; meaning is judged by the skill. */
function cardKinds(content: string, ownerOpenId: string): CardKind[] {
  const title = /<card title="([^"\n]*)"/.exec(content)?.[1] ?? "";
  if (/提到了你|mentioned you/i.test(title)) return ["mention"];
  const lines = content.split("\n").map((line) => line.trim()).filter(Boolean);
  const operators = lines.find((line) => /^\*\*(操作人|Operator)/i.test(line))?.match(/ou_[a-z0-9]+/g) ?? [];
  if (operators.length > 0 && operators.every((id) => id === ownerOpenId)) return [];
  if (/comment notification|评论通知/i.test(title)) return ["comment"];

  const kinds = new Set<CardKind>();
  if (/your node|您的节点/i.test(title)) kinds.add("assigned");
  const created = /creation notification|创建通知/i.test(title);
  lines.forEach((line, i) => {
    const [before, after] = line.split(ARROW);
    if (before === undefined) return;
    if (after === undefined) {
      if (created && HANDLER.test(line.split("@")[0]!) && line.includes(ownerOpenId)) kinds.add("assigned");
      return;
    }
    const inline = /^\*\*([^*]+)\*\*(.*)$/.exec(before);
    const label = inline?.[1] ?? lines[i - 1] ?? "";
    if (/状态|status/i.test(label) && !HANDLER.test(label)) {
      const to = plain(after);
      if (REOPENED.test(to) || (DONE.test(plain(inline?.[2] ?? before)) && !DONE.test(to))) kinds.add("reopen");
    }
    if (HANDLER.test(label) && after.includes(ownerOpenId) && !before.includes(ownerOpenId)) kinds.add("assigned");
  });
  return [...kinds];
}

export function parseMeegleCard(message: ChatMessage, ownerOpenId: string): MeegleCard | undefined {
  if (message.sender?.id !== meegleBotAppId || message.deleted || !message.message_id || !message.content) return undefined;
  const ticket = TICKET.exec(message.content);
  // lark-cli prints local time as "YYYY-MM-DD HH:mm".
  const at = Date.parse((message.create_time ?? "").replace(" ", "T"));
  if (!ticket || !Number.isFinite(at)) return undefined;
  const kinds = cardKinds(message.content, ownerOpenId);
  if (kinds.length === 0) return undefined;
  return { messageId: message.message_id, at, projectKey: ticket[1]!, workItemTypeKey: ticket[2]!, workItemId: ticket[3]!, kinds, content: message.content.slice(0, MAX_CONTENT) };
}

/** One change produces several cards; one poll sends one delivery per ticket. */
export function groupCards(cards: MeegleCard[], owner: { userKey: string; openId: string }, now: number): { delivery: MeegleDelivery; cards: MeegleCard[] }[] {
  const byTicket = new Map<string, MeegleCard[]>();
  for (const card of [...cards].sort((a, b) => a.at - b.at)) {
    const key = JSON.stringify([card.projectKey, card.workItemTypeKey, card.workItemId]);
    byTicket.set(key, [...(byTicket.get(key) ?? []), card]);
  }
  return [...byTicket.values()].map((group) => {
    const { projectKey, workItemTypeKey, workItemId } = group[0]!;
    const event = {
      eventId: `lark:${createHash("sha256").update(group.map((card) => card.messageId).sort().join()).digest("hex")}`,
      eventType: "LarkNotification",
      projectKey,
      workItemTypeKey,
      workItemId,
    };
    return {
      cards: group,
      delivery: {
        ...event,
        key: meegleDeliveryKey(event),
        ownerUserKey: owner.userKey,
        ownerOpenId: owner.openId,
        receivedAt: now,
        requestTime: group.at(-1)!.at,
        data: {
          kinds: [...new Set(group.flatMap((card) => card.kinds))],
          cards: group.map(({ messageId, at, kinds, content }) => ({ messageId, at: new Date(at).toISOString(), kinds, content })),
        },
      },
    };
  });
}

const STATE = "meegle/chat/state";
const OVERLAP_MS = 2 * 60_000;
/** Above the 500 messages one poll can read, so the overlap never forgets an id. */
const MAX_SEEN = 1_000;
type State = { cursor: number; seen: string[]; day: string; count: number };
export type ChatPage = { messages: ChatMessage[]; hasMore: boolean };

export function createMeegleChatPoller(deps: {
  kv: HostKvApi;
  /** Oldest first, from `start`. Throws when the chat cannot be read. */
  list(start: number): Promise<ChatPage>;
  enqueue(deliveries: MeegleDelivery[]): Promise<number>;
  owner: { userKey: string; openId: string };
  perDay: number;
  maxAgeMs: number;
  logger(line: string): void;
  now?: () => number;
}) {
  const clock = deps.now ?? Date.now;
  let running: Promise<number> | undefined;

  async function run(): Promise<number> {
    const now = clock();
    const today = new Date(now).toLocaleDateString("sv-SE");
    const state = (await deps.kv.get(STATE)) as unknown as State | null | undefined;
    const save = (next: State) => deps.kv.put(STATE, JSON.parse(JSON.stringify(next)));
    if (!state) {
      // First start: old notifications are not work to redo.
      await save({ cursor: now, seen: [], day: today, count: 0 });
      deps.logger("[meegle-chat] bắt đầu theo dõi từ bây giờ, không xử lý thông báo cũ");
      return 0;
    }
    if (state.day !== today) Object.assign(state, { day: today, count: 0 });
    const page = await deps.list(Math.max(state.cursor - OVERLAP_MS, now - deps.maxAgeMs));
    const seen = new Set(state.seen);
    const fresh = page.messages.filter((message) => message.message_id && !seen.has(message.message_id));
    const cards = fresh.map((message) => parseMeegleCard(message, deps.owner.openId)).filter((card) => card !== undefined);
    const groups = groupCards(cards, deps.owner, now);
    const remember = (ids: string[]) => { state.seen = [...state.seen, ...ids].slice(-MAX_SEEN); };

    let added = 0;
    let held: MeegleCard[] = [];
    for (const [i, group] of groups.entries()) {
      if (state.count >= deps.perDay) {
        held = groups.slice(i).flatMap((rest) => rest.cards);
        deps.logger(`[meegle-chat] đã đủ ${deps.perDay} lượt hôm nay; ${groups.length - i} ticket chờ sang ngày mai`);
        break;
      }
      const accepted = await deps.enqueue([group.delivery]);
      added += accepted;
      state.count += accepted;
      remember(group.cards.map((card) => card.messageId));
      await save(state);
    }

    const last = Date.parse((page.messages.at(-1)?.create_time ?? "").replace(" ", "T"));
    const reached = page.hasMore && Number.isFinite(last) ? last : now;
    const heldIds = new Set(held.map((card) => card.messageId));
    const known = new Set(state.seen);
    remember(fresh.map((message) => message.message_id!).filter((id) => !known.has(id) && !heldIds.has(id)));
    // Held cards stay unseen and the cursor waits for them, so the next day reads them again.
    state.cursor = Math.min(reached, ...held.map((card) => card.at));
    await save(state);
    if (added > 0) deps.logger(`[meegle-chat] ${fresh.length} thông báo mới, ${added} ticket cần xử lý`);
    return added;
  }

  return {
    poll(): Promise<number> {
      running ??= run()
        .catch((error: unknown) => {
          deps.logger(`[meegle-chat] không đọc được: ${error instanceof Error ? error.message : "lỗi không rõ"}`);
          return 0;
        })
        .finally(() => { running = undefined; });
      return running;
    },
  };
}
