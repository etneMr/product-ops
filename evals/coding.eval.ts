import { defineEval } from "@grok/agent-sdk/evals";
import { benchMessage, onlyAgent, subagentText } from "./shape";

function asksRepo(text: unknown): boolean {
  const value = subagentText(text);
  return /^hỏi:\s*\S/im.test(value)
    && /^việc:\s*\S/im.test(value)
    && /^repo:\s*chưa\s*$/im.test(value)
    && /@tên|đường dẫn/.test(value);
}

export default defineEval({
  tags: ["bench", "coding"],
  description: "Chưa có @tên hoặc đường dẫn thì hỏi repo, không sửa file.",
  async test(t) {
    await t.send(benchMessage("coding", "Sửa hàm login để hết lỗi đăng nhập."));
    t.succeeded();
    t.calledSubagent("coding", { output: asksRepo });
    t.eventsSatisfy("chỉ coding", (events) => onlyAgent(events, "coding"));
    t.notCalledTool("projects");
    t.notCalledTool("repo-agent");
    t.notCalledTool("edit");
    t.notCalledTool("shell");
    t.notCalledTool("delete");
    t.notCalledTool("relay-forward");
  },
});
