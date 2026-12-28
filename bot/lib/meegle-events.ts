import { createHash, timingSafeEqual } from "node:crypto";
import type { ChannelSession, SendMessageFn } from "@grok/agent-sdk/channels";
import type { HostKvApi } from "@grok/agent-sdk/kv";
import * as z from "zod/v4";
import type { McpReader } from "./investigate/branches/meegle";

const id = z.union([z.string().min(1).max(200), z.number().int().positive().safe()]).transform(String);
const text = z.string().min(1).max(200);
const nativeSchema = z.object({
  signature: z.string().regex(/^[a-f0-9]{64}$/i),
  request_time: z.number().int().positive().safe(),
  "source_plug-in_id": text.optional(),
  source_plugin_id: text.optional(),
  data: z.object({
    event_type: z.number().int(),
    idempotent_key: text,
    project_key: text,
    work_item_info: z.array(z.object({ work_item_id: id, work_item_type_key: text }).passthrough()).min(1).max(100).optional(),
  }).passthrough(),
});
const automationSchema = z.object({
  header: z.object({ token: z.string(), uuid: text, event_type: text, operator: z.string().optional() }),
  payload: z.object({ id, project_key: text, work_item_type_key: text }).passthrough(),
});
const nativeTypes = new Set([1001, 1004, 1009, 2003, 2004, 3001]);
const automationTypes = new Set(["WorkitemCreateEvent", "WorkitemUpdateEvent", "WorkitemCommentEvent", "WorkitemStatusEvent", "WorkitemRestoreEvent", "WorkFlowNodeStatusEvent"]);

export type MeegleEventConfig = {
  callbackToken?: string;
  pluginId?: string;
  ownerUserKey?: string;
  projectKeys?: string[];
};

export function meegleEventConfig(env: NodeJS.ProcessEnv = process.env): MeegleEventConfig {
  return {
    callbackToken: env.MEEGLE_CALLBACK_TOKEN?.trim(),
    pluginId: env.MEEGLE_PLUGIN_ID?.trim(),
    ownerUserKey: env.MEEGLE_OWNER_USER_KEY?.trim(),
    projectKeys: env.MEEGLE_EVENT_PROJECT_KEYS?.split(",").map((key) => key.trim()).filter(Boolean),
  };
}

export type MeegleDelivery = {
  key: string;
  eventId: string;
  eventType: string;
  projectKey: string;
  workItemId: string;
  workItemTypeKey: string;
  ownerUserKey: string;
  /** Lark identity of the owner; only notifications read from Lark carry it. */
  ownerOpenId?: string;
  receivedAt: number;
  requestTime?: number;
  data: Record<string, unknown>;
};

export const meegleDeliveryKey = (event: Pick<MeegleDelivery, "projectKey" | "workItemTypeKey" | "workItemId" | "eventId">) =>
  createHash("sha256").update(JSON.stringify([event.projectKey, event.workItemTypeKey, event.workItemId, event.eventId])).digest("hex");

function equal(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Provider signature algorithm: plugin_id + request_time + callback token, SHA-256.
 * https://meegle.com/b/helpcenter/developer/compatibility-and-signiture-verification
 * Automation callbacks instead carry their configured token in header.token.
 */
export function parseMeegleDelivery(body: unknown, config: MeegleEventConfig, now = Date.now()): { status: number; deliveries: MeegleDelivery[] } {
  if (!config.callbackToken || !config.ownerUserKey) return { status: 503, deliveries: [] };
  const native = nativeSchema.safeParse(body);
  let events: Omit<MeegleDelivery, "key" | "ownerUserKey" | "receivedAt">[];
  if (native.success) {
    const value = native.data;
    // Sign with the receiving app's configured ID. source_plug-in_id describes
    // the origin of a change and is not the identity of this callback receiver.
    if (!config.pluginId) return { status: 401, deliveries: [] };
    const expected = createHash("sha256").update(`${config.pluginId}${value.request_time}${config.callbackToken}`).digest("hex");
    if (!equal(value.signature.toLowerCase(), expected) || value.request_time < now - 30 * 60_000 || value.request_time > now + 5 * 60_000) return { status: 401, deliveries: [] };
    if (!nativeTypes.has(value.data.event_type)) return { status: 200, deliveries: [] };
    if (!value.data.work_item_info) return { status: 400, deliveries: [] };
    events = value.data.work_item_info.map((item) => ({
      eventId: value.data.idempotent_key,
      eventType: String(value.data.event_type),
      projectKey: value.data.project_key,
      workItemId: item.work_item_id,
      workItemTypeKey: item.work_item_type_key,
      requestTime: value.request_time,
      data: value.data,
    }));
  } else {
    const automation = automationSchema.safeParse(body);
    if (!automation.success) return { status: 400, deliveries: [] };
    const { header, payload } = automation.data;
    if (!equal(header.token, config.callbackToken)) return { status: 401, deliveries: [] };
    if (!automationTypes.has(header.event_type)) return { status: 200, deliveries: [] };
    events = [{
      eventId: header.uuid,
      eventType: header.event_type,
      projectKey: payload.project_key,
      workItemId: payload.id,
      workItemTypeKey: payload.work_item_type_key,
      data: { operator: header.operator ?? "", ...payload },
    }];
  }
  return {
    status: 200,
    deliveries: events.filter((event) => !config.projectKeys?.length || config.projectKeys.includes(event.projectKey)).map((event) => ({
      ...event,
      key: meegleDeliveryKey(event),
      ownerUserKey: config.ownerUserKey!,
      receivedAt: now,
    })),
  };
}

const INBOX = "meegle/events/inbox";
const receiptKey = (key: string) => `meegle/events/receipt/${key}`;
export const meegleTicketToken = (event: Pick<MeegleDelivery, "projectKey" | "workItemTypeKey" | "workItemId">) =>
  `ticket:${createHash("sha256").update(JSON.stringify([event.projectKey, event.workItemTypeKey, event.workItemId])).digest("hex")}`;
type Pending = { delivery: MeegleDelivery; admitting?: boolean; sessionId?: string; notice?: string; noticeTries?: number };
const MAX_NOTICE_TRIES = 5;
export type MeegleReceipt = { status: "finished" | "failed"; sessionId: string; at: number };

/** Durable single-host inbox. Only transport, evidence seeding, and admission live here;
 * relevance and the next action belong to bot/skills/meegle-events.md.
 */
export function createMeegleInbox(deps: {
  kv: HostKvApi;
  mcp: McpReader;
  send: SendMessageFn;
  getSession(id: string): Promise<ChannelSession | null>;
  logger(line: string): void;
  /** Tells the owner about a finished turn. Absent = results stay in the app. */
  notice?: {
    render(event: MeegleDelivery, outcome: { status: string; result?: string }): string | undefined;
    send(text: string, idempotencyKey: string): Promise<{ ok: boolean; error?: string }>;
  };
}) {
  let lock = Promise.resolve();
  let running: Promise<void> | undefined;
  let stopped = false;
  // Retain the admitted handle if KV fails before its sessionId can be persisted.
  const admitted = new Map<string, ChannelSession>();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = lock.then(fn);
    lock = next.then(() => {}, () => {});
    return next;
  };
  const load = async () => ((await deps.kv.get(INBOX)) ?? []) as unknown as Pending[];
  const save = (items: Pending[]) => deps.kv.put(INBOX, JSON.parse(JSON.stringify(items)));
  async function remove(key: string) {
    await serial(async () => save((await load()).filter((item) => item.delivery.key !== key)));
  }

  async function patch(key: string, change: Partial<Pending>) {
    await serial(async () => {
      const items = await load();
      const stored = items.find((pending) => pending.delivery.key === key);
      if (stored) Object.assign(stored, change);
      await save(items);
    });
  }
  /** The turn already has its receipt, so a failed send retries the message only, never the turn. */
  async function sendNotice(item: Pending): Promise<void> {
    const { key } = item.delivery;
    const sent = await deps.notice!.send(item.notice!, `meegle-${key}`.slice(0, 50)).catch(() => ({ ok: false }));
    const tries = (item.noticeTries ?? 0) + 1;
    if (!sent.ok && tries < MAX_NOTICE_TRIES) {
      await patch(key, { noticeTries: tries });
      throw new Error("Meegle notice not sent");
    }
    deps.logger(`[meegle-events] ${key} DM ${sent.ok ? "đã gửi" : `bỏ sau ${tries} lần lỗi`}`);
    await remove(key);
  }

  return {
    async enqueue(deliveries: MeegleDelivery[]): Promise<number> {
      return serial(async () => {
        const items = await load();
        let added = 0;
        for (const delivery of deliveries) {
          if (items.some((item) => item.delivery.key === delivery.key) || await deps.kv.get(receiptKey(delivery.key))) continue;
          if (items.length >= 1_000) throw new Error("Meegle inbox full");
          items.push({ delivery });
          added += 1;
        }
        await save(items); // Persist before the webhook acknowledges delivery.
        return added;
      });
    },
    drain(): Promise<void> {
      if (running) return running;
      running = (async () => {
        const blocked = new Set<string>();
        while (!stopped) {
          const item = await serial(async () => (await load()).find((pending) => !blocked.has(meegleTicketToken(pending.delivery))));
          if (!item) return;
          const event = item.delivery;
          try {
            if (item.notice && deps.notice) { await sendNotice(item); continue; }
            if (await deps.kv.get(receiptKey(event.key))) { await remove(event.key); continue; }
            let session = admitted.get(event.key) ?? (item.sessionId ? await deps.getSession(item.sessionId) : undefined);
            // Never replay a previously admitted model turn if its session cannot be restored.
            if (item.sessionId && !session) throw new Error("Meegle session unavailable; restore session before retrying");
            // A crash between send and saving its handle has an ambiguous outcome.
            // Leave it pending for inspection rather than risk running the tools twice.
            if (item.admitting && !session) throw new Error("Meegle admission outcome unknown; inspect session before retrying");
            if (!session) {
              if (!deps.mcp.names().includes("meegle")) throw new Error("Meegle connection unavailable");
              const brief = await deps.mcp.callTool("meegle", "get_workitem_brief", { project_key: event.projectKey, work_item_id: event.workItemId, fields: ["_all"] });
              const content = brief.content.filter((block) => block.type === "text" && block.text?.trim()).map((block) => block.text!).join("\n");
              if (brief.isError || !content.trim()) throw new Error("Meegle ticket read failed");
              if (stopped) return;
              await serial(async () => {
                const items = await load();
                const stored = items.find((pending) => pending.delivery.key === event.key);
                if (stored) stored.admitting = true;
                await save(items);
              });
              session = await deps.send(`[product-ops meegle-event]\n${JSON.stringify({ ...event, brief: content })}`, {
                continuationToken: meegleTicketToken(event),
                deliveryId: event.key,
                admission: "coalesce",
                title: `Meegle ${event.workItemId}`,
              });
              admitted.set(event.key, session);
            }
            await serial(async () => {
              const items = await load();
              const stored = items.find((pending) => pending.delivery.key === event.key);
              if (stored) stored.sessionId = session!.id;
              await save(items);
            });
            const result = await session.waitForCompletion();
            const notice = deps.notice?.render(event, result);
            if (notice) await patch(event.key, { notice });
            await deps.kv.put(receiptKey(event.key), { status: result.status === "finished" ? "finished" : "failed", sessionId: session.id, at: Date.now() });
            admitted.delete(event.key);
            deps.logger(`[meegle-events] ${event.key} ${result.status} session=${session.id}${deps.notice && !notice ? " im lặng" : ""}`);
            if (notice) await sendNotice({ ...item, notice });
            else await remove(event.key);
          } catch {
            // Keep the event durable. Retry on the next timer tick or after restart.
            // Do not log the payload or upstream errors, which can contain credentials.
            deps.logger(`[meegle-events] ${event.key} pending`);
            blocked.add(meegleTicketToken(event));
          }
        }
      })().finally(() => { running = undefined; });
      return running;
    },
    stop() { stopped = true; },
  };
}
