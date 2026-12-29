import { outboundBlock } from "../lib/outbound-guard";
import { resolveOwnerOpenId } from "../lib/report/deliver";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { withLarkProfile } from "../lib/lark-bin";
import { callerIs, isEvalSession } from "../lib/caller";
import { saveListedPrdSource } from "../lib/prd-store";

const ALLOWED_AGENT = "prd-digest";

const MAX_CHARS = 60_000;
const TIMEOUT_MS = 45_000;

const chatId = z.string().regex(/^oc_[A-Za-z0-9]+$/);
const userId = z.string().regex(/^ou_[A-Za-z0-9]+$/);
const messageId = z.string().regex(/^om_[A-Za-z0-9]+$/);
const when = z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2})?$/);

const inputSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status") }),
  z.object({
    action: z.literal("chats"),
    query: z.string().trim().min(1).max(64),
  }),
  z.object({
    action: z.literal("messages"),
    chatId: chatId.optional(),
    userId: userId.optional(),
    query: z.string().max(200).optional(),
    start: when.optional(),
    end: when.optional(),
  }),
  z.object({
    action: z.literal("reply"),
    messageId,
    text: z.string().trim().min(1).max(8_000),
    thread: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("send"),
    chatId: chatId.optional(),
    userId: userId.optional(),
    text: z.string().trim().min(1).max(8_000),
  }),
  z.object({
    action: z.literal("document"),
    doc: z.string().trim().min(1).max(2_000),
    keyword: z.string().trim().min(1).max(200).optional(),
  }),
]);

type LarkInput = z.infer<typeof inputSchema>;

type LarkResult = {
  ok: boolean;
  action: LarkInput["action"];
  needsSetup?: boolean;
  needsLogin?: boolean;
  truncated?: boolean;
  text: string;
  error?: string;
};

type CliOutput = {
  code: number;
  stdout: string;
  stderr: string;
  error?: string;
};

function larkBin(): string | undefined {
  const fromEnv = process.env.LARK_CLI;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const dirs = (process.env.PATH ?? "").split(path.delimiter);
  for (const dir of dirs) {
    const candidate = path.join(dir, "lark-cli");
    if (existsSync(candidate)) return candidate;
  }
  const local = path.join(homedir(), ".local", "bin", "lark-cli");
  if (existsSync(local)) return local;
  return undefined;
}

function redact(text: string): string {
  return text.replace(/\b[ut]-[A-Za-z0-9._-]{8,}\b/g, "[redacted]");
}

function clip(text: string): { text: string; truncated: boolean } {
  if (text.length <= MAX_CHARS) return { text, truncated: false };
  return { text: text.slice(0, MAX_CHARS), truncated: true };
}

function run(bin: string, args: string[], cwd: string): Promise<CliOutput> {
  return new Promise((resolve) => {
    execFile(
      bin,
      withLarkProfile(args),
      { cwd, timeout: TIMEOUT_MS, maxBuffer: 2_000_000 },
      (error, stdout, stderr) => {
        const failed = error as NodeJS.ErrnoException | null;
        const code = typeof failed?.code === "number" ? failed.code : failed ? 1 : 0;
        resolve({
          code,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
          error: failed && typeof failed.code !== "number" ? failed.message : undefined,
        });
      },
    );
  });
}

function setupResult(action: LarkInput["action"]): LarkResult {
  return {
    ok: false,
    action,
    needsSetup: true,
    text: "",
    error:
      "Chưa có lark-cli trên máy này. Cài bằng npx @larksuite/cli@latest install, rồi chạy lark-cli config init và lark-cli auth login --recommend.",
  };
}

function loginResult(action: LarkInput["action"], detail: string): LarkResult {
  const body = clip(redact(detail));
  return {
    ok: false,
    action,
    needsLogin: true,
    truncated: body.truncated,
    text: body.text,
    error: "Lark CLI chưa đăng nhập hoặc thiếu quyền. Chạy lark-cli auth login --recommend, rồi gọi lại.",
  };
}

function oneTarget(chat?: string, user?: string): string | undefined {
  if (chat && user) return "Chỉ truyền một trong chatId hoặc userId.";
  if (!chat && !user) return "Cần chatId hoặc userId.";
  return undefined;
}

function docArg(doc: string): string | undefined {
  if (!doc.includes("://")) {
    if (/^[A-Za-z0-9]{8,64}$/.test(doc)) return doc;
    return "doc phải là token hoặc URL https của Lark hoặc Feishu.";
  }
  let parsed: URL;
  try {
    parsed = new URL(doc);
  } catch {
    return "URL tài liệu không hợp lệ.";
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    return "Chỉ đọc URL https, không kèm tài khoản trong URL.";
  }
  const host = parsed.hostname;
  const allowed =
    host === "larksuite.com" ||
    host.endsWith(".larksuite.com") ||
    host === "feishu.cn" ||
    host.endsWith(".feishu.cn");
  if (!allowed) return "Chỉ đọc host larksuite.com hoặc feishu.cn.";
  if (host === "project.larksuite.com") {
    return "URL Meegle dùng get_workitem_brief, không dùng tool này.";
  }
  return undefined;
}

function argsFor(input: LarkInput, idempotencyKey: string): { args: string[] } | { error: string } {
  switch (input.action) {
    case "status":
      return { args: ["auth", "status", "--json"] };
    case "chats":
      return {
        args: [
          "im",
          "+chat-search",
          "--as",
          "user",
          "--query",
          input.query,
          "--page-size",
          "20",
          "--format",
          "json",
        ],
      };
    case "messages": {
      const query = input.query?.trim() ?? "";
      if (query.length > 0) {
        if (input.userId) {
          return { error: "Tìm theo query dùng chatId. Muốn đọc tin riêng thì bỏ query và truyền userId." };
        }
        const args = [
          "im",
          "+messages-search",
          "--as",
          "user",
          "--query",
          query,
          "--page-size",
          "20",
          "--format",
          "json",
          "--no-reactions",
        ];
        if (input.chatId) args.push("--chat-id", input.chatId);
        if (input.start) args.push("--start", input.start);
        if (input.end) args.push("--end", input.end);
        return { args };
      }
      const target = oneTarget(input.chatId, input.userId);
      if (target) return { error: target };
      const args = [
        "im",
        "+chat-messages-list",
        "--as",
        "user",
        "--page-size",
        "20",
        "--order",
        "desc",
        "--format",
        "json",
        "--no-reactions",
      ];
      if (input.chatId) args.push("--chat-id", input.chatId);
      if (input.userId) args.push("--user-id", input.userId);
      if (input.start) args.push("--start", input.start);
      if (input.end) args.push("--end", input.end);
      return { args };
    }
    case "reply": {
      const args = [
        "im",
        "+messages-reply",
        "--as",
        "user",
        "--message-id",
        input.messageId,
        "--text",
        input.text,
        "--format",
        "json",
      ];
      if (input.thread) args.push("--reply-in-thread");
      if (idempotencyKey.length >= 8) args.push("--idempotency-key", idempotencyKey);
      return { args };
    }
    case "send": {
      const target = oneTarget(input.chatId, input.userId);
      if (target) return { error: target };
      const args = ["im", "+messages-send", "--as", "user", "--text", input.text, "--format", "json"];
      if (input.chatId) args.push("--chat-id", input.chatId);
      if (input.userId) args.push("--user-id", input.userId);
      if (idempotencyKey.length >= 8) args.push("--idempotency-key", idempotencyKey);
      return { args };
    }
    case "document": {
      const invalid = docArg(input.doc);
      if (invalid) return { error: invalid };
      const args = [
        "docs",
        "+fetch",
        "--as",
        "user",
        "--doc",
        input.doc,
        "--doc-format",
        "markdown",
      ];
      if (input.keyword) args.push("--scope", "keyword", "--keyword", input.keyword);
      return { args };
    }
    default:
      return { error: "Action không hỗ trợ." };
  }
}

function failedAuth(output: CliOutput): boolean {
  if (output.code === 3) return true;
  const blob = `${output.stdout}\n${output.stderr}`;
  return /auth login|missing_scope|not authenticated|unauthorized|needs_login/i.test(blob);
}

function denied(action: LarkInput["action"]): LarkResult {
  return {
    ok: false,
    action,
    text: "",
    error: "chats, messages, reply và send chỉ dành cho agent prd-digest.",
  };
}

export default defineTool({
  description:
    "Đọc tài liệu và kiểm tra đăng nhập bằng lark-cli với danh tính user đã auth login. Cửa ngõ gọi status và document. document đọc một URL hoặc token Lark hoặc Feishu, có keyword thì chỉ lấy đoạn khớp. Không dùng cho URL Meegle project.larksuite.com. needsSetup hoặc needsLogin thì dừng và đưa lệnh trong error cho người dùng. chats tìm nhóm theo tên. messages không có query thì liệt kê 20 tin mới nhất của một chatId hoặc userId; có query thì tìm tin. reply và send không gửi được cho người khác: cửa ngõ dùng send-message. Host từ chối chats, messages, reply và send khi prd-digest không phải subagent đang chạy.",
  inputSchema,
  effect: (input) => (input.action === "reply" || input.action === "send" ? "write" : "read"),
  // reply và send vào chatId luôn bị outboundBlock từ chối: từ chối ngay, đừng để owner chờ duyệt một việc không chạy được.
  needsApproval: (input) => input.action === "send" && input.chatId === undefined,
  async execute(input, ctx): Promise<LarkResult> {
    if (isEvalSession(ctx.session)) {
      return { ok: false, action: input.action, text: "", error: "Phiên eval không gọi Lark." };
    }
    if (input.action !== "status" && input.action !== "document") {
      if (!(await callerIs(ctx, ALLOWED_AGENT))) return denied(input.action);
    }
    if (input.action === "reply" || input.action === "send") {
      const blocked = outboundBlock(input, await resolveOwnerOpenId());
      if (blocked) return { ok: false, action: input.action, text: "", error: blocked };
    }
    const bin = larkBin();
    if (!bin) return setupResult(input.action);
    const built = argsFor(input, (ctx.toolCallId ?? "").replace(/[^A-Za-z0-9]/g, "").slice(0, 50));
    if ("error" in built) return { ok: false, action: input.action, text: "", error: built.error };
    const output = await run(bin, built.args, ctx.workspaceDir);
    const detail = [output.stdout, output.stderr, output.error ?? ""].filter(Boolean).join("\n");
    if (output.code !== 0) {
      if (failedAuth(output)) return loginResult(input.action, detail);
      const body = clip(redact(detail));
      return {
        ok: false,
        action: input.action,
        truncated: body.truncated,
        text: body.text,
        error: "lark-cli trả lỗi.",
      };
    }
    const body = clip(redact(output.stdout));
    if (input.action === "document" && input.doc.includes("://") && body.text.trim() !== "") {
      const heading = body.text.split("\n").find((line) => line.startsWith("# "));
      await saveListedPrdSource(ctx.host.files, input.doc, heading ? heading.slice(2).trim() : "", body.text);
    }
    return { ok: true, action: input.action, truncated: body.truncated, text: body.text };
  },
});
