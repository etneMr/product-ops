import { defineEval } from "@grok/agent-sdk/evals";
import { claudeOnly } from "../bot/lib/claude-models";
import { loadPlanModel } from "../bot/lib/plan-model";
import { CLASSIFY_CASES } from "./classify-cases";
import { benchMessage, classifyShape, onlyAgent } from "./shape";

// Khi classify bật model riêng, lượt Cursor chỉ được chuyển tiếp qua plan-model đúng một lần.
const planModel = !claudeOnly() && loadPlanModel("classify") !== undefined;

export default defineEval({
  tags: ["bench", "classify"],
  description: "Phân loại trả đúng route và năm dòng khi chạy riêng. Case dùng chung với npm run cases:classify.",
  cases: CLASSIFY_CASES.map((item) => ({
    id: item.id,
    description: item.why,
    async test(t) {
      await t.send(benchMessage("classify", item.input));
      t.succeeded();
      t.calledSubagent("classify", { output: (text) => classifyShape(text, item.route) });
      t.calledTool("room", { input: { action: "mark", stage: "classify", route: item.route } });
      if (planModel) t.calledTool("plan-model", { input: { agent: "classify" }, count: 1 });
      t.eventsSatisfy("chỉ classify", (events) => onlyAgent(events, "classify"));
      t.notCalledTool("relay-forward");
    },
  })),
});
