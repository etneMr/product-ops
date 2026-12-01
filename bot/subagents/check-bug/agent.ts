import { defineAgent } from "@grok/agent-sdk";

export default defineAgent({
  description:
    "Đối chiếu tiêu đề và mô tả một bug với source đã được đưa, rồi nói mô tả có khớp code không.",
});
