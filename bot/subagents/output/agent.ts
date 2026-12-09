import { defineAgent } from "@grok/agent-sdk";

export default defineAgent({
  description:
    "Viết câu người dùng thấy. Gọi relay-forward khi tin nguồn là listener Lark và bước kiểm tra đã cho qua.",
});
