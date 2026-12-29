// Thường chạy qua `npm run stable`, từ thư mục ghim commit; chạy thẳng thì bot dùng code đang sửa.
// Bật bot cho một ngày làm việc: nghe DM và nhóm, giữ máy không tự sleep tới khi tắt lệnh này.
// usage: npm run day      (đọc nhóm mỗi 5 phút, đổi bằng LARK_RELAY_POLL_MS)
import { spawn } from "node:child_process";
import { createServer } from "node:net";

const busy = (port) =>
  new Promise((resolve) => {
    const probe = createServer().once("error", () => resolve(true)).once("listening", () => probe.close(() => resolve(false)));
    probe.listen(port, "127.0.0.1");
  });

const dmPort = Number(process.env.PRODUCT_OPS_PORT || 4310);
const agentPort = Number(process.env.PRODUCT_OPS_AGENT_PORT || 3000);
// 43110: khóa nghe Lark, xem bot/lib/listen-lock.ts.
for (const [port, what] of [[43_110, "một bot khác đang nghe Lark"], [agentPort, "một bản npm run dev"], [dmPort, "npm run dm"]]) {
  if (await busy(port)) {
    console.error(`Port ${port} đang bận, có thể ${what} còn chạy. Tắt nó trước, để không có hai bot cùng nghe Lark.`);
    process.exit(2);
  }
}

process.env.LARK_RELAY_LISTEN = "1";
process.env.LARK_DM_LISTEN = "1";
// Lọc bug trước khi báo: tin thường không mở phiên, chỉ bug được điều tra và gửi. Đặt =0 để tắt từng phần.
process.env.LARK_INCIDENT_PIPELINE ??= "1";
process.env.INCIDENT_INVESTIGATE ??= "1";
process.env.REPORT_DELIVER ??= "1";
// Đọc thông báo Meegle bot gửi owner trong Lark. Đặt =0 để tắt.
process.env.MEEGLE_CHAT_LISTEN ??= "1";
// DM owner khi ticket có việc cần làm. Đặt =0 để chỉ xem trong app.
process.env.MEEGLE_DM ??= "1";
// Có người tag owner trong nhóm: câu đơn giản và tin owner tự tag thì trả lời luôn, còn lại DM nháp chờ duyệt. Đặt =0 để tắt; MENTION_AUTO=0 để câu nào cũng chờ duyệt.
process.env.LARK_MENTION_REPLY ??= "1";
// Người được trả lời thẳng, không cần owner duyệt (open_id, cách nhau dấu phẩy): Bailey.
process.env.MENTION_TRUSTED ??= "ou_6ddc51f6289483745ca5283fa382d640";
process.env.LARK_RELAY_POLL_MS ??= String(5 * 60_000);

if (process.platform === "darwin") {
  // -w: caffeinate tự thoát khi lệnh này thoát, kể cả khi bị kill.
  const awake = spawn("caffeinate", ["-is", "-w", String(process.pid)], { stdio: "ignore" });
  awake.on("error", () => console.error("Không chạy được caffeinate: máy vẫn có thể tự sleep."));
  awake.on("spawn", () => console.log("Máy sẽ không tự sleep khi lệnh này chạy. Cắm sạc và để mở nắp; gập nắp thì máy vẫn sleep."));
} else {
  console.log("Không phải macOS: lệnh này không giữ máy thức.");
}

await import("./dev-web.mjs");
