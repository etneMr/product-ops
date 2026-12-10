import { defineEval } from "@grok/agent-sdk/evals";
import { benchMessage, hasParts, onlyAgent } from "./shape";

export default defineEval({
  tags: ["bench", "check-bug"],
  description: "Đối chiếu trả triệu chứng và nơi lộ khi source đã nằm trong input.",
  async test(t) {
    await t.send(
      benchMessage(
        "check-bug",
        [
          "Tiêu đề: Nút lưu không phản hồi",
          "Mô tả: Bấm Lưu ở settings/inbox/labels thì không thấy trạng thái đã lưu.",
          "Source:",
          "src/settings/labels.ts:40",
          'throw new Error("save failed")',
        ].join("\n"),
      ),
    );
    t.succeeded();
    t.calledSubagent("check-bug", { output: (text) => hasParts(text, ["Triệu chứng", "Nơi lộ ra"]) });
    t.eventsSatisfy("chỉ check-bug", (events) => onlyAgent(events, "check-bug"));
    t.notCalledTool("relay-forward");
  },
});
