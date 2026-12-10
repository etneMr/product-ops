import { defineEval } from "@grok/agent-sdk/evals";
import { benchMessage, hasParts, onlyAgent } from "./shape";

const LABELS = ["Ngữ cảnh", "Log liên quan", "Kết luận", "Thiếu gì"];

export default defineEval({
  tags: ["bench", "find-bug"],
  description: "Tìm log trả bốn phần từ log đã đưa.",
  async test(t) {
    await t.send(
      benchMessage(
        "find-bug",
        ["Ngữ cảnh: đăng nhập thất bại.", "Log:", "2026-12-10 ERROR auth failed user=an request_id=req_1"].join("\n"),
      ),
    );
    t.succeeded();
    t.calledSubagent("find-bug", { output: (text) => hasParts(text, LABELS) });
    t.eventsSatisfy("chỉ find-bug", (events) => onlyAgent(events, "find-bug"));
    t.notCalledTool("relay-forward");
  },
});
