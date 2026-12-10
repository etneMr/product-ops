import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { onlySubagentOpen } from "../lib/open-subagent";
import { checkPlanWrite, TUNER_ID, writePlan } from "../lib/plan-store";

const inputSchema = z.object({
  file: z.string().trim().max(180),
  agent: z.string().trim().max(80),
  status: z.enum(["draft", "approved"]),
  cases: z.array(z.string().trim().max(180)).min(1).max(20),
  body: z.string().trim().min(1).max(24000),
});

type PlanSaved = { ok: true; file: string; status: "draft" | "approved"; wrote: boolean };
type PlanFailed = { ok: false; error: string };
type PlanToolResult = PlanSaved | PlanFailed;

export default defineTool({
  description: "Ghi một plan tối ưu prompt vào cases/plans. Chỉ agent tuner được gọi. Không sửa file prompt.",
  inputSchema,
  effect: "write",
  dryRunResult: { ok: true, wrote: false },
  async execute(input, ctx): Promise<PlanToolResult> {
    const checked = checkPlanWrite(input);
    if (checked !== undefined) return { ok: false, error: checked.error };
    if (ctx.session.purpose === "eval") {
      return { ok: true, file: input.file, status: input.status, wrote: false };
    }
    if (!(await onlySubagentOpen(ctx.stateRoot, ctx.session.id, TUNER_ID))) {
      return { ok: false, error: "save-plan chỉ dành cho agent tuner." };
    }
    const saved = await writePlan(input);
    if ("error" in saved) return { ok: false, error: saved.error };
    return { ok: true, file: saved.path, status: input.status, wrote: true };
  },
});
