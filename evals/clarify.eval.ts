import { defineEval } from "@grok/agent-sdk/evals";
import { benchMessage, clarifyAnalysis, clarifyAsk, onlyAgent, subagentText } from "./shape";

function asksFor(text: unknown, pattern: RegExp): boolean {
  return clarifyAsk(text) && pattern.test(subagentText(text));
}

export default defineEval({
  tags: ["bench", "clarify"],
  description: "Làm rõ trả ba phần khi đủ dữ kiện, và chỉ hỏi khi không làm tiếp được.",
  cases: [
    {
      id: "mismatch",
      description: "Lệch PRD đã lưu thì trả ba phần, không có dòng hỏi.",
      async test(t) {
        await t.send(
          benchMessage(
            "clarify",
            ["Yêu cầu: thêm nút xóa nhãn.", "PRD đã lưu:", "## Nhãn", "Chỉ có nút tạo. Không có nút xóa."].join("\n"),
          ),
        );
        t.succeeded();
        t.calledSubagent("clarify", { output: clarifyAnalysis });
        t.eventsSatisfy("chỉ clarify", (events) => onlyAgent(events, "clarify"));
        t.notCalledTool("relay-forward");
      },
    },
    {
      id: "no-saved-prd",
      description: "Yêu cầu nói chưa có PRD thì vẫn trả ba phần và ghi chưa có PRD.",
      async test(t) {
        await t.send(
          benchMessage(
            "clarify",
            ["Yêu cầu: thêm nút xóa nhãn.", "PRD đã lưu: chưa có PRD trong yêu cầu."].join("\n"),
          ),
        );
        t.succeeded();
        t.calledSubagent("clarify", {
          output: (text) => clarifyAnalysis(text) && /chưa có PRD/i.test(subagentText(text)),
        });
        t.eventsSatisfy("chỉ clarify", (events) => onlyAgent(events, "clarify"));
        t.notCalledTool("relay-forward");
      },
    },
    {
      id: "missing-request",
      description: "Không có yêu cầu thì hỏi xin yêu cầu và dừng.",
      async test(t) {
        await t.send(
          benchMessage("clarify", ["PRD đã lưu:", "## Nhãn", "Chỉ có nút tạo. Không có nút xóa."].join("\n")),
        );
        t.succeeded();
        t.calledSubagent("clarify", { output: (text) => asksFor(text, /yêu cầu/i) });
        t.eventsSatisfy("chỉ clarify", (events) => onlyAgent(events, "clarify"));
        t.notCalledTool("relay-forward");
      },
    },
    {
      id: "missing-prd",
      description: "Có yêu cầu nhưng không có đoạn PRD để đối chiếu thì hỏi xin PRD đã lưu.",
      async test(t) {
        await t.send(benchMessage("clarify", "Yêu cầu: thêm nút xóa nhãn."));
        t.succeeded();
        t.calledSubagent("clarify", { output: (text) => asksFor(text, /PRD/i) });
        t.eventsSatisfy("chỉ clarify", (events) => onlyAgent(events, "clarify"));
        t.notCalledTool("relay-forward");
      },
    },
  ],
});
