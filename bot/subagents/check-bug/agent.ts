import { defineAgent } from "@grok/agent-sdk";

export default defineAgent({
  description:
    "Đối chiếu tiêu đề, mô tả, và ảnh với source đã đưa. Trích dòng lỗi lộ ra trước khi kết luận khớp, lệch, hoặc tại sao.",
});
