import { defineChannel, GET, POST } from "@grok/agent-sdk/channels";
import * as z from "zod/v4";
import {
  bindRelay,
  chatIdPattern,
  checkRelay,
  clearRelayLogs,
  refreshDirectory,
  relayDirectory,
  relayStatus,
  restartRelay,
  startRelay,
  stopRelay,
  subscribeChats,
  unsubscribeChats,
  wakeRelay,
} from "../lib/relay-runner";
import { claimLarkListener } from "../lib/listen-lock";
import { redirectPath } from "../lib/dashboard";
import { watchWake } from "../lib/wake";

let stopWake: (() => void) | undefined;

const noStore = { "cache-control": "no-store" };

function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) return true;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

export default defineChannel({
  routes: [
    GET("/board/:view", {
      querySchema: z.object({}),
      handler(_request, { params }) {
        if (params.view !== "status") return new Response("Not found", { status: 404 });
        return redirectPath("/");
      },
    }),
    GET("/chats", {
      querySchema: z.object({}),
      async handler() {
        return Response.json(await relayDirectory(), { headers: noStore });
      },
    }),
    POST("/chats/:action", {
      bodySchema: z.object({ chatIds: z.array(z.string().regex(chatIdPattern)).max(200).optional() }),
      async handler(request, { params, body }) {
        if (!sameOrigin(request)) return Response.json({ error: "Sai origin." }, { status: 403 });
        const chatIds = (body as { chatIds?: string[] } | undefined)?.chatIds ?? [];
        let result: { ok: boolean; error?: string };
        switch (params.action) {
          case "refresh":
            result = await refreshDirectory();
            break;
          case "subscribe":
            result = chatIds.length > 0 ? await subscribeChats(chatIds) : { ok: false, error: "Chưa chọn cuộc hội thoại nào." };
            break;
          case "unsubscribe":
            result = chatIds.length > 0 ? await unsubscribeChats(chatIds) : { ok: false, error: "Chưa chọn cuộc hội thoại nào." };
            break;
          default:
            return Response.json({ error: "Action không hỗ trợ." }, { status: 404 });
        }
        return Response.json(
          { ...result, directory: await relayDirectory(), status: relayStatus() },
          { status: result.ok ? 200 : 409, headers: noStore },
        );
      },
    }),
    GET("/status", {
      querySchema: z.object({}),
      handler() {
        return Response.json(relayStatus(), { headers: noStore });
      },
    }),
    POST("/control/:action", {
      bodySchema: z.object({}),
      async handler(request, { params }) {
        if (!sameOrigin(request)) return Response.json({ error: "Sai origin." }, { status: 403 });
        let result: { ok: boolean; error?: string } = { ok: true };
        if (params.action === "start" || params.action === "restart") {
          const lock = await claimLarkListener();
          if (!lock.ok) return Response.json({ ...lock, status: relayStatus() }, { status: 409, headers: noStore });
        }
        switch (params.action) {
          case "start":
            result = startRelay();
            break;
          case "stop":
            await stopRelay();
            break;
          case "restart":
            result = await restartRelay();
            break;
          case "check":
            await checkRelay();
            break;
          case "clear":
            clearRelayLogs();
            break;
          default:
            return Response.json({ error: "Action không hỗ trợ." }, { status: 404 });
        }
        return Response.json({ ...result, status: relayStatus() }, { status: result.ok ? 200 : 409, headers: noStore });
      },
    }),
  ],
  async onStart({ send, host, logger }) {
    bindRelay({ send, kv: host.kv, mcp: host.mcp, files: host.files, logger });
    if (process.env.LARK_RELAY_LISTEN === "1") {
      const lock = await claimLarkListener();
      if (lock.ok) startRelay();
      else logger(`lark-relay: ${lock.error}`);
    }
    // Listener cũng bật được từ nút trên web, nên luôn canh; chưa bật thì wakeRelay không làm gì.
    stopWake?.();
    stopWake = watchWake(wakeRelay);
  },
  async onStop() {
    stopWake?.();
    stopWake = undefined;
    await stopRelay();
  },
});
