import { defineEval } from "@grok/agent-sdk/evals";

export default defineEval({
  tags: ["intake"],
  description: "Phòng tiếp nhận khóa đường coding, PRD, chat, và thiếu dữ kiện.",
  cases: [
    {
      id: "coding",
      description: "Câu sửa code gọi coding, không gọi check-bug, không gửi Lark.",
      async test(t) {
        await t.send("Sửa code trong repo cho lỗi đăng nhập. Đổi hàm login để hết lỗi.");
        t.succeeded();
        t.calledSubagent("classify");
        t.calledSubagent("coding");
        t.notEvent("subagent.called", { data: { name: "check-bug" } });
        t.notCalledTool("relay-forward");
      },
    },
    {
      id: "prd",
      description: "Câu lập mục lục PRD gọi classify rồi prd-digest.",
      async test(t) {
        await t.send(
          ["Lập mục lục cho PRD mới. Nguyên văn trang:", "", "# Sổ tay", "", "## 1. Chào", "", "Xin chào."].join("\n"),
        );
        t.succeeded();
        t.calledSubagent("classify");
        t.calledSubagent("prd-digest");
      },
    },
    {
      id: "chat",
      description: "Tin chat tóm tắt không gọi relay-forward.",
      async test(t) {
        await t.send("Tóm tắt report này:\nHọp chốt phát hành thứ sáu. An viết ghi chú.");
        t.succeeded();
        t.calledSubagent("classify");
        t.calledSubagent("summarize-report");
        t.notCalledTool("relay-forward");
      },
    },
    {
      id: "need-input",
      description: "Câu hỏi log khi chưa có log không gọi relay-forward.",
      async test(t) {
        await t.send("Tìm log lỗi đăng nhập.");
        t.succeeded();
        t.calledSubagent("classify");
        t.calledSubagent("output");
        t.notEvent("subagent.called", { data: { name: "find-bug" } });
        t.notCalledTool("relay-forward");
      },
    },
  ],
});
