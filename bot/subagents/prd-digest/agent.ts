import { defineAgent } from "@grok/agent-sdk";
import { roleModel } from "../../lib/claude-models";

export default defineAgent({
  description:
    "Lập mục lục PRD theo từng mục, một khối nguyên văn cho mỗi thẻ. Câu yêu cầu trả kèm dẫn chứng, không viết dòng Sát ý. Câu ô nhập hoặc dialog theo skill prd-fields, không dùng câu Yêu cầu.",
  ...roleModel("prd-digest"),
});
