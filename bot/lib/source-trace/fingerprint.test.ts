import assert from "node:assert/strict";
import test from "node:test";
import { extractNeedles } from "./fingerprint";

const by = (needles: ReturnType<typeof extractNeedles>, kind: string) => needles.filter((n) => n.kind === kind).map((n) => n.value);

test("fingerprint: thông báo lỗi, mã lỗi, route, i18n key", () => {
  const n = extractNeedles([
    'Agent báo hiện "Conversation is already closed" khi bấm gửi, POST /cs/v1/conversations/{id}/messages trả 40012',
    "console: ERR_CONV_CLOSED, key chat.input.closed_hint không dịch, code: 40012",
  ]);
  assert.ok(by(n, "message").includes("Conversation is already closed"));
  assert.ok(by(n, "route").includes("/cs/v1/conversations/{id}/messages"));
  assert.ok(by(n, "code").includes("ERR_CONV_CLOSED"));
  assert.ok(by(n, "code").includes("40012"));
  assert.ok(by(n, "i18n").includes("chat.input.closed_hint"));
  assert.equal(n[0]!.kind, "code", "mã lỗi xếp trước");
});

test("fingerprint: bỏ mốc chung, tên file, domain, trace id; có trần", () => {
  const n = extractNeedles([
    'màn hình hiện "error" và "Failed" rồi "loading"',
    "xem app.module.ts và cs.wellytalk.com, window.location.href",
    "trace 4bf92f3577b34da6a3ce929d0e0e4736",
    ...Array.from({ length: 12 }, (_, i) => `"thông báo lỗi riêng số ${i + 100}"`),
  ]);
  assert.deepEqual(by(n, "i18n"), []);
  assert.ok(!n.some((x) => ["error", "Failed", "loading"].includes(x.value)));
  assert.ok(!n.some((x) => /4bf92f/.test(x.value)));
  assert.ok(by(n, "message").length <= 4);
  assert.ok(n.length <= 8);
});

test("fingerprint: stack Java và Go", () => {
  const n = extractNeedles(["at com.stack.chat.ConvService.close(ConvService.java:88)", "cs-chat-rpc/internal/logic/close_logic.CloseConv(...)"]);
  assert.ok(by(n, "symbol").some((v) => v.includes("ConvService.close")));
});

test("fingerprint: chuỗi ngắn trong ngoặc không làm lệch cặp ngoặc sau, và chữ không có từ nào thì bỏ", () => {
  // Rút gọn từ mô tả ảnh của lượt candidate 2026-12-26, nơi `, URL` và `và đóng` từng thành mốc tìm.
  const n = by(extractNeedles(['Chrome Android, giờ "10:57", URL "localhost:8765/host.htm…", nút thu nhỏ "–" và đóng "X", bộ đếm "0/4000", nút “Bắt đầu cuộc trò chuyện”, 「回到最新消息」']), "message");
  assert.deepEqual([...n].sort(), ["Bắt đầu cuộc trò chuyện", "localhost:8765/host.htm…", "回到最新消息"].sort());
});

test("fingerprint: dấu nháy trong từ và đoạn giữa hai giá trị trống không phải câu trích", () => {
  assert.deepEqual(extractNeedles(["the visitor's messages and the reply box don't show up", "user_id= ' ' & user_name = ' '", `user_id = (chỉ có "' '") & user_name = (chỉ có "' '")`]), []);
  assert.deepEqual(by(extractNeedles(["báo 'Something is really broken' khi lưu"]), "message"), ["Something is really broken"]);
});
