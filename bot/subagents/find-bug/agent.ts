import { defineAgent } from "@grok/agent-sdk";

export default defineAgent({
  description:
    "Đọc ngữ cảnh đang được phản hồi, gồm cả mô tả ảnh chụp nếu có, tìm log liên quan trong tài liệu đã đưa, rồi kết luận.",
});
