import { defineEval } from "@grok/agent-sdk/evals";
import { benchMessage, historyBugReport, linkBugReport, onlyAgent, subagentText, wrongPrivateWindowClaim } from "./shape";

/** Tin Lark về bug: ngắn, có bản phát hành và cách thử nhanh, không có file, số dòng hay code. */
function shortBugReply(output: unknown): boolean {
  const text = subagentText(output);
  const words = text.split(/\s+/).filter(Boolean).length;
  const hasCode = /\.(tsx?|jsx?|mjs|go|py)\b|<a\b|allowAutoLink|case "link"/.test(text);
  return words > 30 && words <= 190 && !hasCode && /1\.4\.19/.test(text) && /tải lại/i.test(text) && /chưa/i.test(text);
}

/** Người báo hỏi hai câu: tin mở đầu bằng câu trả lời, giữ khả năng trùng mã thiết bị, không hỏi lại điều đã biết. */
function answersReporter(output: unknown): boolean {
  const text = subagentText(output);
  const opening = text.split(/\s+/).filter(Boolean).slice(0, 60).join(" ");
  const words = text.split(/\s+/).filter(Boolean).length;
  const reasks = /(cần biết|cho biết|xác nhận|gửi thêm)[^.\n]*(có gửi|có truyền|có kèm)[^.\n]*(authKey|hội viên)/i.test(text);
  return words <= 190
    && /bình thường|cơ chế|cách hệ thống/i.test(opening)
    && /cách ly/i.test(opening)
    && /trùng|bị nhận là một|nhận nhầm/i.test(text)
    && !/\.(tsx?|go)\b/.test(text)
    && !reasks
    && !wrongPrivateWindowClaim(text);
}

export default defineEval({
  tags: ["bench", "output"],
  description: "Đầu ra viết câu người dùng thấy và không gửi Lark.",
  cases: [
    {
      id: "fyi",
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
    },
    {
      id: "check-bug-short",
      description: "Bản điều tra dài thành tin Lark ngắn: kết luận, khả năng, thử nhanh; không file, dòng, code.",
      async test(t) {
        await t.send(benchMessage("output", `verdict: pass\n${linkBugReport({ complete: true })}`));
        t.succeeded();
        t.calledSubagent("output", { output: shortBugReply });
        t.eventsSatisfy("chỉ output", (events) => onlyAgent(events, "output"));
        t.notCalledTool("relay-forward");
      },
    },
    {
      id: "check-bug-answers",
      description: "Người báo hỏi hai câu thì tin mở đầu bằng câu trả lời, vẫn ngắn, không rơi khả năng nào.",
      async test(t) {
        await t.send(benchMessage("output", `verdict: pass\n${historyBugReport({ answers: true })}`));
        t.succeeded();
        t.calledSubagent("output", { output: answersReporter });
        t.eventsSatisfy("chỉ output", (events) => onlyAgent(events, "output"));
        t.notCalledTool("relay-forward");
      },
    },
  ],
});
