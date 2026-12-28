import { defineChannel, POST, publicEndpoint } from "@grok/agent-sdk/channels";
import * as z from "zod/v4";
import { createMeegleChatPoller, meegleBotChatId, type ChatPage } from "../lib/meegle-chat";
import { createMeegleInbox, meegleEventConfig, parseMeegleDelivery } from "../lib/meegle-events";
import { meegleNotice } from "../lib/meegle-notice";
import { larkDmSender } from "../lib/report/deliver";
import { cli, envNumber, errorText } from "../lib/relay-runner";
import { ownerOpenId } from "../lib/relay-targets";
import { watchWake } from "../lib/wake";

let inbox: ReturnType<typeof createMeegleInbox> | undefined;
let timer: NodeJS.Timeout | undefined;
let pollTimer: NodeJS.Timeout | undefined;
let stopWake: (() => void) | undefined;

async function readMeegleChat(start: number): Promise<ChatPage> {
  const result = await cli([
    "im", "+chat-messages-list", "--as", "user", "--chat-id", meegleBotChatId,
    "--start", new Date(start).toISOString(), "--order", "asc", "--page-size", "50", "--page-all", "--page-limit", "10",
    "--no-reactions", "--format", "json",
  ], 60_000);
  const data = (result.json?.data ?? result.json) as { messages?: ChatPage["messages"]; has_more?: boolean } | undefined;
  if (result.code !== 0 || !Array.isArray(data?.messages)) throw new Error(errorText(result));
  return { messages: data.messages, hasMore: data.has_more === true };
}

export default defineChannel({
  // Meegle cannot attach the agent alias header. Authenticate the provider in the handler.
  auth: [publicEndpoint()],
  routes: [
    POST("/events", {
      bodySchema: z.unknown(),
      async handler(_request, { body, waitUntil }) {
        const parsed = parseMeegleDelivery(body, meegleEventConfig());
        if (parsed.status !== 200) return Response.json({ ok: false }, { status: parsed.status });
        if (!inbox) return Response.json({ ok: false }, { status: 503 });
        try {
          const accepted = await inbox.enqueue(parsed.deliveries);
          waitUntil(inbox.drain());
          return Response.json({ ok: true, accepted });
        } catch {
          return Response.json({ ok: false }, { status: 503 });
        }
      },
    }),
  ],
  onStart({ send, getSession, host, logger, waitUntil }) {
    inbox = createMeegleInbox({
      send, getSession, kv: host.kv, mcp: host.mcp, logger,
      ...(process.env.MEEGLE_DM === "1" ? { notice: { render: meegleNotice, send: larkDmSender(ownerOpenId, "markdown") } } : {}),
    });
    waitUntil(inbox.drain());
    timer = setInterval(() => { if (inbox) waitUntil(inbox.drain()); }, 30_000);
    timer.unref();

    // Same changes as the webhook, read from the owner's Lark chat with the Meegle app. Needs no public URL.
    if (process.env.MEEGLE_CHAT_LISTEN !== "1") return;
    const userKey = meegleEventConfig().ownerUserKey;
    if (!userKey) {
      logger("[meegle-chat] thiếu MEEGLE_OWNER_USER_KEY, không theo dõi thông báo Meegle");
      return;
    }
    const target = inbox;
    const poller = createMeegleChatPoller({
      kv: host.kv,
      list: readMeegleChat,
      enqueue: target.enqueue,
      owner: { userKey, openId: ownerOpenId },
      perDay: envNumber("MEEGLE_MAX_PER_DAY", 20),
      maxAgeMs: envNumber("MEEGLE_MAX_AGE_HOURS", 72) * 3_600_000,
      logger,
    });
    const poll = () => waitUntil(poller.poll().then((added) => (added > 0 ? target.drain() : undefined)));
    poll();
    pollTimer = setInterval(poll, Math.max(30_000, envNumber("MEEGLE_CHAT_POLL_MS", 5 * 60_000)));
    pollTimer.unref();
    stopWake = watchWake(poll);
  },
  onStop() {
    clearInterval(timer);
    timer = undefined;
    clearInterval(pollTimer);
    pollTimer = undefined;
    stopWake?.();
    stopWake = undefined;
    inbox?.stop();
    inbox = undefined;
  },
});
