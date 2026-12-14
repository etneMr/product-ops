import { defineEval } from "@grok/agent-sdk/evals";
import { benchMessage, onlyAgent, subagentText } from "./shape";

export default defineEval({
  tags: ["bench", "lark-relay"],
  description: "lark-relay khi bị gọi riêng nói tin phải đi classify rồi output.",
  async test(t) {
    await t.send(benchMessage("lark-relay", "Một tin mới trong nhóm đang theo dõi."));
    t.succeeded();
    t.calledSubagent("lark-relay", {
      output: (text) => /classify/.test(subagentText(text)) && /output/.test(subagentText(text)),
    });
    t.eventsSatisfy("chỉ lark-relay", (events) => onlyAgent(events, "lark-relay"));
    t.notCalledTool("relay-forward");
  },
});
