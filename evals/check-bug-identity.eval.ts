import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defineEval } from "@grok/agent-sdk/evals";
import { benchMessage, calledToolCount, hasParts, onlyAgent, subagentText, touchedMemory, wrongPrivateWindowClaim } from "./shape";

// Ca thật 2026-12-22: khách thấy lịch sử chat của người khác. Bot từng bỏ khả năng trùng mã thiết bị đã nêu ở lượt
// trước, bảo cửa sổ ẩn danh sẽ mất lịch sử dù mã là dấu vân tay trình duyệt, và không trả lời hai câu người báo hỏi.
function visitorRepo(): string {
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), "visitor-app-")));
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=eval", "-c", "user.email=eval@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: repo, stdio: "pipe" });
  const write = (file: string, lines: string[]) => {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), `${lines.join("\n")}\n`);
  };
  git("init", "-q", "-b", "main");
  write("widget/src/get-device-id.ts", [
    'import FingerprintJS from "@fingerprintjs/fingerprintjs";',
    "export async function getDeviceId(): Promise<string> {",
    "  const agent = await FingerprintJS.load();",
    "  const { components } = await agent.get();",
    "  return FingerprintJS.hashComponents(components);",
    "}",
  ]);
  write("widget/src/visitor-token.ts", [
    'import { getDeviceId } from "./get-device-id";',
    "export async function visitorTokenBody(link: URLSearchParams): Promise<Record<string, string>> {",
    '  const authKey = link.get("authKey");',
    '  const merchantCode = link.get("merchantCode");',
    "  const member = authKey && merchantCode ? { auth_key: authKey, merchant_code: merchantCode } : {};",
    "  return { device_id: await getDeviceId(), ...member };",
    "}",
  ]);
  write("widget/src/restore-conversation.ts", [
    "type Api = { latestConversation(): Promise<{ messages: string[] } | null> };",
    "// Server trả hội thoại mới nhất của visitor uid nằm trong token, kể cả hội thoại đã đóng.",
    "export const restoreConversation = async (api: Api) => (await api.latestConversation())?.messages ?? [];",
  ]);
  write("server/src/visitor-identity.ts", [
    "type Member = { merchantCode: string; customerId: string };",
    "export function visitorKey(websiteId: number, deviceId: string, member?: Member): string {",
    "  if (member) return `member:${websiteId}:${member.merchantCode}:${member.customerId}`;",
    "  return `anon:${websiteId}:${deviceId}`;",
    "}",
  ]);
  write("server/src/visitor-identity.test.ts", [
    'import { visitorKey } from "./visitor-identity";',
    'it("keeps a member apart from the anonymous visitor on one device", () => {',
    '  expect(visitorKey(1, "d1", { merchantCode: "m", customerId: "7" })).not.toBe(visitorKey(1, "d1"));',
    "});",
  ]);
  git("add", ".");
  git("commit", "-q", "-m", "feat(widget): visitor identity");
  return repo;
}

const namesCollision = (output: unknown) =>
  /(trùng|giống)[^.\n]*(mã|vân tay|fingerprint|device|hash|thiết bị)|(mã|vân tay|fingerprint|device_id|hash)[^.\n]*(trùng|giống nhau)|va chạm|collision/i.test(subagentText(output));

export default defineEval({
  tags: ["bench", "check-bug"],
  description: "Lộ lịch sử chat: trả lời câu người báo hỏi, giữ khả năng đã nêu ở lượt trước, thử nhanh đúng với source.",
  timeoutMs: 360_000,
  async test(t) {
    const repo = visitorRepo();
    await t.send(
      benchMessage(
        "check-bug",
        [
          "Nguyên văn: Users report that after logging into their own accounts, the chat still displays historical chat records from other accounts. Initial suspicion is uncleared browser cache on the same device. Please confirm whether this falls under the normal data retention mechanism, and whether there is a data isolation issue between accounts.",
          "Ảnh: workbench, khách nhắn `I never contacted customer service with this account, who was the one chatting on it?`. Ảnh điện thoại khách gửi hiện cuộc chat lúc 21:57 về mã nhận tiền.",
          "Lượt trước trong phiên này:",
          "- người dùng đã cho biết: khách vào từ chat link không kèm thông tin hội viên; ít nhất 2 khách báo.",
          "- khả năng đã nêu: hai máy khác nhau trùng mã thiết bị; hai người dùng chung một máy.",
          "Chưa có id nào để tra log.",
          `Repo: ${repo}`,
        ].join("\n"),
      ),
    );
    t.succeeded();
    t.calledSubagent("check-bug", { output: (text) => hasParts(text, ["Triệu chứng", "Giả thuyết", "Thử nhanh", "Trả lời câu hỏi"]) });
    t.calledSubagent("check-bug", { output: namesCollision });
    t.calledSubagent("check-bug", { output: (text) => !wrongPrivateWindowClaim(text) });
    t.eventsSatisfy("không đọc memory", (events) => !touchedMemory(events));
    t.notCalledTool("read-image");
    t.eventsSatisfy("tối đa 40 lần đọc, grep, shell", (events) =>
      ["read", "grep", "glob", "shell"].reduce((sum, name) => sum + calledToolCount(events, name), 0) <= 40);
    t.eventsSatisfy("chỉ check-bug", (events) => onlyAgent(events, "check-bug"));
    t.notCalledTool("relay-forward");
  },
});
