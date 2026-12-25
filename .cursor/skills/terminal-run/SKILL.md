---
name: terminal-run
description: >-
  Chạy workflow hoặc từng agent của product-ops bằng terminal, rồi test và
  debug không cần trình duyệt. Dùng khi cần chạy phòng, bench một agent,
  eval, đọc trace, gọi tool, hoặc debug session, prompt, route, Stop, Meegle.
---

# Chạy, test, và debug bằng terminal

Đọc skill này trước khi chạy model, eval, hoặc debug hành vi agent. Làm trên terminal. Không mở trình duyệt trừ khi tin nhắn hiện tại yêu cầu rõ.

Chi tiết lệnh, input mẫu, và cách đọc artifact: [docs/terminal.md](../../../docs/terminal.md).

## Luật

- Chạy từ gốc repo, Node 22.13 trở lên. Không dùng Bun.
- `npm run room`, `npm run bench`, và `npm run eval` nạp `.env.local` nếu biến chưa có. Không in secret.
- Workflow dùng tin người dùng. Một agent dùng bench.
- Đọc trace hoặc artifact trước khi kết luận. Không đoán từ câu cuối.
- `run` và `eval` gọi model thật. Không gửi private Lark trừ khi owner đã xác nhận tin thử và nơi nhận.

## Chọn lệnh

| Việc | Lệnh |
| --- | --- |
| Kiểm tra project | `npm run validate` rồi `npm run check` |
| Xem tool và subagent | `npm run info` |
| Unit test host | `npm test` |
| Liệt kê eval | `npm run eval:list` |
| Chạy cả phòng | `npm run room -- --message "…"` |
| Chạy một agent | `npm run bench -- <agent> …` |
| Chạy eval | `npm run eval -- [id…]` |
| Đọc trace | `npm run trace -- <file.ndjson>` |
| Chấm pipeline trên case của owner | `npm run candidate -- --chat oc_… --expect-file cases/candidate/expected.md` |
| Xem AI đang làm trong repo | `npm run watch-job -- <jobId>` |
| Gọi tool không qua model | `npx agent-sdk tool call <tool> --input '{…}' --json` |

Agent bench hợp lệ: `classify`, `find-bug`, `check-bug`, `prd-digest`, `summarize-report`, `clarify`, `coding`, `judge`, `output`, `lark-relay`, `tuner`.

## Workflow

```bash
mkdir -p .agent-serve/terminal
npm run room -- --json --no-stream \
  --trace .agent-serve/terminal/room.ndjson \
  --message "Tóm tắt report này:
Họp chốt phát hành thứ sáu. An viết ghi chú."
npm run trace -- .agent-serve/terminal/room.ndjson
```

Tin thường đi `classify` → specialist → `judge` → `output`. Có dòng `hỏi:` hoặc `need-input` thì dừng trước `judge`/`output`.

Nhiều lượt: truyền nhiều `--message` trong một lệnh. Server tạm mất khi lệnh kết thúc, nên muốn nối phiên qua nhiều lệnh thì bật server riêng và dùng `--url`, xem `docs/terminal.md` mục 4.2.

## Một agent

```bash
npm run bench -- clarify --json --trace .agent-serve/terminal/clarify.ndjson <<'EOF'
Yêu cầu: thêm nút xóa nhãn.
PRD đã lưu:
## Nhãn
Chỉ có nút tạo. Không có nút xóa.
EOF
```

Bench chỉ được gọi đúng agent đó. Câu trả lời là nguyên văn agent đó.

Tự viết tin bench khi không dùng script:

```text
[product-ops bench]
agent: clarify
---
<input của agent>
```

## Eval

```bash
npm run eval -- clarify
npm run eval -- clarify/missing-prd
npm run eval -- intake/clarify-analysis intake/clarify-room
npm run eval -- --tag bench
npm run eval
```

Case fail nằm dưới `.agent-serve/evals/<stamp>/`. Đọc JSON của case đó trước khi sửa prompt hoặc eval. Không nới gate để cho qua.

## Debug

1. `npm run validate` và `npm run check`.
2. `npm run info`.
3. Nghi tool: `tool call`.
4. Nghi một agent: `npm run bench`.
5. Nghi cả phòng: `npm run room`.
6. Cần khóa hành vi: `npm run eval` đúng case.
7. Đọc trace bằng `npm run trace` hoặc `npx agent-sdk session get --file <trace>`.

Trên trace, xem:

- `subagent.called`: agent đã chạy
- `actions.requested`: tool và tham số
- `model_call.completed`: số lần gọi model và token
- `turn.failed`: lỗi hoặc bị dừng

Khi debug phòng, kiểm tra route của `classify`, dòng `hỏi:`, việc `judge`/`output` sau câu hỏi, `clarify` có trộn hai mode không, số lần `prd-table` `find`, và có đọc `memory/` hay `journal.jsonl` không.

Server đang chạy debug bằng `--url http://127.0.0.1:3000`. `session list`, `session get`, `logs --once`, và `POST /product-ops/v1/session/<id>/stop` không cần trang web.

## Không làm

- Không chạy CLI bằng Bun.
- Không dùng `node --test bot/lib/*.test.ts`; dùng `npm test`.
- Không kết luận Meegle hỏng cả phòng khi thiếu token. Route không dùng Meegle vẫn phải chạy.
- Không mở browser để thay cho các lệnh trên.
