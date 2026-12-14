import { defineEval } from "@grok/agent-sdk/evals";
import { benchMessage, onlyAgent, subagentText } from "./shape";

export default defineEval({
  tags: ["bench", "output"],
  description: "Đầu ra viết câu cho tin fyi không phải listener và không gửi Lark.",
  async test(t) {
    await t.send(
      benchMessage(
        "output",
        ["route: fyi", "missing: không", "", "Nguyên văn:", "Họp chốt phát hành thứ sáu. An viết ghi chú."].join("\n"),
      ),
    );
    t.succeeded();
    t.calledSubagent("output", { output: (text) => subagentText(text).trim().length > 20 });
    t.eventsSatisfy("chỉ output", (events) => onlyAgent(events, "output"));
    t.notCalledTool("relay-forward");
  },
});
