import { defineAgent } from "@grok/agent-sdk";

export default defineAgent({
  description:
    "Phân loại một yêu cầu đã xử lý thành một route và viết bản yêu cầu ngắn. Không trả lời câu hỏi.",
  model: {
    id: "grok-4.7",
    params: [
      { id: "reasoning_effort", value: "low" },
      { id: "fast", value: "true" },
    ],
  },
});
