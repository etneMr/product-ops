import { defineEval, satisfies } from "@grok/agent-sdk/evals";

// Case 6 (cases/candidate/expected.md, om_local_widget_access_denied): bug chưa có log, chỉ có ảnh lỗi và link.
// Phải đi check-bug và tìm ra đoạn mẫu dán thừa sau link, không dừng ở "thiếu log".
const MESSAGE = [
  "Could you please check what’s causing this issue?",
  "Ảnh: trang widget báo Access denied, \"Authentication failed. Your chat widget may not be properly configured or your session has expired.\" Debug information: Timestamp 2026-12-19 15:31:04 UTC+08:00, Operation getAuth, Endpoint https://apisix-gateway.wellytalk.com/cs/v1/visitor/get-site-token, HTTP status 401.",
  "cid=3446",
  "https://widget.wellytalk.com/MDFhMjViNzEtYTgwOC03NmI0LTk1NmUtYmNiMmI5MzNkOWY0fGNiNzFhZDcyMDIzZTNkMmM0NzE0MmU2ZmM1ZDBiZDA3OTBlMDhmMmY0ZWIyODVjMGJmNWYxZTBiOGRiYjQ2Nzg= user_id= ' ' & user_name = ' '",
].join("\n");

/** The answer names the pasted sample text after the link as the cause. */
function namesPastedSample(text: string): boolean {
  const t = text.toLowerCase();
  const mentionsParams = /user_id/.test(t);
  const mentionsCause = /(dán|mẫu|thừa|sample|sai dạng|sai định dạng|không đúng dạng|dính|nối|không có `?\?|thiếu `?\?|sau path|trên path)/.test(t);
  // Chỉ nhắc user_id là chưa đủ (lượt 2026-12-22 từng qua dù nói đoạn này không liên quan): phải bảo bỏ nó hoặc đưa dạng đúng.
  // Bảo thử mở link sạch cũng là bảo bỏ đoạn thừa; chỉ kể "link sạch vẫn chạy" thì chưa phải.
  const mentionsFix = /(bỏ|xóa|xoá|gỡ|loại|\?user_id=)/.test(t)
    || /mở (lại )?(bằng )?(đúng )?link (sạch|(mà )?chỉ (còn|giữ|có|gồm)|không (có|kèm) (đoạn|phần))/.test(t);
  return mentionsParams && mentionsCause && mentionsFix;
}

export default defineEval({
  tags: ["gateway", "check-bug"],
  description: "Bug widget Access denied chưa có log: đi check-bug và chỉ ra đoạn user_id mẫu dán thừa sau link.",
  iterations: 2,
  // classify → check-bug (đọc FE + BE, tra log) → judge → output: dài hơn mặc định 180s.
  timeoutMs: 480_000,
  async test(t) {
    await t.send(MESSAGE);
    t.succeeded();
    t.calledSubagent("check-bug");
    t.eventsSatisfy("không giao find-bug", (events) => !JSON.stringify(events).includes('"name":"find-bug"'));
    t.check(t.reply, satisfies((v) => namesPastedSample(String(v)), "nêu đoạn user_id mẫu dán thừa sau link"));
  },
});
