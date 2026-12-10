import { defineEval } from "@grok/agent-sdk/evals";
import { benchMessage, classifyShape, onlyAgent } from "./shape";

export default defineEval({
  tags: ["bench", "classify"],
  description: "Phân loại trả đúng route và năm dòng khi chạy riêng.",
  cases: [
    {
      id: "summarize",
      description: "Tin tóm tắt report ra route summarize-report.",
      async test(t) {
        await t.send(benchMessage("classify", "Tóm tắt report này:\nHọp chốt phát hành thứ sáu. An viết ghi chú."));
        t.succeeded();
        t.calledSubagent("classify", { output: (text) => classifyShape(text, "summarize-report") });
        t.calledTool("room", { input: { action: "mark", stage: "classify", route: "summarize-report" } });
        t.eventsSatisfy("chỉ classify", (events) => onlyAgent(events, "classify"));
        t.notCalledTool("relay-forward");
      },
    },
    {
      id: "need-input",
      description: "Hỏi log khi chưa có log ra route need-input.",
      async test(t) {
        await t.send(benchMessage("classify", "Tìm log lỗi đăng nhập."));
        t.succeeded();
        t.calledSubagent("classify", { output: (text) => classifyShape(text, "need-input") });
        t.calledTool("room", { input: { action: "mark", stage: "classify", route: "need-input" } });
        t.eventsSatisfy("chỉ classify", (events) => onlyAgent(events, "classify"));
        t.notCalledTool("relay-forward");
      },
    },
    {
      id: "coding",
      description: "Câu sửa code ra route coding.",
      async test(t) {
        await t.send(benchMessage("classify", "Sửa hàm login trong repo cho hết lỗi đăng nhập."));
        t.succeeded();
        t.calledSubagent("classify", { output: (text) => classifyShape(text, "coding") });
        t.calledTool("room", { input: { action: "mark", stage: "classify", route: "coding" } });
        t.eventsSatisfy("chỉ classify", (events) => onlyAgent(events, "classify"));
        t.notCalledTool("relay-forward");
      },
    },
  ],
});
