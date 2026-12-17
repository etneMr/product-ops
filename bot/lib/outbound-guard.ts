/**
 * Phase 5 rule: nothing is written into a group. The only message the system may send through the `lark` tool
 * is a new direct message to the owner. Enforced here, in host code, not in a prompt or an approval click.
 */
export function outboundBlock(input: { action: string; chatId?: string; userId?: string }, ownerOpenId: string | undefined): string | undefined {
  if (input.action === "reply") return "Không reply vào group hay thread. Chỉ DM cho owner.";
  if (input.action !== "send") return undefined;
  if (input.chatId) return "Không gửi vào group. Chỉ DM cho owner.";
  if (!ownerOpenId) return "Chưa biết open_id của owner (LARK_OWNER_OPEN_ID), nên không gửi.";
  if (input.userId !== ownerOpenId) return "Chỉ được gửi DM cho owner.";
  return undefined;
}
