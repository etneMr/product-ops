import type { MeegleDelivery } from "./meegle-events";
import { redactSecrets } from "./investigate/redact";
import { plainMentions } from "./report/render";

const MARK = /^\s*\**\[(cần làm|im lặng)\]\**[ \t]*$/gim;
const MAX = 3_000;

/**
 * DM text for a finished ticket turn, or undefined when the agent marked it as nothing to do.
 * The agent decides through the marker line (bot/skills/meegle-events.md); a missing marker or a
 * failed turn is sent, so a ticket that needs the owner is never dropped in silence.
 */
export function meegleNotice(event: MeegleDelivery, outcome: { status: string; result?: string }): string | undefined {
  const link = `[Ticket #${event.workItemId}](https://project.larksuite.com/${event.projectKey}/${event.workItemTypeKey}/detail/${event.workItemId})`;
  if (outcome.status !== "finished") return `**[Meegle]** ${link}\n\nCó thay đổi nhưng bot chưa xử lý xong (lượt chạy lỗi). Bạn mở ticket xem giúp.`;
  const text = outcome.result?.trim() ?? "";
  const mark = [...text.matchAll(MARK)].at(-1);
  if (mark?.[1]?.toLowerCase() === "im lặng") return undefined;
  const body = redactSecrets(plainMentions(mark ? text.slice(mark.index + mark[0].length) : text)).trim();
  return `**[Meegle]** ${link}\n\n${body.length > MAX ? `${body.slice(0, MAX).trimEnd()}…\n(xem đủ trong mục Hội thoại)` : body || "(không có nội dung)"}`;
}
