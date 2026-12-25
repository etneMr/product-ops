import { defineAgent } from "@grok/agent-sdk";
import { roleModel } from "../../lib/claude-models";

export default defineAgent({
  description:
    "Không còn trong phòng tiếp nhận. Listener và trang trạng thái dùng id này. Không gửi tin.",
  ...roleModel("lark-relay"),
});
