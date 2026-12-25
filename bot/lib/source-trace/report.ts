// Mục "Truy vết code" của báo cáo: dựng bằng code từ evidence `source` (lịch sử do host chạy git), không do model viết.
import type { EvidenceItem } from "../contracts";

const MAX_LINES = 6;

/**
 * Mỗi vùng code đã truy vết thành một dòng: vị trí, commit đưa vào hoặc sửa gần nhất, PR, độ tin cậy, đã deploy chưa.
 * Evidence không có khối "Lịch sử" (model tìm theo triệu chứng) không sinh dòng nào.
 */
export function codeTraceLines(evidence: readonly EvidenceItem[]): string[] {
  const out: string[] = [];
  for (const e of evidence) {
    if (e.type !== "source" || e.status !== "success") continue;
    const ref = /ở ref ([^\s;]+ \([\d-]+\))/.exec(e.provenance)?.[1];
    for (const block of e.excerpt.split(/\n\n+/)) {
      const head = /^Lịch sử (\S+)\n/.exec(block);
      if (!head) continue;
      const conf = /Độ tin cậy: ([^;\n]+); đã vào bản deploy: (\w+)(?: \(so với (\S+), ([\d-]+);)?/.exec(block);
      const intro = /^Đưa vào: (.+)$/m.exec(block)?.[1];
      const last = /^Sửa gần nhất: (.+)$/m.exec(block)?.[1];
      const commit = intro ? `đưa vào bởi ${intro}` : last ? `sửa gần nhất bởi ${last}` : "chưa thấy commit";
      const window = (block.match(/^ {2}- /gm) ?? []).length;
      out.push(`${head[1]} (${e.source.replace(/^repo:/, "")}${ref ? ` @ ${ref}` : ""}) — ${commit}; tin cậy: ${conf?.[1] ?? "không rõ"}; đã deploy: ${conf?.[2] ?? "unknown"}${conf?.[3] ? ` theo tag ${conf[3]} (${conf[4]})` : ""}${window ? `; ${window} commit đổi trong 14 ngày trước lúc báo` : ""} [${e.evidenceId}]`);
      if (out.length >= MAX_LINES) return out;
    }
  }
  return out;
}
