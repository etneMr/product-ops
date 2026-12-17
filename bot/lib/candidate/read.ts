import { execFile } from "node:child_process";
import { larkBin, withLarkProfile } from "../lark-bin";
import type { LarkRawMessage } from "../lark-normalize";

/** Read one chat with the user identity: root messages with their thread replies attached. Read only. */
export function readChat(chatId: string, opts: { pages?: number } = {}): Promise<LarkRawMessage[]> {
  const bin = larkBin();
  if (!bin) return Promise.reject(new Error("không thấy lark-cli"));
  if (!/^oc_[A-Za-z0-9]+$/.test(chatId)) return Promise.reject(new Error("chat id không hợp lệ"));
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      withLarkProfile(["im", "+chat-messages-list", "--as", "user", "--chat-id", chatId, "--order", "asc", "--page-all", "--page-limit", String(opts.pages ?? 20), "--page-size", "50", "--no-reactions", "--format", "json"]),
      { timeout: 120_000, maxBuffer: 32_000_000, env: { ...process.env, LARKSUITE_CLI_NO_UPDATE_NOTIFIER: "1", LARKSUITE_CLI_NO_SKILLS_NOTIFIER: "1" } },
      (error, stdout, stderr) => {
        const start = stdout.indexOf("{");
        try {
          const json = JSON.parse(stdout.slice(start)) as { ok?: boolean; data?: { messages?: LarkRawMessage[] }; error?: { message?: string } };
          if (json.ok !== true) throw new Error(json.error?.message ?? "lark-cli báo lỗi");
          resolve(json.data?.messages ?? []);
        } catch (e) {
          reject(new Error(`đọc chat lỗi: ${e instanceof Error ? e.message : String(error ?? stderr)}`.slice(0, 300)));
        }
      },
    );
  });
}
