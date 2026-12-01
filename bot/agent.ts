import { defineAgent } from "@grok/agent-sdk";

export default defineAgent({
  name: "product-ops",
  description:
    "Cửa ngõ cho tìm bug, tóm tắt report, đối chiếu bug với source, và bảng PRD.",
  model: {
    id: "grok-4.7",
    params: [
      { id: "reasoning_effort", value: "high" },
      { id: "fast", value: "true" },
    ],
  },
});
