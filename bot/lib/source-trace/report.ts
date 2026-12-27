// Mục "Truy vết code" của báo cáo: dựng bằng code từ evidence `source` (lịch sử do host chạy git), không do model viết.
import type { EvidenceItem } from "../contracts";

const MAX_LINES = 6;
/** Ticket có thể chỉ được nhắc kèm, nên không để nó đẩy phần truy vết vùng code ra ngoài. */
const MAX_TICKET_LINES = 2;

/**
 * Mỗi vùng code đã truy vết thành một dòng: vị trí, commit đưa vào hoặc sửa gần nhất, PR, độ tin cậy, đã deploy chưa.
 * Commit nhắc mã ticket cũng thành một dòng. Evidence không có khối nào như vậy thì không sinh dòng nào.
 */
export function codeTraceLines(evidence: readonly EvidenceItem[]): string[] {
  const out: string[] = [];
  let tickets = 0;
  for (const e of evidence) {
    if (e.type !== "source" || e.status !== "success") continue;
    const ref = /ở ref ([^\s;]+ \([\d-]+\))/.exec(e.provenance)?.[1];
    for (const block of e.excerpt.split(/\n\n+/)) {
      const since = /^Có từ bản: (\S+) \(([\d-]+)/m.exec(block);
      const from = since ? `; có từ ${since[1]} (${since[2]})` : /^Có từ bản: chưa/m.test(block) ? "; chưa thấy trong tag phát hành nào trên máy" : "";
      const ticket = /^Ticket (\d+) — (.+)$/m.exec(block);
      if (ticket && block.startsWith("Ticket ")) {
        if (++tickets > MAX_TICKET_LINES) continue;
        out.push(`ticket ${ticket[1]} (${e.source.replace(/^repo:/, "")}): ${ticket[2]}${from} [${e.evidenceId}]`);
        if (out.length >= MAX_LINES) return out;
        continue;
      }
      const head = /^Lịch sử (\S+)\n/.exec(block);
      if (!head) continue;
      const conf = /Độ tin cậy: ([^;\n]+); đã vào bản deploy: (\w+)(?: \(so với (\S+), ([\d-]+);)?/.exec(block);
      const intro = /^Đưa vào: (.+)$/m.exec(block)?.[1];
      const last = /^Sửa gần nhất: (.+)$/m.exec(block)?.[1];
      const commit = intro ? `đưa vào bởi ${intro}` : last ? `sửa gần nhất bởi ${last}` : "chưa thấy commit";
      const window = (block.match(/^ {2}- /gm) ?? []).length;
      out.push(`${head[1]} (${e.source.replace(/^repo:/, "")}${ref ? ` @ ${ref}` : ""}) — ${commit}; tin cậy: ${conf?.[1] ?? "không rõ"}; đã deploy: ${conf?.[2] ?? "unknown"}${conf?.[3] ? ` theo tag ${conf[3]} (${conf[4]})` : ""}${from}${window ? `; ${window} commit đổi trong 14 ngày trước lúc báo` : ""} [${e.evidenceId}]`);
      if (out.length >= MAX_LINES) return out;
    }
  }
  return out;
}
