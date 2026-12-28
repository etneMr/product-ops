import { defineAgent } from "@grok/agent-sdk";
import { roleModel } from "../../lib/claude-models";

export default defineAgent({
  description:
    "Viết câu người dùng thấy. Gọi relay-forward khi tin nguồn là listener Lark và bước kiểm tra đã cho qua.",
  ...roleModel("output", {
    id: "grok-4.7",
    params: [
      { id: "reasoning_effort", value: "medium" },
      { id: "fast", value: "true" },
    ],
  }),
});
