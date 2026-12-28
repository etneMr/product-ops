import { defineAgent } from "@grok/agent-sdk";
import { roleModel } from "./lib/claude-models";

export default defineAgent({
  name: "product-ops",
  description:
    "Cửa ngõ cho tìm bug, tóm tắt report, đối chiếu bug với source, bảng PRD, và nhận diện checkout git trên máy local. Đọc tài liệu Lark bằng lark-cli. Agent prd-digest dùng Lark CLI để đọc tin và trả lời.",
  ...roleModel("gateway", {
    id: "grok-4.7",
    params: [
      { id: "reasoning_effort", value: "high" },
      { id: "fast", value: "true" },
    ],
  }),
  hosting: {
    egressDomains: ["project.larksuite.com", "open.larksuite.com"],
    secretNames: ["MEEGLE_MCP_TOKEN", "MEEGLE_CALLBACK_TOKEN", "MEEGLE_PLUGIN_ID", "MEEGLE_OWNER_USER_KEY", "MEEGLE_EVENT_PROJECT_KEYS"],
  },
});
