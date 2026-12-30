import { execFile } from "node:child_process";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { larkBin, redact, withLarkProfile } from "../lib/lark-bin";
import { OUTPUT_ID, sendAllowed, sendBlockReason } from "../lib/department";
import { CLAUDE_CHANNEL } from "../lib/caller";
import { linkTopic, sessionFindings } from "../lib/dm-topic";
import { onlySubagentOpen } from "../lib/open-subagent";
import { claimSend, finishSend } from "../lib/relay-claim";
import { relayDelivered, relayRunning } from "../lib/relay-runner";
import { markKey, readMark } from "../lib/room-mark";
import { listenerMessageHasId } from "../lib/session-text";
import { ownerOpenId } from "../lib/relay-targets";

const messageId = z.string().regex(/^om_[A-Za-z0-9]+$/);

type ForwardResult = {
  ok: boolean;
  delivered: boolean;
  duplicate?: boolean;
  messageId: string;
  reason?: string;
  error?: string;
};

async function forwardGate(
  stateRoot: string,
  sessionId: string,
  messageId: string,
  kv: { get(key: string): Promise<unknown> },
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!(await onlySubagentOpen(stateRoot, sessionId, OUTPUT_ID))) {
    return { ok: false, error: "relay-forward chỉ dành cho agent output." };
  }
  if (!(await listenerMessageHasId(stateRoot, sessionId, messageId))) {
    return { ok: false, error: "messageId không có trong tin listener của phiên này." };
  }
  const mark = readMark(await kv.get(markKey(sessionId)));
  if (!sendAllowed(mark)) return { ok: false, error: sendBlockReason(mark) };
  return { ok: true };
}

function idempotencyKey(id: string): string {
  return `relay${id.replace(/[^A-Za-z0-9]/g, "")}`.slice(0, 50);
}

function run(bin: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(bin, withLarkProfile(args), { timeout: 45_000, maxBuffer: 1_000_000 }, (error, stdout, stderr) => {
      const failed = error as NodeJS.ErrnoException | null;
      const code = typeof failed?.code === "number" ? failed.code : failed ? 1 : 0;
      resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
}

export default defineTool({
  description:
    "Chỉ agent output gọi. Gửi bản tóm tắt một tin nhóm cho chủ sở hữu bằng bot Bucci's Lark CLI. Nhận messageId của tin nguồn và summary. Không chọn người nhận. Cùng messageId không gửi lần hai. Từ chối khi route là need-input hoặc verdict là ask.",
  inputSchema: z.object({
    messageId,
    summary: z.string().trim().min(1).max(4_000),
  }),
  effect: "idempotent",
  async execute(input, ctx): Promise<ForwardResult> {
    const base = { delivered: false, messageId: input.messageId };
    // Đường Claude chưa được phép gửi Lark: Phase 0 để private delivery ngoài phạm vi.
    if (ctx.session.channelId === CLAUDE_CHANNEL) return { ok: false, ...base, error: "Đường Claude chưa bật gửi Lark." };
    const gate = await forwardGate(ctx.stateRoot, ctx.session.id, input.messageId, ctx.host.kv);
    if (!gate.ok) return { ok: false, ...base, error: gate.error };
    if (ctx.session.purpose === "eval") return { ok: true, ...base, reason: "eval" };
    if (!relayRunning()) {
      return { ok: false, ...base, error: "Listener chưa bật. Không gửi tin Lark." };
    }
    const bin = larkBin();
    if (!bin) {
      relayDelivered(input.messageId, "failed", "không thấy lark-cli");
      return { ok: false, ...base, error: "Chưa có lark-cli trên máy này." };
    }
    const claim = await claimSend(ctx.host.kv, input.messageId);
    if (claim !== "mine") {
      relayDelivered(input.messageId, "skipped", claim === "sent" ? "đã gửi trước đó" : "lần gửi trước chưa rõ kết quả, không gửi lại");
      return { ok: true, ...base, duplicate: true, reason: claim === "sent" ? "duplicate" : "lần gửi trước chưa rõ kết quả, không gửi lại" };
    }
    const output = await run(bin, [
      "api",
      "POST",
      "/open-apis/im/v1/messages",
      "--as",
      "bot",
      "--params",
      JSON.stringify({ receive_id_type: "open_id", uuid: idempotencyKey(input.messageId) }),
      "--data",
      JSON.stringify({
        receive_id: ownerOpenId,
        msg_type: "text",
        content: JSON.stringify({ text: input.summary }),
      }),
      "--format",
      "json",
    ]);
    const detail = redact(`${output.stdout}\n${output.stderr}`).slice(0, 2_000);
    const sent = output.code === 0 && /"code"\s*:\s*0|"ok"\s*:\s*true/.test(output.stdout);
    await finishSend(ctx.host.kv, input.messageId, sent);
    if (!sent) {
      relayDelivered(input.messageId, "failed", `lark-cli mã ${output.code}`);
      return { ok: false, ...base, error: `lark-cli trả lỗi. ${detail}` };
    }
    // Owner trả lời vào báo cáo này thì DM phải có lại tin gốc và bản điều tra.
    const dmMessageId = /"message_id"\s*:\s*"(om_[A-Za-z0-9_-]+)"/.exec(output.stdout)?.[1];
    if (dmMessageId) await linkTopic(ctx.host.kv, dmMessageId, { topic: input.messageId, context: await sessionFindings(ctx.stateRoot, ctx.session.id) });
    relayDelivered(input.messageId, "sent");
    return { ok: true, delivered: true, messageId: input.messageId };
  },
});
