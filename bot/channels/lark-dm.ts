import { defineChannel, GET } from "@grok/agent-sdk/channels";
import * as z from "zod/v4";
import { bindDm, dmStatus, startDm, stopDm } from "../lib/dm-listener";

/** Owner DMs the bot in Lark; the listener runs only with LARK_DM_LISTEN=1. */
export default defineChannel({
  routes: [
    GET("/status", {
      querySchema: z.object({}),
      handler() {
        return Response.json(dmStatus(), { headers: { "cache-control": "no-store" } });
      },
    }),
  ],
  async onStart({ send, host, logger }) {
    bindDm({ send, kv: host.kv, logger });
    if (process.env.LARK_DM_LISTEN === "1") await startDm();
  },
  async onStop() {
    await stopDm();
  },
});
