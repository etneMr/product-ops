import { redactSecrets } from "./investigate/redact";

/**
 * Phase 5 rule: no agent writes into a group. The only message the system may send through the `lark` tool
 * is a new direct message to the owner. Messages to other people go only through mention-reply.ts and owner-send.ts, both behind `mentionReplyBlock` below. Enforced here, in host code, not in a prompt or an approval click.
 */
export function outboundBlock(input: { action: string; chatId?: string; userId?: string }, ownerOpenId: string | undefined): string | undefined {
  if (input.action === "reply") return "Không reply vào group hay thread. Chỉ DM cho owner.";
  if (input.action !== "send") return undefined;
  if (input.chatId) return "Không gửi vào group. Chỉ DM cho owner.";
  if (!ownerOpenId) return "Chưa biết open_id của owner (LARK_OWNER_OPEN_ID), nên không gửi.";
  if (input.userId !== ownerOpenId) return "Chỉ được gửi DM cho owner.";
  return undefined;
}

/**
 * A reply to a message that tagged the owner, sent only by `sendReply` in mention-reply.ts: the owner approved it,
 * the owner tagged themself, or it is a simple answer that passed a second reading. Also a message the owner asked for
 * in their own DM (`sendForOwner` in owner-send.ts, after a separate reading of the owner's own words). These checks hold every time.
 */
export function mentionReplyBlock(input: { external: boolean; text: string }): string | undefined {
  if (input.external) return "Nhóm có người ngoài công ty, hoặc không kiểm tra được nhóm.";
  if (redactSecrets(input.text) !== input.text) return "Câu trả lời có dòng giống mật khẩu hoặc token.";
  if (input.text.length > 4_000) return "Câu trả lời dài quá 4000 ký tự.";
  return undefined;
}
