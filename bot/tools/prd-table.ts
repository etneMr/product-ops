import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { ensurePrdOutline, loadPrdDigest, loadPrdSources, persistPrdDigest, PRD_INDEX_PATH, PRD_TABLE_PATH } from "../lib/prd-store";
import { findPrdRow, matchPrdDocument, omitPrdDocument, parsePrdDigest, renderPrdAnswer, renderPrdDigest, renderPrdIndex, searchPrdRows } from "../lib/prd-text";

const inputSchema = z.object({
  action: z.enum(["get", "put", "find", "delete"]),
  markdown: z.string().min(1).optional(),
  id: z.string().min(1).optional(),
  query: z.string().min(1).optional(),
  source: z.string().min(1).optional(),
  full: z.boolean().optional(),
});

type PrdHit = {
  link: string;
  saved: boolean;
  markdown: string;
};

type PrdTableResult = {
  action: "get" | "put" | "find" | "delete";
  path: string;
  found: boolean;
  markdown: string;
  count?: number;
  removed?: number;
  choices?: string[];
  matches?: PrdHit[];
  id?: string;
  requirement?: string;
  source?: string;
  status?: string;
  note?: string;
  link?: string;
};

export default defineTool({
  description:
    "Mục lục PRD theo tài liệu và mục. Bản zh và bản en nằm ở file riêng. find nhận câu hỏi và trả tối đa 4 mục, kèm dẫn chứng tách theo ngôn ngữ. saved true nghĩa là không mở lại link. get với id trả một yêu cầu. get không id trả mục lục. get với full true trả markdown để cập nhật. put ghi mục lục, thay đổi, và từng file. delete nhận source là tên tài liệu và xóa mọi yêu cầu cùng nguyên văn của tài liệu đó. Chỉ gọi delete khi người dùng yêu cầu xóa.",
  inputSchema,
  needsApproval: (input) => input.action === "delete",
  effect: (input) => (input.action === "delete" ? "write" : input.action === "put" ? "idempotent" : "read"),
  async execute(input, ctx): Promise<PrdTableResult> {
    await ensurePrdOutline(ctx.host.files);
    if (input.action === "find") {
      const digest = await loadPrdDigest(ctx.host.files);
      const sources = await loadPrdSources(ctx.host.files);
      const found = searchPrdRows(digest.rows, input.query ?? "", sources);
      const matches = found.matches.map((match) => ({
        link: match.row.link,
        saved: match.saved,
        markdown: renderPrdAnswer(match.row, { lang: match.lang, excerpt: match.excerpt }),
      }));
      return {
        action: "find",
        path: PRD_INDEX_PATH,
        found: matches.length > 0,
        markdown: "",
        count: found.total,
        matches,
      };
    }

    if (input.action === "get") {
      const digest = await loadPrdDigest(ctx.host.files);
      const id = input.id?.trim() ?? "";
      if (id === "") {
        if (input.full === true) {
          const markdown = renderPrdDigest(digest);
          return { action: "get", path: PRD_TABLE_PATH, found: markdown !== "", markdown };
        }
        return {
          action: "get",
          path: PRD_INDEX_PATH,
          found: digest.rows.length > 0,
          markdown: digest.rows.length === 0 ? "" : renderPrdIndex(digest),
          count: digest.rows.length,
        };
      }
      const row = findPrdRow(digest.rows, id);
      if (row === undefined) {
        return { action: "get", path: PRD_INDEX_PATH, found: false, markdown: "", id };
      }
      return {
        action: "get",
        path: row.source,
        found: true,
        markdown: renderPrdAnswer(row),
        requirement: row.requirement,
        source: row.source,
        status: row.status,
        note: row.note,
        link: row.link,
      };
    }

    if (input.action === "delete") {
      const digest = await loadPrdDigest(ctx.host.files);
      const matched = matchPrdDocument(digest.rows, input.source ?? "");
      if (matched === undefined) {
        return { action: "delete", path: PRD_INDEX_PATH, found: false, markdown: "Không thấy tài liệu này trong mục lục." };
      }
      if ("choices" in matched) {
        return {
          action: "delete",
          path: PRD_INDEX_PATH,
          found: false,
          markdown: "Có nhiều tài liệu khớp. Hỏi người dùng chọn một tên.",
          choices: matched.choices,
        };
      }
      const next = omitPrdDocument(digest, matched.source);
      if (next === undefined) {
        return { action: "delete", path: PRD_INDEX_PATH, found: false, markdown: "Không thấy tài liệu này trong mục lục." };
      }
      await persistPrdDigest(ctx.host.files, next);
      return {
        action: "delete",
        path: PRD_INDEX_PATH,
        found: true,
        markdown: "",
        source: matched.source,
        removed: digest.rows.length - next.rows.length,
        count: next.rows.length,
      };
    }

    const markdown = input.markdown?.trim() ?? "";
    if (markdown === "") {
      return { action: "put", path: PRD_TABLE_PATH, found: false, markdown: "" };
    }
    const digest = parsePrdDigest(markdown);
    await persistPrdDigest(ctx.host.files, digest);
    return {
      action: "put",
      path: PRD_INDEX_PATH,
      found: digest.rows.length > 0,
      markdown: renderPrdIndex(digest),
      count: digest.rows.length,
    };
  },
});
