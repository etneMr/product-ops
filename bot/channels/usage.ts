import { defineChannel, GET } from "@grok/agent-sdk/channels";
import * as z from "zod/v4";
import { redirectHome } from "../lib/dashboard";

export default defineChannel({
  routes: [
    GET("/board/:view", {
      querySchema: z.object({
        rebuild: z.string().optional(),
      }),
      handler(request, { params }) {
        if (params.view !== "tokens") return new Response("Not found", { status: 404 });
        return redirectHome(request, "token");
      },
    }),
  ],
});
