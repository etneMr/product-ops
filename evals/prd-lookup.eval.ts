import { defineEval, includes, satisfies, type EvalTestContext } from "@grok/agent-sdk/evals";
import { HAN, OTHER_ROUTE, PRD_CASES } from "./prd-cases";
import { calledToolCount } from "./shape";

const phase = process.env.PRD_EVAL;
const NEEDS_FAKE = "cần kho PRD giả, chạy bằng node scripts/prd-eval.mjs";

export default defineEval({
  tags: ["prd-lookup"],
  cases: [
    ...PRD_CASES.map((item) => ({
      id: item.id,
      description: item.why,
      async test(t: EvalTestContext) {
        if (phase !== item.phase) t.skip(NEEDS_FAKE);
        await t.send(item.message);
        t.succeeded();
        for (const tool of item.called) t.calledTool(tool);
        for (const tool of item.notCalled) t.notCalledTool(tool);
        t.notEvent("subagent.called");
        t.eventsSatisfy("không gọi lại cùng một tool tra", (events) => calledToolCount(events, "search_requirements") <= 1 && calledToolCount(events, "prd-table") <= 1);
        for (const pattern of item.reply) t.check(t.reply, includes(pattern));
        for (const pattern of [HAN, ...(item.notReply ?? [])]) t.check(t.reply, satisfies((value) => !pattern.test(String(value)), `không có ${pattern}`));
      },
    })),
    {
      id: OTHER_ROUTE.id,
      description: OTHER_ROUTE.why,
      async test(t) {
        if (phase !== OTHER_ROUTE.phase) t.skip(NEEDS_FAKE);
        await t.send(OTHER_ROUTE.message);
        t.succeeded();
        t.calledSubagent("classify");
        t.calledSubagent("summarize-report");
        t.notCalledTool("prd-table");
      },
    },
  ],
});
