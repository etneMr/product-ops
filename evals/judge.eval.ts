import { defineEval } from "@grok/agent-sdk/evals";
import { benchMessage, judgeShape, onlyAgent } from "./shape";

export default defineEval({
  tags: ["bench", "judge"],
  description: "Kiểm tra trả verdict và note từ bản chuyên môn đã đưa.",
  async test(t) {
    await t.send(
      benchMessage(
        "judge",
        [
          "route: summarize-report",
          "lần: 1",
          "",
          "Bản chuyên môn:",
          "1. Chủ đề: họp phát hành.",
          "2. Quyết định đã chốt: phát hành thứ sáu.",
          "3. Việc còn mở: An viết ghi chú.",
          "4. Câu hỏi chưa được trả lời: không.",
          "5. Tóm tắt: Họp chốt phát hành thứ sáu, An viết ghi chú.",
        ].join("\n"),
      ),
    );
    t.succeeded();
    t.calledSubagent("judge", { output: (text) => judgeShape(text) });
    t.calledTool("room", { input: { action: "mark", stage: "judge" } });
    t.eventsSatisfy("chỉ judge", (events) => onlyAgent(events, "judge"));
    t.notCalledTool("relay-forward");
  },
});
