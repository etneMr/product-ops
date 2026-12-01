import { defineEval } from "@grok/agent-sdk/evals";

export default defineEval({
  tags: ["smoke"],
  description: "read-link đọc một trang công khai khi được yêu cầu.",
  async test(t) {
    await t.send(
      "Dùng tool read-link để đọc https://example.com rồi trả lại đúng tiêu đề trang.",
    );
    t.succeeded();
    t.calledTool("read-link");
  },
});
