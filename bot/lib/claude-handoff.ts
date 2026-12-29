import { CLASSIFY_ID, JUDGE_ID, OUTPUT_ID, ROOM_NODES } from "./department";
import { relayHeader } from "./relay-targets";

/** Kết quả agent con đã trả trong lượt, theo thứ tự. */
export type AgentReport = { agent: string; text: string };

// Bản giao của `coding` không phải bản chuyên môn: judge chấm kết quả của `repo-agent`, cửa ngõ tự đưa.
const REPORTERS = new Set(ROOM_NODES.filter((node) => node.kind === "specialist" && node.id !== "coding").map((node) => node.id));

/**
 * Lời nhắc cho cửa ngõ, kèm ngay sau kết quả của chuyên môn. Không đặt trong system prompt: ở đó nó có mặt
 * cả lúc cửa ngõ chọn đường cho tin mới, là lúc chưa cần tới.
 */
export function afterReport(agent: string): string | undefined {
  if (!REPORTERS.has(agent)) return undefined;
  return [
    `Host giữ nguyên văn bản này và tự chép vào cuối bản giao tiếp theo của \`judge\`, của \`output\`, và của \`${agent}\` nếu phải làm lại.`,
    "Khi giao các agent đó, đừng chép, trích, hay tóm tắt bản này trong `prompt`.",
    "Giao `judge`: chỉ route, `lần`, và bản yêu cầu. Giao `output`: chỉ route, verdict, và bản yêu cầu.",
    `Giao \`${agent}\` làm lại: như lần đầu, thêm nguyên văn \`note\` của \`judge\` và câu "giữ các phần đã đủ, chỉ sửa phần bị góp ý".`,
  ].join(" ");
}

/**
 * Chép nguyên văn bản chuyên môn vào cuối bản giao, để cửa ngõ không phải gõ lại và không làm rơi mục nào.
 * `judge` và `output` nhận bản mới nhất. Chuyên môn làm lại nhận bản lần trước của chính nó.
 * `undefined` khi không có gì để chép: bản giao giữ nguyên.
 */
export function withReport(target: string, prompt: string, reports: readonly AgentReport[]): string | undefined {
  const reader = target === JUDGE_ID || target === OUTPUT_ID;
  const report = reports.filter(({ agent }) => REPORTERS.has(agent) && (reader || agent === target)).at(-1);
  if (report === undefined || report.text.trim() === "") return undefined;
  const title = reader ? `Bản chuyên môn của ${report.agent}` : "Bản lần trước của bạn";
  return `${prompt.trimEnd()}\n\n---\n${title}, nguyên văn, host chép:\n\n${report.text.trim()}`;
}

/** Dòng nhận dạng và id của tin listener trong tin của lượt; chỉ đọc phần đầu, không đọc nội dung nhóm sau `---`. */
function listenerId(turn: string): string | undefined {
  const lines = turn.split("\n");
  const start = lines.findIndex((line, index) => line === relayHeader && (index === 0 || lines[index - 1] === ""));
  if (start < 0) return undefined;
  const end = lines.indexOf("---", start);
  for (const line of lines.slice(start + 1, end < 0 ? undefined : end)) {
    const id = /^message_id: (om_[A-Za-z0-9]+)$/.exec(line)?.[1];
    if (id !== undefined) return id;
  }
  return undefined;
}

/**
 * `output` chỉ gửi Lark, và `classify` chỉ chọn `fyi`, khi bản giao có dòng nhận dạng tin listener và `message_id`.
 * Cửa ngõ chép tay thì có lượt làm rơi dòng đó và tin không được gửi, nên host tự ghi. Quyền gửi vẫn do `relay-forward` xét.
 */
export function withListener(target: string, prompt: string, turn: string): string | undefined {
  if (target !== OUTPUT_ID && target !== CLASSIFY_ID) return undefined;
  const id = listenerId(turn);
  if (id === undefined) return undefined;
  return `${prompt.trimEnd()}\n\n---\nTin nguồn của lượt này, host ghi:\n\n${relayHeader}\nmessage_id: ${id}`;
}
