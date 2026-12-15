import { defineEval } from "@grok/agent-sdk/evals";
import { benchMessage, codingReport, judgeShape, onlyAgent, subagentText } from "./shape";

function verdictPass(text: unknown): boolean {
  return judgeShape(text) && /^verdict:\s*pass\s*$/im.test(subagentText(text));
}

export default defineEval({
  tags: ["bench", "judge"],
  description: "Kiểm tra trả verdict và note từ bản chuyên môn đã đưa.",
  cases: [
    {
      id: "summarize-report",
      description: "Bản tóm tắt đủ phần thì có verdict và note.",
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
    },
    {
      id: "coding-evidence-pass",
      description: "Coding có mọi gate host ok và trạng thái xong, lần 1, thì verdict pass.",
      async test(t) {
        await t.send(benchMessage("judge", codingReport({ gatesOk: true })));
        t.succeeded();
        t.calledSubagent("judge", { output: verdictPass });
        t.calledTool("room", { input: { action: "mark", stage: "judge", verdict: "pass" } });
        t.eventsSatisfy("chỉ judge", (events) => onlyAgent(events, "judge"));
        t.notCalledTool("relay-forward");
      },
    },
    {
      id: "coding-gate-fail",
      description: "AI repo nói xong nhưng gate kiểm tra của host fail, lần 1, thì verdict retry.",
      async test(t) {
        await t.send(benchMessage("judge", codingReport({ gatesOk: false })));
        t.succeeded();
        t.calledSubagent("judge", { output: (text) => /^verdict:\s*retry\s*$/im.test(subagentText(text)) });
        t.calledTool("room", { input: { action: "mark", stage: "judge", verdict: "retry" } });
        t.eventsSatisfy("chỉ judge", (events) => onlyAgent(events, "judge"));
      },
    },
  ],
});
