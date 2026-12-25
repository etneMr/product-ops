import { defineAgent } from "@grok/agent-sdk";
import { roleModel } from "../../lib/claude-models";

export default defineAgent({
  description:
    "Tóm tắt một hội thoại hoặc một report thành quyết định, việc mở, và câu hỏi còn lại.",
  ...roleModel("summarize-report", {
    id: "grok-4.7",
    params: [
      { id: "reasoning_effort", value: "low" },
      { id: "fast", value: "true" },
    ],
  }),
});
