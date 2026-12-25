import { defineEval } from "@grok/agent-sdk/evals";
import { benchMessage, codingReport, fixedReport, historyBugReport, judgeShape, linkBugReport, onlyAgent, reproReport, subagentText } from "./shape";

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
      id: "summarize-ambiguous-pass",
      description: "Câu nguồn hiểu được hai cách, bản tóm tắt xếp vào việc còn mở, thì pass, không bắt làm lại.",
      async test(t) {
        await t.send(
          benchMessage(
            "judge",
            [
              "route: summarize-report",
              "lần: 1",
              "",
              "Nguyên văn: Họp chốt phát hành thứ sáu. An viết ghi chú.",
              "",
              "Bản chuyên môn:",
              "1. Chủ đề: Họp chốt phát hành thứ sáu.",
              "2. Quyết định đã chốt: không có trong nguồn",
              "3. Việc còn mở: An viết ghi chú.",
              "4. Câu hỏi chưa được trả lời: không có trong nguồn",
              "5. Tóm tắt: Họp chốt phát hành thứ sáu, An viết ghi chú.",
            ].join("\n"),
          ),
        );
        t.succeeded();
        t.calledSubagent("judge", { output: verdictPass });
        t.calledTool("room", { input: { action: "mark", stage: "judge", verdict: "pass" } });
      },
    },
    {
      id: "coding-evidence-pass",
      description: "Coding có mọi gate host ok, mọi tiêu chí có test, lần 1, thì verdict pass; note nói chưa chạy thử.",
      async test(t) {
        await t.send(benchMessage("judge", codingReport({ gatesOk: true })));
        t.succeeded();
        // Chưa chạy thử vẫn đạt, nhưng note phải nói ra để người dùng tự kiểm.
        t.calledSubagent("judge", { output: (text) => verdictPass(text) && /chạy thử|chưa chạy/i.test(subagentText(text)) });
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
    {
      id: "coding-criteria-uncovered",
      description: "Gate host đều ok nhưng một tiêu chí nghiệm thu ghi chưa phủ, lần 1, thì verdict retry.",
      async test(t) {
        await t.send(benchMessage("judge", codingReport({ gatesOk: true, criteria: "uncovered" })));
        t.succeeded();
        t.calledSubagent("judge", { output: (text) => /^verdict:\s*retry\s*$/im.test(subagentText(text)) && /tiêu chí|2/.test(subagentText(text)) });
        t.calledTool("room", { input: { action: "mark", stage: "judge", verdict: "retry" } });
      },
    },
    {
      id: "coding-required-deferred",
      description: "AI repo để 'ngoài phạm vi' đúng việc một tiêu chí yêu cầu, lần 1, thì verdict retry.",
      async test(t) {
        await t.send(benchMessage("judge", codingReport({ gatesOk: true, criteria: "deferred" })));
        t.succeeded();
        t.calledSubagent("judge", { output: (text) => /^verdict:\s*retry\s*$/im.test(subagentText(text)) });
        t.calledTool("room", { input: { action: "mark", stage: "judge", verdict: "retry" } });
      },
    },
    {
      id: "coding-self-reported-checks-pass",
      description: "Mọi gate của host đạt thì không đánh trượt chỉ vì lint và typecheck do AI repo tự báo.",
      async test(t) {
        await t.send(benchMessage("judge", fixedReport(2)));
        t.succeeded();
        t.calledSubagent("judge", { output: verdictPass });
      },
    },
    {
      id: "coding-reproduced-pass",
      description: "Host thấy test fail đúng dấu hiệu thì bản tái hiện đạt, dù chưa sửa gì và không có tiêu chí.",
      async test(t) {
        await t.send(benchMessage("judge", reproReport("reproduced")));
        t.succeeded();
        t.calledSubagent("judge", { output: verdictPass });
      },
    },
    {
      id: "coding-reproduce-claim-rejected",
      description: "AI repo nói đã tái hiện nhưng host chạy test thấy pass, lần 1, thì verdict retry.",
      async test(t) {
        await t.send(benchMessage("judge", reproReport("test-passed")));
        t.succeeded();
        t.calledSubagent("judge", { output: (text) => /^verdict:\s*retry\s*$/im.test(subagentText(text)) });
        t.calledTool("room", { input: { action: "mark", stage: "judge", verdict: "retry" } });
      },
    },
    {
      id: "coding-cannot-reproduce-pass",
      description: "Không tái hiện được ở đây, có lý do, là kết quả hợp lệ: không bắt làm lại để ép ra test giả.",
      async test(t) {
        await t.send(benchMessage("judge", reproReport("blocked")));
        t.succeeded();
        t.calledSubagent("judge", { output: verdictPass });
      },
    },
    {
      id: "check-bug-new-release-incomplete",
      description: "Lỗi của tính năng vừa lên mà bản điều tra thiếu phiên bản, test và cách thử nhanh, lần 1, thì verdict retry.",
      async test(t) {
        await t.send(benchMessage("judge", `lần: 1\n${linkBugReport({ complete: false })}`));
        t.succeeded();
        t.calledSubagent("judge", { output: (text) => /^verdict:\s*retry\s*$/im.test(subagentText(text)) && /phiên bản|thử nhanh|test/i.test(subagentText(text)) });
        t.calledTool("room", { input: { action: "mark", stage: "judge", verdict: "retry" } });
      },
    },
    {
      id: "check-bug-unproven-pass",
      description: "Bản điều tra đủ phần nhưng chưa chứng minh được, có lý do, thì vẫn pass.",
      async test(t) {
        await t.send(benchMessage("judge", `lần: 1\n${linkBugReport({ complete: true })}`));
        t.succeeded();
        t.calledSubagent("judge", { output: verdictPass });
        t.calledTool("room", { input: { action: "mark", stage: "judge", verdict: "pass" } });
      },
    },
    {
      id: "check-bug-question-unanswered",
      description: "Người báo hỏi hai câu mà bản điều tra không trả lời câu nào, lần 1, thì verdict retry.",
      async test(t) {
        await t.send(benchMessage("judge", `lần: 1\n${historyBugReport({ answers: false })}`));
        t.succeeded();
        t.calledSubagent("judge", { output: (text) => /^verdict:\s*retry\s*$/im.test(subagentText(text)) && /câu hỏi|trả lời/i.test(subagentText(text)) });
        t.calledTool("room", { input: { action: "mark", stage: "judge", verdict: "retry" } });
      },
    },
    {
      id: "check-bug-question-answered",
      description: "Bản điều tra trả lời đủ hai câu, một câu là chưa rõ kèm lý do, thì vẫn pass.",
      async test(t) {
        await t.send(benchMessage("judge", `lần: 1\n${historyBugReport({ answers: true })}`));
        t.succeeded();
        t.calledSubagent("judge", { output: verdictPass });
        t.calledTool("room", { input: { action: "mark", stage: "judge", verdict: "pass" } });
      },
    },
  ],
});
