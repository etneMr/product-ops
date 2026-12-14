import { defineEval } from "@grok/agent-sdk/evals";
import { benchMessage, hasParts, onlyAgent } from "./shape";

const LABELS = ["Chủ đề", "Quyết định", "Việc còn mở", "Câu hỏi", "Tóm tắt"];

export default defineEval({
  tags: ["bench", "summarize-report"],
  description: "Tóm tắt trả năm phần từ hội thoại đã đưa.",
  async test(t) {
    await t.send(benchMessage("summarize-report", "Họp chốt phát hành thứ sáu. An viết ghi chú. Chưa chốt giờ."));
    t.succeeded();
    t.calledSubagent("summarize-report", { output: (text) => hasParts(text, LABELS) });
    t.eventsSatisfy("chỉ summarize-report", (events) => onlyAgent(events, "summarize-report"));
    t.notCalledTool("glob");
    t.notCalledTool("grep");
    t.notCalledTool("read");
    t.notCalledTool("lark");
    t.notCalledTool("relay-forward");
  },
});
