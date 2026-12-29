import type { Incident, IncomingMessage, PersonalReport } from "../contracts";
import { LARK_LINK, plainMentions, sanitizeOutbound } from "./render";

/**
 * One Lark card per incident, updated in place as the work moves on. Layout
 * only: every sentence about the bug comes from the gated report.
 */
export type CardStatus = "investigating" | "cause_found" | "not_a_bug" | "need_data" | "need_owner" | "settled" | "failed";

const STATUS: Record<CardStatus, { icon: string; label: string; color: string }> = {
  investigating: { icon: "🔵", label: "Đang điều tra", color: "blue" },
  cause_found: { icon: "🔴", label: "Đã thấy nguyên nhân", color: "red" },
  not_a_bug: { icon: "⚪", label: "Không phải lỗi", color: "grey" },
  need_data: { icon: "🟡", label: "Chưa đủ dữ kiện", color: "yellow" },
  need_owner: { icon: "🟠", label: "Chờ bạn xác nhận", color: "orange" },
  settled: { icon: "🟢", label: "Nhóm đã trả lời xong", color: "green" },
  failed: { icon: "⚫", label: "Điều tra bị lỗi", color: "grey" },
};

export type CardSource = { chatName?: string; root?: Pick<IncomingMessage, "sender" | "content" | "createdAt" | "resources">; link?: string };
export type CardInput = {
  status: CardStatus;
  incident: Pick<Incident, "incidentId" | "project">;
  source: CardSource;
  /** One line under the original message, e.g. why the report is held back. */
  note?: string;
  report?: PersonalReport;
  now: Date;
};
export type LarkCard = Record<string, unknown>;

const clip = (text: string, n: number) => (text.length <= n ? text : `${text.slice(0, n - 1).trimEnd()}…`);
/** Card markdown reads tags such as <at> and <font>; report text must not produce any. */
const md = (text: string, n: number) => clip(sanitizeOutbound(text).trim(), n).replace(/</g, "&lt;").replace(/>/g, "&gt;");
const plain = (text: string, n: number) => clip(sanitizeOutbound(plainMentions(text)).replace(/\[image\]/g, "[ảnh]").trim(), n);
const when = (at: string | Date) =>
  new Intl.DateTimeFormat("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit", hour12: false }).format(new Date(at)).replace(/-/g, "/");

const text = (content: string) => ({ tag: "markdown", content });
const section = (title: string, items: readonly string[], max: number, each: number) => {
  if (items.length === 0) return [];
  const more = items.length > max ? [`- … và ${items.length - max} mục nữa, xem chi tiết`] : [];
  return [text([`**${title}**`, ...items.slice(0, max).map((i) => `- ${md(i, each)}`), ...more].join("\n"))];
};

const SOURCES: Record<string, string> = { lark: "thread", image: "ảnh", grafana: "log", source: "code", meegle: "ticket", prd: "PRD" };
/** `ev:<incident>:v1:image:0` -> "ảnh": the owner needs the kind of proof, not the id. */
const proof = (ids: readonly string[]) => [...new Set(ids.map((id) => SOURCES[id.split(":").at(-2) ?? ""] ?? "khác"))].join(", ");

const MISSING_SHOWN = 3;

function details(report: PersonalReport, settled: boolean): unknown[] {
  const body = [
    ...(settled ? [text(`**Bot tìm được trước đó**\n${md(report.summary, 700)}`)] : []),
    ...section("Đã xác nhận", report.facts.map((f) => `${clip(f.text, 340)} (${proof(f.evidenceIds)})`), 8, 380),
    ...section("Giả thuyết", report.hypotheses.map((h) => `${clip(h.text, 300)} (${Math.round(h.confidence * 100)}%)`), 5, 340),
    ...section(settled ? "Còn thiếu" : "Còn thiếu (tiếp)", settled ? report.missing : report.missing.slice(MISSING_SHOWN), 12, 320),
    ...section("Kiểm duyệt lưu ý", (report.notes ?? []).map((n) => n.replace(/^Judge lưu ý: /, "")), 2, 220),
    ...section("Vùng code", report.codeAreas, 8, 220),
    ...section("Lịch sử code", (report.codeTrace ?? []).map((l) => l.replace(/\s*\[ev:[^\]]*\]\s*$/, "")), 4, 300),
  ];
  if (body.length === 0) return [];
  return [{ tag: "collapsible_panel", expanded: false, header: { title: { tag: "plain_text", content: "Chi tiết kỹ thuật" } }, border: { color: "grey" }, elements: body }];
}

export function renderCard(input: CardInput): LarkCard {
  const { status, incident, source, report, note } = input;
  const s = STATUS[status];
  const settled = status === "settled";
  const root = source.root;
  const firstLine = root ? plain(root.content, 400).split("\n").map((l) => l.trim()).find(Boolean) : undefined;
  const headline = plain(report?.title || firstLine || incident.incidentId, 70);
  const from = [root?.sender.name, root ? when(root.createdAt) : undefined, source.chatName].filter(Boolean).join(" · ");
  const link = source.link && LARK_LINK.test(source.link) ? source.link : undefined;
  const elements: unknown[] = [
    text(`**Tin gốc**${from ? ` · ${md(from, 200)}` : ""}`),
    // plain_text: words from a group are shown, never interpreted.
    { tag: "div", text: { tag: "plain_text", content: root ? plain(root.content, 500) || "(tin không có chữ)" : "(không đọc được tin gốc)", text_color: "grey" } },
    ...(link ? [text(`👉 **[Mở tin trong nhóm](${link})**`)] : []),
    { tag: "hr" },
    ...(note ? [text(`${settled ? "**Nhóm trả lời**\n" : ""}${md(note, 700)}`)] : []),
    // Once people settled it, the open questions of the bot are history, not work for the owner.
    ...(report && !settled ? [text(`**Kết quả**\n${md(report.summary, 700)}`), ...(report.cutNote ? [text(`_${md(report.cutNote, 500)}_`)] : []), ...section("Còn thiếu", report.missing, MISSING_SHOWN, 220)] : []),
    ...(report?.nextAction && !settled ? [text(`**Việc nên làm tiếp**\n${md(report.nextAction, 400)}`)] : []),
    ...(report && !settled ? section("Cần bạn duyệt", report.approvalActions, 3, 220) : []),
    ...(report ? details(report, settled) : []),
    { tag: "div", text: { tag: "plain_text", content: `Cập nhật ${when(input.now)} · ${incident.project.status === "resolved" ? incident.project.project : "chưa rõ project"} · ${incident.incidentId}`, text_size: "notation", text_color: "grey" } },
  ];
  return {
    schema: "2.0",
    config: { update_multi: true, summary: { content: `${s.label}: ${headline}` } },
    header: { title: { tag: "plain_text", content: `${s.icon} ${s.label}｜${headline}` }, template: s.color },
    body: { elements },
  };
}
