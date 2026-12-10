import { defineChannel, GET } from "@grok/agent-sdk/channels";
import * as z from "zod/v4";
import { redirectPath } from "../lib/dashboard";

export default defineChannel({
  routes: [
    GET("/board/:view", {
      querySchema: z.object({
        rebuild: z.string().optional(),
      }),
      handler(_request, { params, query }) {
        if (params.view !== "tokens") return new Response("Not found", { status: 404 });
        return redirectPath(query.rebuild === "1" ? "/token?rebuild=1" : "/token");
      },
    }),
  ],
});
