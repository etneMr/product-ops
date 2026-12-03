import { defineAgent } from "@grok/agent-sdk";

export default defineAgent({
  name: "product-ops",
  description:
    "Cửa ngõ cho tìm bug, tóm tắt report, đối chiếu bug với source, bảng PRD, và nhận diện checkout git trên máy local.",
  model: {
    id: "grok-4.7",
    params: [
      { id: "reasoning_effort", value: "high" },
      { id: "fast", value: "true" },
    ],
  },
  hosting: {
    egressDomains: ["project.larksuite.com"],
    secretNames: ["MEEGLE_MCP_TOKEN"],
  },
});
