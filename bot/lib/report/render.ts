import type { Incident, PersonalReport } from "../contracts";
import { redactSecrets, stripRich } from "../investigate/redact";

const MAX_CHARS = 6_000;
const clip = (text: string, n: number) => (text.length <= n ? text : `${text.slice(0, n - 1).trimEnd()}…`);

/** Last safety pass on anything that leaves the machine: no credential lines, links reduced to their host. */
export function sanitizeOutbound(text: string): string {
  return redactSecrets(stripRich(text));
}

function cut(text: string): string {
  return text.length <= MAX_CHARS ? text : `${text.slice(0, MAX_CHARS - 40).trimEnd()}\n…(đã cắt, xem store)`;
}

const bullets = (items: readonly string[]) => (items.length ? items.map((i) => `- ${i}`).join("\n") : "- (không có)");

/** Mechanical layout of the eight sections. Prose comes from the gated report, not from here. */
export function renderReport(report: PersonalReport, incident: Pick<Incident, "incidentId" | "project">): string {
  // Each section has its own cap, so a long one never pushes the later sections (approval, sources) out.
  const sections = [
    `[product-ops] Báo cáo incident ${report.incidentId} (v${report.reportVersion})`,
    `Project: ${incident.project.status === "resolved" ? incident.project.project : "chưa xác định"}`,
    clip(`1. Điều đã xảy ra\n${report.summary}`, 900),
    clip(`2. Bằng chứng đã xác nhận\n${bullets(report.facts.map((f) => `${f.text} [${f.evidenceIds.join(", ")}]`))}`, 1_300),
    clip(`3. Thiếu hoặc mâu thuẫn\n${bullets(report.missing)}`, 900),
    clip(`4. Giả thuyết\n${bullets(report.hypotheses.map((h) => `${h.text} (độ tin cậy ${Math.round(h.confidence * 100)}%)`))}`, 700),
    clip(`5. Vùng code liên quan\n${bullets(report.codeAreas)}`, 400),
    ...(report.codeTrace?.length ? [clip(`5b. Truy vết code (git, do máy dựng)\n${bullets(report.codeTrace)}`, 1_100)] : []),
    clip(`6. Việc nên làm tiếp\n${report.nextAction || "(chưa có đề xuất)"}`, 500),
    clip(`7. Cần bạn duyệt\n${bullets(report.approvalActions)}`, 500),
    clip(`8. Nguồn\nchat: ${report.refs.chatIds.join(", ") || "-"}\nthread: ${report.refs.threadIds.join(", ") || "-"}\ntin gốc: ${report.refs.rootMessageIds.join(", ") || "-"}\ntin dùng: ${report.refs.messageIds.length} tin`, 500),
  ];
  return cut(sanitizeOutbound(sections.join("\n\n")));
}

/** Short notice for an incident that cannot proceed without the owner. */
export function renderNeedsInput(incident: Incident, refs: { threadIds: string[]; chatIds: string[] }): string {
  const reason = [...incident.history].reverse().find((h) => h.to === "needs_input")?.reason ?? "cần thêm thông tin";
  return cut(sanitizeOutbound([
    `[product-ops] Incident ${incident.incidentId} đang chờ bạn`,
    `Lý do: ${reason}`,
    `thread: ${refs.threadIds.join(", ") || "-"} (chat ${refs.chatIds.join(", ") || "-"})`,
    "Bạn cho biết project (hoặc thông tin còn thiếu) để tôi điều tra tiếp.",
  ].join("\n")));
}

export type DigestLine = { incidentId: string; project?: string; state: string; note: string };

export function renderDigest(lines: readonly DigestLine[], sendNow: number): string {
  return cut(sanitizeOutbound([
    `[product-ops] ${lines.length} incident đang chờ, gửi đầy đủ ${sendNow} cái ưu tiên trước`,
    ...lines.map((l) => `- ${l.incidentId} · ${l.project ?? "chưa rõ project"} · ${l.state} · ${l.note}`),
  ].join("\n")));
}
