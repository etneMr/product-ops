// Server cho luồng DM: owner nhắn bot trong Lark, bot trả lời trong DM.
// usage: npm run dm            (port 4310, đổi bằng PRODUCT_OPS_PORT)
// Nhận tin không cần port: lark-cli tự kết nối ra Lark. Port chỉ cho server agent và GET /product-ops/v1/channels/lark-dm/status.
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = Number(process.env.PRODUCT_OPS_PORT || 4310);

const free = await new Promise((resolve) => {
  const probe = createServer().once("error", () => resolve(false)).once("listening", () => probe.close(() => resolve(true)));
  probe.listen(port, "127.0.0.1");
});
if (!free) {
  console.error(`Port ${port} đang bận. Đặt PRODUCT_OPS_PORT=<port khác> rồi chạy lại.`);
  process.exit(2);
}

const child = spawn("agent-sdk", ["dev", "--dir", root, "--port", String(port), "--no-playground"], {
  stdio: "inherit",
  env: { ...process.env, LARK_DM_LISTEN: "1" },
});
console.log(`product-ops DM server: http://127.0.0.1:${port}  (status: /product-ops/v1/channels/lark-dm/status)`);
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
child.on("exit", (code) => process.exit(code ?? 0));
