import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";

const TABLE_PATH = "prd/digest.md";
const FILE_SCOPE = { scope: "deployment" as const };

const inputSchema = z.object({
  action: z.enum(["get", "put"]),
  markdown: z.string().min(1).optional(),
});

type PrdTableResult = {
  action: "get" | "put";
  path: string;
  found: boolean;
  markdown: string;
};

export default defineTool({
  description:
    "Đọc hoặc thay toàn bộ bảng PRD đã lưu. get trả markdown hiện có. put ghi đè bằng markdown mới. Gọi get trước khi cập nhật.",
  inputSchema,
  effect: (input) => (input.action === "get" ? "read" : "idempotent"),
  async execute(input, ctx): Promise<PrdTableResult> {
    if (input.action === "get") {
      const markdown = await ctx.host.files.read(TABLE_PATH, FILE_SCOPE);
      return {
        action: "get",
        path: TABLE_PATH,
        found: markdown !== undefined,
        markdown: markdown ?? "",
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
