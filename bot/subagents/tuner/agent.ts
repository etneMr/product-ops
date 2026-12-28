import { defineAgent } from "@grok/agent-sdk";
import { roleModel } from "../../lib/claude-models";

export default defineAgent({
  description:
    "Đứng ngoài mọi phòng. Đọc ghi chú đã chấm và viết plan sửa prompt. Không sửa file prompt.",
  ...roleModel("tuner"),
});
