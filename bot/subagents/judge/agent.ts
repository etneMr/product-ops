import { defineAgent } from "@grok/agent-sdk";
import { roleModel } from "../../lib/claude-models";

export default defineAgent({
  description:
    "Chấm bản chuyên môn vừa ra: pass, retry, hoặc ask. Không đi lấy thêm dữ liệu.",
  ...roleModel("judge", {
    id: "grok-4.7",
    params: [
      { id: "reasoning_effort", value: "low" },
      { id: "fast", value: "true" },
    ],
  }),
});
