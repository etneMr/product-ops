import { defineHook } from "@grok/agent-sdk/hooks";
import { rememberTurn } from "../lib/usage-index";

export default defineHook({
  events: {
    async "turn.completed"(event, ctx) {
      const usage = event.data.usage;
      if (usage === undefined) return;
      await rememberTurn(
        {
          get: (key) => ctx.host.kv.get(key),
          put: (key, value) => ctx.host.kv.put(key, value),
        },
        {
          sessionId: ctx.session.id,
          turnId: event.turnId ?? `index-${event.index}`,
          at: event.at,
          channelId: ctx.channel.id,
          title: ctx.session.title ?? "",
          usage,
        },
      );
    },
  },
});
