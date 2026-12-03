import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { findPrdRow, parsePrdDigest } from "../lib/prd-text";

const TABLE_PATH = "prd/digest.md";
const FILE_SCOPE = { scope: "deployment" as const };

const inputSchema = z.object({
  action: z.enum(["get", "put"]),
  markdown: z.string().min(1).optional(),
  id: z.string().min(1).optional(),
});

type PrdTableResult = {
  action: "get" | "put";
  path: string;
  found: boolean;
  markdown: string;
  id?: string;
  requirement?: string;
  source?: string;
  status?: string;
  note?: string;
  link?: string;
};

export default defineTool({
  description:
    "Đọc hoặc thay bảng PRD đã lưu. get không có id trả cả markdown. get với id, kể cả dạng @R15 hoặc @prd:R15, chỉ trả một yêu cầu. put ghi đè bằng markdown mới. Gọi get không id trước khi cập nhật cả bảng.",
  inputSchema,
  effect: (input) => (input.action === "get" ? "read" : "idempotent"),
  async execute(input, ctx): Promise<PrdTableResult> {
    if (input.action === "get") {
      const markdown = (await ctx.host.files.read(TABLE_PATH, FILE_SCOPE)) ?? "";
      const id = input.id?.trim() ?? "";
      if (id === "") {
        return {
          action: "get",
          path: TABLE_PATH,
          found: markdown !== "",
          markdown,
        };
      }
      const row = findPrdRow(parsePrdDigest(markdown).rows, id);
      if (row === undefined) {
        return { action: "get", path: TABLE_PATH, found: false, markdown: "", id };
      }
      return {
        action: "get",
        path: TABLE_PATH,
        found: true,
        markdown: `| ${row.id} | ${row.requirement} | ${row.source} | ${row.status} | ${row.note} | ${row.link} |`,
        id: row.id,
        requirement: row.requirement,
        source: row.source,
        status: row.status,
        note: row.note,
        link: row.link,
      };
    }

    const markdown = input.markdown?.trim() ?? "";
    if (markdown === "") {
      return {
        action: "put",
        path: TABLE_PATH,
        found: false,
        markdown: "",
      };
    }
    await ctx.host.files.write(TABLE_PATH, markdown, FILE_SCOPE);
    return {
      action: "put",
      path: TABLE_PATH,
      found: true,
      markdown,
    };
  },
});
