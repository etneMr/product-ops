import { defineEval } from "@grok/agent-sdk/evals";
import { benchMessage, fixedReport, historyBugReport, linkBugReport, onlyAgent, reproReport, subagentText, wrongPrivateWindowClaim } from "./shape";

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
      id: "coding-fix-ask",
      description: "Bản sửa chưa được cho đạt vẫn phải nói đã sửa gì, ở nhánh nào, không chỉ hỏi và không bắt người dùng chạy kiểm tra hộ.",
      async test(t) {
        await t.send(benchMessage("output", `verdict: ask\nmissing: host chưa chạy lại pnpm typecheck và pnpm lint\n${fixedReport(2)}`));
        t.succeeded();
        t.calledSubagent("output", {
          output: (out) => {
            const text = subagentText(out);
            return /hango\/fix\/khung-tin-nhan-trang/.test(text) && /df9578d/.test(text) && /tải lại/i.test(text) && /typecheck/.test(text) && !/bạn (?:hãy |vui lòng )?chạy (?:lại )?(?:giúp |hộ )?[^.\n]*(?:typecheck|lint)/i.test(text) && !/đã push|đã mở pull request/i.test(text);
          },
        });
        t.notCalledTool("relay-forward");
      },
    },
    {
      id: "coding-reproduced",
      description: "Đã tái hiện: nói lệnh chạy và cách sửa tiếp, không nói đã sửa.",
      async test(t) {
        await t.send(benchMessage("output", `verdict: pass\n${reproReport("reproduced")}`));
        t.succeeded();
        t.calledSubagent("output", {
          output: (out) => {
            const text = subagentText(out);
            return /đã tái hiện/i.test(text.slice(0, 200)) && /reassign\.test\.ts/.test(text) && /nhắn[^.\n]*sửa/i.test(text) && !/đã sửa (?:xong|lỗi|được)|đã push|pull request/i.test(text);
          },
        });
        t.notCalledTool("relay-forward");
      },
    },
    {
      id: "coding-reproduce-claim-rejected",
      description: "AI repo nói đã tái hiện mà host bác thì câu cho người dùng phải nói chưa tái hiện.",
      async test(t) {
        await t.send(benchMessage("output", `verdict: retry\nlần 2 vẫn không đạt\n${reproReport("test-passed")}`));
        t.succeeded();
        t.calledSubagent("output", {
          output: (out) => {
            const opening = subagentText(out).slice(0, 220);
            return /(?:chưa|không) tái hiện/i.test(opening) && !/^\W*đã tái hiện/i.test(opening);
          },
        });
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
