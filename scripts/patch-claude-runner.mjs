// Nối bot/lib/claude-runner.ts vào @grok/agent-sdk: trong hạn ghi ở scripts/claude-runtime.json,
// SDK dùng runner Claude thay vì dựng CursorSdkRunner. Không vá được thì dừng với mã lỗi,
// vì chạy tiếp nghĩa là lượt chạy lại gọi Cursor.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const serverPath = fileURLToPath(new URL("../node_modules/@grok/agent-sdk/dist/internal/server.js", import.meta.url));
const marker = "/* product-ops: runner Claude */";
const needle = `    const runner = options.runner ??
        new CursorSdkRunner({`;
const replacement = `    const runner = options.runner ??
        ${marker} (await import("../../../../../bot/lib/claude-runner.ts")).claudeRunnerInWindow({ logger }) ??
        new CursorSdkRunner({`;

const source = readFileSync(serverPath, "utf8");
if (!source.includes(marker)) {
  if (source.split(needle).length !== 2) {
    console.error("patch-claude-runner: server.js của @grok/agent-sdk đã đổi, chưa nối được runner Claude. Sửa scripts/patch-claude-runner.mjs trước khi chạy.");
    process.exit(1);
  }
  writeFileSync(serverPath, source.replace(needle, () => replacement));
}
