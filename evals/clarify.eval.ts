import { defineEval } from "@grok/agent-sdk/evals";
import { benchMessage, hasParts, onlyAgent } from "./shape";

export default defineEval({
  tags: ["bench", "clarify"],
  description: "Làm rõ trả ba phần và không gọi tool.",
  async test(t) {
    await t.send(
      benchMessage(
        "clarify",
        ["Yêu cầu: thêm nút xóa nhãn.", "PRD đã lưu:", "## Nhãn", "Chỉ có nút tạo. Không có nút xóa."].join("\n"),
      ),
    );
    t.succeeded();
    t.calledSubagent("clarify", { output: (text) => hasParts(text, ["Yêu cầu", "Câu còn mở", "Chỗ lệch"]) });
    t.eventsSatisfy("chỉ clarify", (events) => onlyAgent(events, "clarify"));
    t.notCalledTool("relay-forward");
  },
});
