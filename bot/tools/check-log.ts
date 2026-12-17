import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { runKey } from "../lib/caller";
import { formatRow, GRAFANA_CONNECTION, GRAFANA_SERVICES, lookupLogs } from "../lib/investigate/grafana";
import { budgetFor } from "../lib/investigate/grafana-guard";

export default defineTool({
  description:
    "Tra log production bản refactor (Grafana/Loki), chỉ đọc, không đếm. Đưa service (1–2 service backend liên quan nhất) và find là các id (conversation, visitor, request_id, trace) hoặc một tên sự kiện kèm cid. Thời điểm lấy từ at (ISO có múi giờ) hoặc từ id dạng snowflake. Không có minutes thì dừng ở lát 10 phút đầu tiên có dòng. Mỗi cuộc trò chuyện chỉ có 6 query tìm trong 5 phút. Trả dòng log đã che PII, kèm các khoảng chưa đọc.",
  inputSchema: z.object({
    service: z.array(z.enum(GRAFANA_SERVICES)).min(1).max(2),
    find: z.array(z.string().min(6).max(128)).min(1).max(4),
    cid: z.string().regex(/^\d{1,10}$/).optional(),
    at: z.string().max(40).optional(),
    minutes: z.number().int().min(1).max(60).optional(),
  }),
  effect: "read",
  async execute(input, ctx) {
    if (!ctx.host.mcp.names().includes(GRAFANA_CONNECTION)) {
      return { ok: false, error: "Chưa cấu hình Grafana (BIFROST_API_KEY trong .env.local)." };
    }
    try {
      const { rows, ...found } = await lookupLogs(ctx.host.mcp, input, { budget: budgetFor(runKey(ctx.session)) });
      return { ok: true, ...found, lines: rows.map(formatRow) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
});
