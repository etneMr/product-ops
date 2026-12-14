import { defineEval } from "@grok/agent-sdk/evals";

function hasImage(value: unknown): boolean {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.includes('"imageCount":1');
}

export default defineEval({
  tags: ["bug", "image"],
  description: "read-link trả ảnh khi URL là ảnh, để đoạn bug nhìn được.",
  async test(t) {
    await t.send(
      "Dùng tool read-link để đọc https://httpbin.org/image/png. Không mô tả ảnh. Chỉ xác nhận đã đọc.",
    );
    t.succeeded();
    t.calledTool("read-link", {
      output: hasImage,
    });
  },
});
