import { defineAgent } from "@grok/agent-sdk";

export default defineAgent({
  description:
    "Đối chiếu tiêu đề, mô tả, và ảnh chụp của một bug với source đã được đưa, rồi nói mô tả có khớp code không.",
});
