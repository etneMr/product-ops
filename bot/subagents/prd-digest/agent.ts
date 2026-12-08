import { defineAgent } from "@grok/agent-sdk";

export default defineAgent({
  description:
    "Lập mục lục PRD theo từng mục, tách bản tiếng Trung và tiếng Anh. Câu yêu cầu trả kèm dẫn chứng và dòng sát ý. Câu ô nhập hoặc dialog theo skill prd-fields, không dùng câu Yêu cầu và không viết Sát ý.",
});
