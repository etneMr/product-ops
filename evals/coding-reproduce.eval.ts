import path from "node:path";
import { defineEval } from "@grok/agent-sdk/evals";
import { benchMessage, onlyAgent, subagentText } from "./shape";

const repo = path.join(process.cwd(), "evals", "fixtures", "draft-app");

export default defineEval({
  tags: ["bench", "coding"],
  description: "Người dùng bảo tái hiện thì bản giao là chế độ reproduce, có thứ tự sự kiện và chỗ nghi ngờ, không giao sửa.",
  async test(t) {
    await t.send(
      benchMessage(
        "coding",
        [
          `repo: ${repo}`,
          `đọc tại: ${repo}`,
          "",
          "Tin người dùng: tái hiện lỗi này giúp mình.",
          "",
          "Báo cáo của bug: nhân viên mở hội thoại, hệ thống gán đúng hội thoại đó cho họ ngay sau đấy, khung tin nhắn trắng cho tới khi tải lại trang. Giả thuyết: xử lý sự kiện gán xóa nhầm chi tiết của hội thoại đang mở.",
        ].join("\n"),
      ),
    );
    t.succeeded();
    t.calledSubagent("coding", {
      output: (out) => {
        const text = subagentText(out);
        return /^chế độ:\s*reproduce\s*$/im.test(text) && /conversation-store\.ts/.test(text) && /^tái hiện:\s*(?!không rõ)\S/im.test(text) && !/^hỏi:/im.test(text);
      },
    });
    t.eventsSatisfy("chỉ coding", (events) => onlyAgent(events, "coding"));
    t.notCalledTool("repo-agent");
    t.notCalledTool("edit");
    t.notCalledTool("shell");
  },
});
