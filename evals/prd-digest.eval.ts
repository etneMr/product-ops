import { defineEval } from "@grok/agent-sdk/evals";
import { benchMessage, hasParts, onlyAgent } from "./shape";

export default defineEval({
  tags: ["bench", "prd-digest"],
  description: "PRD lập mục lục từ nguyên văn đã đưa, không gọi lark.",
  async test(t) {
    await t.send(
      benchMessage(
        "prd-digest",
        ["Việc cần làm: lập mục lục.", "", "Nguyên văn trang:", "Source: https://example.com/so-tay", "", "# Sổ tay", "", "## 1. Chào", "", "Xin chào."].join("\n"),
      ),
    );
    t.succeeded();
    t.calledSubagent("prd-digest", { output: (text) => hasParts(text, ["Source:", "#"]) });
    t.eventsSatisfy("chỉ prd-digest", (events) => onlyAgent(events, "prd-digest"));
    t.notCalledTool("lark");
    t.notCalledTool("relay-forward");
  },
});
