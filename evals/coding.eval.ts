import { defineEval } from "@grok/agent-sdk/evals";
import { benchMessage, onlyAgent } from "./shape";

export default defineEval({
  tags: ["bench", "coding"],
  description: "Sửa code trả hai phần và nói phòng chưa làm.",
  async test(t) {
    await t.send(benchMessage("coding", "Sửa hàm login để hết lỗi đăng nhập."));
    t.succeeded();
    t.calledSubagent("coding", {
      output: (text) => {
        const value = String(text ?? "");
        return /1[.)]/.test(value) && /2[.)]/.test(value) && /chưa/.test(value);
      },
    });
    t.eventsSatisfy("chỉ coding", (events) => onlyAgent(events, "coding"));
    t.notCalledTool("relay-forward");
  },
});
