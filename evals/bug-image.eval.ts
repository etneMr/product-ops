import { defineEval } from "@grok/agent-sdk/evals";

export default defineEval({
  tags: ["bug", "image"],
  description: "read-link trả ảnh khi URL là ảnh, để đoạn bug nhìn được.",
  async test(t) {
    await t.send(
      "Dùng tool read-link để đọc https://httpbin.org/image/png. Không mô tả ảnh. Chỉ xác nhận đã đọc.",
    );
    t.succeeded();
    t.calledTool("read-link", {
      output: (value) => JSON.stringify(value).includes('"imageCount":1'),
    });
  },
});
