import { defineAgent } from "@grok/agent-sdk";

export default defineAgent({
  description:
    "Tóm tắt một tin mới trong nhóm Lark đang theo dõi, rồi gửi bản tóm tắt cho chủ sở hữu bằng tool relay-forward.",
});
