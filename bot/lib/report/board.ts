import type { HostKvApi } from "@grok/agent-sdk/kv";
import type { Incident } from "../contracts";
import { linkTopic } from "../dm-topic";
import type { IncidentStore } from "../incident-store";
import { renderCard, type CardSource, type CardStatus, type LarkCard } from "./card";
import type { SendResult } from "./deliver";

export type CardTransport = {
  send: (card: LarkCard, idempotencyKey: string) => Promise<SendResult>;
  update: (messageId: string, card: LarkCard) => Promise<SendResult>;
};

export type Board = {
  /** Create the card, or change the one already sent. */
  show: (incidentId: string, card: LarkCard, idempotencyKey: string) => Promise<SendResult>;
  has: (incidentId: string) => Promise<boolean>;
  source: (incidentId: string) => Promise<CardSource>;
  /** A status change on the way. Never throws: the work matters more than its card. */
  status: (incidentId: string, status: CardStatus, note?: string, opts?: { onlyExisting?: boolean }) => Promise<void>;
};

export type BoardDeps = {
  store: IncidentStore;
  kv: HostKvApi;
  transport: CardTransport;
  linkOf?: (messageId: string) => Promise<string | undefined>;
  chatName?: (chatId: string) => Promise<string | undefined>;
  now?: () => Date;
  log?: (line: string) => void;
};

const key = (incidentId: string) => `ops/card/${incidentId}`;

export function createBoard(deps: BoardDeps): Board {
  const { store, kv, transport } = deps;
  const now = deps.now ?? (() => new Date());
  const messageId = async (incidentId: string) => ((await kv.get(key(incidentId))) as { messageId?: string } | undefined)?.messageId;

  const show: Board["show"] = async (incidentId, card, idempotencyKey) => {
    const existing = await messageId(incidentId);
    if (existing) {
      const updated = await transport.update(existing, card);
      if (updated.ok) return { ok: true, externalId: existing };
      // Recalled or older than Lark lets an app edit: a new card is better than a silent one.
      deps.log?.(`card ${incidentId}: không cập nhật được, gửi thẻ mới (${updated.error})`);
    }
    const sent = await transport.send(card, idempotencyKey);
    if (sent.ok && sent.externalId) {
      await kv.put(key(incidentId), { messageId: sent.externalId });
      await linkTopic(kv, sent.externalId, { topic: incidentId, incidentId });
    }
    return sent;
  };

  const source: Board["source"] = async (incidentId) => {
    const messages = await store.incidentMessages(incidentId);
    const root = messages.find((m) => m.messageId === m.rootMessageId) ?? messages[0];
    if (!root) return {};
    const [link, chatName] = await Promise.all([
      deps.linkOf?.(root.messageId).catch(() => undefined),
      deps.chatName?.(root.chatId).catch(() => undefined),
    ]);
    return { root, ...(link ? { link } : {}), ...(chatName ? { chatName } : {}) };
  };

  return {
    show,
    source,
    has: async (incidentId) => (await messageId(incidentId)) !== undefined,
    status: async (incidentId, status, note, opts) => {
      try {
        if (opts?.onlyExisting && !(await messageId(incidentId))) return;
        const incident: Incident | undefined = await store.getIncident(incidentId);
        if (!incident) return;
        const report = status === "settled" && incident.reportVersion > 0 ? await store.getReport(incidentId, incident.reportVersion) : undefined;
        const card = renderCard({ status, incident, source: await source(incidentId), note, report, now: now() });
        const r = await show(incidentId, card, `card-${incidentId}-${incident.investigationVersion}`);
        if (!r.ok) deps.log?.(`card ${incidentId} lỗi: ${r.error}`);
      } catch (error) {
        deps.log?.(`card ${incidentId} lỗi: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
  };
}
