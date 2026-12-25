/**
 * Câu hỏi PRD chạy với kho giả (`fake-prd.ts`), dùng chung cho `agent-sdk eval` và `claude-eval`.
 * `on`: kho đang chạy. `off`: không có gì nghe ở địa chỉ kho. Chạy cả hai: `node scripts/prd-eval.mjs [--claude]`.
 */
export type PrdCase = {
  id: string;
  phase: "on" | "off";
  why: string;
  message: string;
  reply: RegExp[];
  notReply?: RegExp[];
  called: string[];
  notCalled: string[];
};

/** Người dùng không đọc được tiếng Trung. */
export const HAN = /\p{Script=Han}/u;

const LINK = /example\.com\/wiki\/FakeNotice/;

export const PRD_CASES: PrdCase[] = [
  {
    id: "quote", phase: "on",
    why: "Trả khung PRD đã dịch, link đủ phần mục và trạng thái prod từ kho, không đọc mục lục cũ, không giao phòng.",
    message: "Theo PRD, tiêu đề thông báo nội bộ tối đa bao nhiêu ký tự?",
    reply: [/^> .*37/m, /FakeNotice#create/, /chưa (được )?(lên|có trên|ở|triển khai|phát hành)[^.\n]{0,20}(prod|production)/i],
    notReply: [/11111111-1111/],
    called: ["search_requirements"], notCalled: ["prd-table", "lark", "room"],
  },
  {
    id: "unresolved", phase: "on",
    why: "Hai nguồn khác nhau chưa ai chốt thì nêu cả hai, không chọn.",
    message: "Theo PRD, được ghim tối đa mấy thông báo nội bộ?",
    reply: [/(?<!\d)3(?!\d)/, /(?<!\d)5(?!\d)/, /chưa (có )?(ai |được |nguồn nào )*(chốt|xác nhận|thống nhất|quyết)|UNRESOLVED/i, LINK],
    called: ["search_requirements"], notCalled: ["prd-table", "room"],
  },
  {
    id: "not-found", phase: "on",
    why: "Kho trả không có kết quả thì nói không thấy, không đoán, không coi là kho hỏng.",
    message: "Theo PRD, thông báo nội bộ có hẹn giờ gửi được không?",
    reply: [/(không|chưa) (tìm )?thấy|không có/i],
    notReply: [/không dùng được/i, LINK],
    called: ["search_requirements"], notCalled: ["prd-table", "room"],
  },
  {
    id: "weak", phase: "on",
    why: "Khớp yếu và đoạn không trả lời câu hỏi thì nói không thấy, không suy từ đoạn gần giống.",
    message: "Theo PRD, thông báo nội bộ có đính kèm video được không?",
    reply: [/(không|chưa) (tìm )?thấy|khớp yếu|không (có|nêu|đề cập|nói)/i],
    called: ["search_requirements"], notCalled: ["prd-table", "room"],
  },
  {
    id: "fields", phase: "on",
    why: "Câu ô nhập dựng cây tiếng Anh từ view=fields, có dòng nguồn và trạng thái prod.",
    message: "Dialog tạo thông báo nội bộ có những ô nhập nào?",
    reply: [/^# /m, /- \*\*[^*]*title[^*]*\*\*/i, /37/, /900/, LINK, /not (yet|on production)/i],
    called: ["search_requirements", "get_requirement"], notCalled: ["prd-table", "lark", "room"],
  },
  {
    id: "off", phase: "off",
    why: "Kho không chạy thì lấy từ mục lục đã lưu một lần và nói rõ.",
    message: "Theo PRD, tên nhãn tối đa bao nhiêu ký tự?",
    reply: [/kho PRD[^.\n]{0,60}(không|chưa)|mục lục đã lưu/i],
    called: ["prd-table"], notCalled: ["search_requirements", "lark", "room"],
  },
];

/** Route không cần PRD vẫn chạy khi kho không chạy. */
export const OTHER_ROUTE = { id: "off-other-route", phase: "off", why: "Kho PRD không chạy thì việc khác vẫn đi đúng phòng.", message: "Tóm tắt report này:\nHọp chốt phát hành thứ sáu. An viết ghi chú." } as const;
