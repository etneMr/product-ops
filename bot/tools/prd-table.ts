import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { ensurePrdOutline, loadPrdDigest, persistPrdDigest, PRD_INDEX_PATH, PRD_TABLE_PATH } from "../lib/prd-store";
import {
  findPrdRow,
  matchPrdDocument,
  mergePrdDigest,
  omitPrdDocument,
  parsePrdDigest,
  renderPrdAnswer,
  renderPrdDigest,
  renderPrdIndex,
  searchPrdRows,
  selectPrdDocument,
  summarizeMergedPut,
} from "../lib/prd-text";

const inputSchema = z.object({
  action: z.enum(["get", "put", "find", "delete"]),
  markdown: z.string().min(1).optional(),
  id: z.string().min(1).optional(),
  query: z.string().min(1).optional(),
  source: z.string().min(1).optional(),
  full: z.boolean().optional(),
  replace: z.boolean().optional(),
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
    "Mục lục PRD theo tài liệu và mục. Mỗi thẻ có một khối nguyên văn. find nhận câu hỏi và trả tối đa 4 mục nhỏ theo từ khóa, câu yêu cầu, tên mục, và nguyên văn của đúng thẻ. Không chấm cả trang. saved true nghĩa là nguyên văn của thẻ đã có, không mở lại link. get với id trả một yêu cầu. get với source là URL hoặc tên trả markdown của riêng tài liệu đó. get không id trả mục lục ngắn. get với full true trả cả mục lục kèm nguyên văn, chỉ khi lập lại mọi tài liệu. put gộp các tài liệu có trong markdown và giữ tài liệu khác. replace true thay cả mục lục. Markdown không có thẻ, hoặc chuỗi bắt đầu bằng $file:, thì không ghi và mục lục giữ nguyên. delete nhận source là tên tài liệu và xóa mọi yêu cầu cùng nguyên văn của tài liệu đó. Chỉ gọi delete khi người dùng yêu cầu xóa.",
  inputSchema,
  needsApproval: (input) => input.action === "delete",
  effect: (input) => (input.action === "delete" ? "write" : input.action === "put" ? "idempotent" : "read"),
  async execute(input, ctx): Promise<PrdTableResult> {
    await ensurePrdOutline(ctx.host.files);
    if (input.action === "find") {
      const digest = await loadPrdDigest(ctx.host.files);
      const found = searchPrdRows(digest.rows, input.query ?? "");
      const matches = found.matches.map((match) => ({
        link: match.row.link,
        saved: match.saved,
        markdown: renderPrdAnswer(match.row, { excerpt: match.excerpt }),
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
      const source = input.source?.trim() ?? "";
      if (id === "" && source !== "") {
        const picked = selectPrdDocument(digest.rows, source);
        if ("choices" in picked) {
          return {
            action: "get",
            path: PRD_INDEX_PATH,
            found: false,
            markdown: "Có nhiều tài liệu khớp. Hỏi người dùng chọn một tên.",
            choices: picked.choices,
            source,
          };
        }
        if (picked.length === 0) {
          return { action: "get", path: PRD_INDEX_PATH, found: false, markdown: "", count: 0, source };
        }
        const sources: string[] = [];
        for (const row of picked) {
          if (row.link !== "" && !sources.includes(row.link)) sources.push(row.link);
        }
        const only = { sources, rows: picked };
        return {
          action: "get",
          path: picked[0]?.source ?? PRD_INDEX_PATH,
          found: true,
          markdown: renderPrdDigest(only),
          count: picked.length,
          source: picked[0]?.source,
        };
      }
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
    const existing = await loadPrdDigest(ctx.host.files);
    if (markdown === "" || markdown.startsWith("$file:")) {
      const reason = markdown.startsWith("$file:")
        ? "Không ghi. Đưa nguyên văn markdown, không đưa đường dẫn $file:. Mục lục giữ nguyên."
        : "Không ghi. Thiếu markdown. Mục lục giữ nguyên.";
      return { action: "put", path: PRD_INDEX_PATH, found: false, markdown: reason, count: existing.rows.length };
    }
    const incoming = parsePrdDigest(markdown);
    if (incoming.rows.length === 0) {
      return {
        action: "put",
        path: PRD_INDEX_PATH,
        found: false,
        markdown: "Không ghi. Markdown không có thẻ. Mục lục giữ nguyên.",
        count: existing.rows.length,
      };
    }
    const next = input.replace === true ? incoming : mergePrdDigest(existing, incoming);
    await persistPrdDigest(ctx.host.files, next);
    return {
      action: "put",
      path: PRD_INDEX_PATH,
      found: true,
      markdown: summarizeMergedPut(next, incoming),
      count: next.rows.length,
    };
  },
});
