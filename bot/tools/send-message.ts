import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { isEvalSession } from "../lib/caller";
import { findPlaces, sendForOwner } from "../lib/owner-send";

const chatId = z.string().regex(/^oc_[A-Za-z0-9]+$/);

export default defineTool({
  description:
    "Gửi tin Lark đứng tên owner khi owner bảo gửi, nhắn, hoặc trả lời ai đó trong DM. find: tìm người hoặc nhóm theo tên, trả name và chatId. send: gửi text tới chatId; có replyTo (om_…) thì trả lời đúng tin đó, không biết id thì bỏ trống. chatId có sẵn trong link openChatId=oc_… của tin owner đang trả lời hoặc trong hội thoại thì dùng luôn, không cần find. Host tự đối chiếu với lời owner rồi gửi ngay, không có bước duyệt riêng. ok true là đã gửi. ok false là chưa gửi gì, lý do nằm trong error. Chỉ cửa ngõ gọi.",
  inputSchema: z.discriminatedUnion("action", [
    z.object({ action: z.literal("find"), query: z.string().trim().min(1).max(50) }),
    z.object({ action: z.literal("send"), chatId, replyTo: z.string().regex(/^(om_[A-Za-z0-9_-]+)?$/).optional(), text: z.string().trim().min(1).max(4_000) }),
  ]),
  effect: (input) => (input.action === "send" ? "write" : "read"),
  async execute(input, ctx) {
    if (isEvalSession(ctx.session)) return { ok: false, error: "Phiên eval không gọi Lark." };
    const token = ctx.session.continuationKey ?? "";
    if (ctx.session.channelId !== "lark-dm" || !token.startsWith("dm:")) return { ok: false, error: "Chỉ gửi được khi owner nhắn trong DM Lark." };
    if (input.action === "find") return { ok: true, ...(await findPlaces(input.query)) };
    return sendForOwner({ kv: ctx.host.kv, token, input });
  },
});
