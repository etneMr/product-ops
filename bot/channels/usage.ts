import { defineChannel, GET } from "@grok/agent-sdk/channels";
import * as z from "zod/v4";
import { loadUsageIndex, renderUsagePage } from "../lib/usage-index";

export default defineChannel({
  routes: [
    GET("/board/:view", {
      querySchema: z.object({
        rebuild: z.string().optional(),
      }),
      async handler(request, { params, query, host }) {
        if (params.view !== "tokens") return new Response("Not found", { status: 404 });
        const rows = await loadUsageIndex(
          {
            get: (key) => host.kv.get(key),
            put: (key, value) => host.kv.put(key, value),
          },
          query.rebuild === "1",
        );
        const base = new URL(request.url).pathname.replace(/\/v1\/channels\/usage\/board\/[^/]+\/?$/, "");
        const html = renderUsagePage({
          rows,
          playgroundBase: base,
          rebuildHref: `${base}/v1/channels/usage/board/tokens?rebuild=1`,
        });
        return new Response(html, {
          headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
        });
      },
    }),
  ],
});
