import { defineAgent } from "@grok/agent-sdk";

export default defineAgent({
  description:
    "Nhắc lại yêu cầu, câu hỏi còn mở, và chỗ lệch với PRD đã lưu. Trả ba phần khi đủ dữ kiện. Chỉ hỏi khi thiếu yêu cầu hoặc thiếu PRD để đối chiếu. Không viết giải pháp.",
  model: {
    id: "grok-4.7",
    params: [
      { id: "reasoning_effort", value: "low" },
      { id: "fast", value: "true" },
    ],
  },
});
