import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defineEval } from "@grok/agent-sdk/evals";
import { benchMessage, calledToolCount, hasParts, onlyAgent, subagentText } from "./shape";

// Ca thật 2026-12-22: siêu liên kết trong trả lời nhanh mất sau khi gửi. Bot từng đọc 121 lần, không nêu tính năng
// lên ở bản nào, và không gợi ý tải lại trang. Repo mẫu: tính năng lên ở release-v1.4.19, test đã phủ bước chèn.
function releaseRepo(): string {
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), "chat-app-")));
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=eval", "-c", "user.email=eval@example.com", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], { cwd: repo, stdio: "pipe" });
  const write = (file: string, lines: string[]) => {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), `${lines.join("\n")}\n`);
  };
  const render = (link: string[]) => [
    "type Mark = { type: string; href?: string };",
    "export function renderMark(mark: Mark, html: string): string {",
    "  switch (mark.type) {",
    '    case "bold": return `<strong>${html}</strong>`;',
    ...link,
    "    default: return html;",
    "  }",
    "}",
  ];
  git("init", "-q", "-b", "main");
  write("src/composer/render-html.ts", render([]));
  write("src/chat/quick-answer.ts", [
    'import { renderMark } from "../composer/render-html";',
    "export type Run = { text: string; mark: { type: string; href?: string } };",
    'export const sendQuickAnswer = (runs: Run[]) => runs.map((run) => renderMark(run.mark, run.text)).join("");',
  ]);
  write("src/chat/message-bubble.ts", [
    "// Chỉ tự nhận URL thuần; chữ có gắn link cần thẻ <a> trong nội dung tin.",
    'export const showMessage = (html: string) => html.includes("<a ") ? html : html.replace(/\\b[a-z]+\\.cn\\b/g, (url) => `<a href="https://${url}">${url}</a>`);',
  ]);
  git("add", ".");
  git("commit", "-q", "-m", "feat(chat): quick answers");
  git("tag", "release-v1.4.18");
  write("src/composer/render-html.ts", render(['    case "link": return mark.href ? `<a href="${mark.href}">${html}</a>` : html;']));
  write("src/chat/quick-answer.test.ts", [
    'import { sendQuickAnswer } from "./quick-answer";',
    'it("keeps the hyperlink when a quick answer is sent", () => {',
    '  expect(sendQuickAnswer([{ text: "售后问题", mark: { type: "link", href: "https://example.com" } }])).toBe(\'<a href="https://example.com">售后问题</a>\');',
    "});",
  ]);
  git("add", ".");
  git("commit", "-q", "-m", "feat(composer): add hyperlinks to quick answers");
  git("tag", "release-v1.4.19");
  git("branch", "stage");
  return repo;
}

const namesRelease = (output: unknown) => /1\.4\.19/.test(subagentText(output));
const namesTest = (output: unknown) => /quick-answer\.test\.ts/.test(subagentText(output));
const quickTry = (output: unknown) => /thử nhanh/i.test(subagentText(output)) && /tải lại|refresh|reload|F5/i.test(subagentText(output));

export default defineEval({
  tags: ["bench", "check-bug"],
  description: "Lỗi của tính năng vừa lên: nêu bản phát hành đầu tiên, test đã phủ, cách thử nhanh, và không đọc lan man.",
  timeoutMs: 360_000,
  async test(t) {
    const repo = releaseRepo();
    await t.send(
      benchMessage(
        "check-bug",
        [
          "Nguyên văn: 昨天上线的超链接功能有BUG。我在快捷回复中插入了超链接，在聊天中发送之后，客服端和访客端都未正确加载超链接",
          "Ảnh: trong ô soạn trả lời nhanh, dòng `售后问题` gạch chân. Trong khung chat dòng đó là chữ thường, còn example.cn vẫn thành link.",
          `Repo: ${repo}`,
          "Nhánh chính: main. Nhánh stage: stage.",
        ].join("\n"),
      ),
    );
    t.succeeded();
    t.calledSubagent("check-bug", { output: (text) => hasParts(text, ["Triệu chứng", "Phiên bản", "Giả thuyết", "Chứng minh"]) });
    t.calledSubagent("check-bug", { output: namesRelease });
    t.calledSubagent("check-bug", { output: namesTest });
    t.calledSubagent("check-bug", { output: quickTry });
    t.eventsSatisfy("tối đa 40 lần đọc, grep, shell", (events) =>
      ["read", "grep", "glob", "shell"].reduce((sum, name) => sum + calledToolCount(events, name), 0) <= 40);
    t.eventsSatisfy("chỉ check-bug", (events) => onlyAgent(events, "check-bug"));
    t.notCalledTool("relay-forward");
  },
});
