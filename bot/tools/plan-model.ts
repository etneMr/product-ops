import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { callerIs } from "../lib/caller";
import { loadPlanModel, requestPlanModel } from "../lib/plan-model";

export default defineTool({
  description:
    "Chỉ subagent có model riêng được gọi, với agent là tên của chính nó. Gửi nguyên văn bản giao tới model đã cấu hình (Claude, Codex hoặc API) và trả câu trả lời.",
  inputSchema: z.object({
    agent: z.string().regex(/^[a-z][a-z0-9-]*$/),
    request: z.string().min(1),
  }),
  effect: "write",
  async execute({ agent, request }, ctx) {
    let config;
    try {
      config = loadPlanModel(agent);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Config model lỗi." };
    }
    if (config === undefined) return { ok: false, error: `${agent} chưa bật model riêng.` };
    if (!(await callerIs(ctx, agent))) {
      return { ok: false, error: `plan-model chỉ dành cho subagent ${agent} đang chạy.` };
    }
    try {
      return { ok: true, text: await requestPlanModel(agent, config, request) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Model gặp lỗi." };
    }
  },
});
