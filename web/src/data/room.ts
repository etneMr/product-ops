import type { RoomKind } from "@/types";

export const RUN_COLORS = ["#6D4AFF", "#16A34A", "#B45309", "#0F766E", "#C2410C", "#4B5563"];

export const KIND_LABEL: Record<RoomKind, string> = {
  classify: "Phân loại",
  specialist: "Chuyên môn",
  judge: "Kiểm tra",
  output: "Đầu ra",
  outside: "Ngoài phòng",
};

export const COLUMNS: { title: string; kind: RoomKind }[] = [
  { title: "Phân loại", kind: "classify" },
  { title: "Chuyên môn", kind: "specialist" },
  { title: "Kiểm tra", kind: "judge" },
  { title: "Đầu ra", kind: "output" },
];

export const AGENT_INPUT: Record<string, string> = {
  classify: "Kết quả room map, nguyên văn đã xử lý, và tin người dùng. Trả route cùng bản yêu cầu ngắn.",
  "find-bug": "Yêu cầu đã có log.",
  "check-bug": "Tiêu đề, mô tả bug, source hoặc dự án, và where với excerpt nếu cửa ngõ đã gọi trace-repo.",
  "prd-digest": "Nguyên văn trang hoặc thẻ đã đọc, và việc cần làm.",
  "summarize-report": "Hội thoại hoặc report đã có nội dung.",
  clarify: "Yêu cầu và chỗ lệch với PRD đã lưu.",
  coding: "Yêu cầu sửa code. Có @tên hoặc đường dẫn tuyệt đối thì đưa kèm.",
  judge: "Route, bản chuyên môn, và dòng lần.",
  output: "Route, missing, verdict nếu có, nguyên văn, và bản chuyên môn. fyi đi thẳng tới đây. need-input hỏi ở cửa ngõ. Route chuyên môn phải qua kiểm tra trước.",
  "lark-relay": "Tin nhóm. Agent này đứng ngoài phòng, không đi qua đầu ra.",
};

export const ENTRY: Record<string, string> = {
  "find-bug": "Log đã có trong yêu cầu.",
  "check-bug": "Bug đã có tiêu đề, mô tả, và source hoặc dự án. Chưa có where và excerpt thì cửa ngõ gọi trace-repo trước.",
  "prd-digest": "Lập hoặc cập nhật mục lục PRD.",
  "summarize-report": "Tóm tắt hội thoại hoặc report đã có nội dung.",
  clarify: "Yêu cầu lệch với PRD đã lưu.",
  coding: "Yêu cầu sửa code hoặc viết tính năng trong repo đã nhận diện.",
};

export const BENCH_FIELDS: Record<string, { label: string; placeholder: string; room?: string }> = {
  classify: { label: "Nguyên văn", placeholder: "Dán tin người dùng. Ví dụ: Tóm tắt report này, rồi nội dung report." },
  "find-bug": { label: "Ngữ cảnh và log", placeholder: "Ngữ cảnh:\n\nLog:\n" },
  "check-bug": { label: "Tiêu đề, mô tả, source", placeholder: "Tiêu đề:\n\nMô tả:\n\nSource:\n" },
  "prd-digest": { label: "Việc cần làm và nguyên văn", placeholder: "Việc cần làm:\n\nNguyên văn trang:\n" },
  "summarize-report": { label: "Hội thoại hoặc report", placeholder: "Dán hội thoại hoặc report đã có nội dung." },
  clarify: { label: "Yêu cầu và PRD đã lưu", placeholder: "Yêu cầu:\n\nPRD đã lưu:\n" },
  coding: { label: "Yêu cầu sửa", placeholder: "Việc cần sửa:\n\nRepo: @tên hoặc đường dẫn tuyệt đối" },
  judge: {
    label: "Route, lần, bản chuyên môn",
    placeholder: "route:\nlần: 1\n\nBản chuyên môn:\n",
    room: "Tin người dùng để chạy cả phòng",
  },
  output: {
    label: "Route, verdict, bản được đưa",
    placeholder: "route: fyi\nmissing: không\n\nNguyên văn:\n\nBản chuyên môn:\n",
    room: "Tin người dùng để chạy cả phòng",
  },
};

export const RULES: Partial<Record<RoomKind, string[]>> = {
  specialist: [
    "Phân loại chọn đúng một route.",
    "fyi đi thẳng Đầu ra. need-input hỏi ở cửa ngõ, không vào cột này.",
    "Bản có dòng hỏi thì cửa ngõ hỏi và dừng. Không sang Kiểm tra.",
    "Route còn lại vào đúng một ô. Không sang ô chuyên môn khác. Xong thì Kiểm tra.",
  ],
  judge: [
    "pass sang Đầu ra.",
    "retry chạy lại đúng chuyên môn đó một lần.",
    "Lần hai vẫn trượt hoặc ask thì Đầu ra hỏi trong phiên và không gửi Lark.",
    "Đạt khi bản trả đúng việc được giao, bám phần cửa ngõ đã đưa, không thêm sự kiện, không sửa code, không gửi.",
  ],
};

export const BENCH_MARK = "[product-ops bench]";

export function benchMessage(agent: string, body: string): string {
  return `${BENCH_MARK}\nagent: ${agent}\n---\n${body}`;
}
