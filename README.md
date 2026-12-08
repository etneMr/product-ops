# product-ops

Agent cửa ngõ cho việc product-ops, viết bằng `@grok/agent-sdk`. Agent nhận câu hỏi bằng tiếng Việt và giao việc cho đúng một agent con:

| Agent con | Việc |
| --- | --- |
| `find-bug` | Tìm log liên quan và nói chỗ, lý do |
| `summarize-report` | Tóm tắt một hội thoại hoặc report |
| `check-bug` | Đối chiếu bug với source đã analyze bằng GitNexus |
| `prd-digest` | Lập mục lục PRD, trả lời một yêu cầu, đọc và gửi tin Lark |
| `lark-relay` | Tóm tắt tin mới trong một nhóm Lark và gửi cho chủ sở hữu |

Prompt của agent nằm ở `bot/instructions.md`. Hướng dẫn cho coding agent nằm ở `AGENTS.md`.

## Yêu cầu

- Node 22.13 trở lên. Không chạy CLI bằng Bun.
- Tài khoản Cursor đã đăng nhập: `npx agent-sdk login`, hoặc biến `CURSOR_API_KEY`. Lượt chạy của model cần cái này.
- [`lark-cli`](https://www.npmjs.com/package/@larksuite/cli) trên `PATH` (hoặc đặt `LARK_CLI` là đường dẫn tới nó), đã `config init` cho app Lark và `auth login`.
- Tùy chọn: `gitnexus` cho `trace-repo` và bản đồ dự án. Host tự gọi `npx -y gitnexus@latest mcp`.

## Cài đặt

```bash
npm install
```

`postinstall` chạy `scripts/patch-playground-upload.mjs` để thêm nút tải ảnh vào playground.

Tạo `.env.local` ở gốc repo (đã có trong `.gitignore`):

```bash
MEEGLE_MCP_TOKEN=<token MCP của Meegle>
```

Kiểm tra Lark CLI:

```bash
lark-cli auth status --json --verify
```

## Chạy

```bash
npm run dev
```

Mở URL `playground` mà lệnh in ra. `dev` và `serve` tự nạp `.env.local`.

`npm run dev` bật luôn listener Lark cho `lark-relay`. Log có dòng `lark-relay: đang đọc nhóm ... bằng user token`. Muốn chạy mà không nghe Lark:

```bash
npm run dev:quiet
```

## Lark relay

Lark chỉ đẩy event tin nhắn (`im.message.receive_v1`) cho bot. Để không phải thêm bot vào nhóm, `bot/lib/relay-runner.ts` đọc các cuộc hội thoại đang theo dõi bằng user token: cứ 30 phút chạy `lark-cli im +chat-messages-list --as user --start <mốc> --page-all` cho từng cuộc, rồi so `message_id` với danh sách đã thấy trong `host.kv`. Mỗi cuộc có mốc thời gian riêng (`relay/cursor/<chat_id>`), đọc lùi 2 phút để không hụt tin ở ranh giới. Lần đầu chỉ ghi mốc, không gửi tin cũ. Mỗi tin mới của người dùng mở một phiên. Cửa ngõ giao phiên đó cho `lark-relay`. Agent này tóm tắt rồi gọi `relay-forward`, tool này gửi tin riêng cho chủ sở hữu bằng bot của app `cli_ab983b383af89f01` (Bucci's Lark CLI), không gửi bằng tài khoản user.

- User đã `lark-cli auth login` phải ở trong các cuộc hội thoại đó và có scope `im:message.group_msg:get_as_user`. Bot không cần ở trong nhóm.
- Eval trong playground không gửi tin thật: `relay-forward` trả `reason: eval`.
- Bấm **lark-relay** trong danh sách agent ở thanh bên (`/product-ops/v1/channels/lark-relay/board/status`) để xem trạng thái, lần đọc tiếp theo, log trực tiếp, và tin gần đây kèm link tới phiên. Dòng đó hiện Đang chạy khi listener đang bật. Nút Bật, Khởi động lại, Tắt, Kiểm tra quyền. Độ trễ tối đa khoảng 30 phút; muốn đọc ngay thì bấm Khởi động lại. Khi một lần đọc lỗi (ví dụ Lark trả 429 hoặc token hết hạn), nó tự thử lại sau 10, 30, rồi 60 giây. Log chỉ nằm trong bộ nhớ của server, nên restart server thì log mất.
- Chọn cuộc hội thoại: ở mục **Cuộc hội thoại** trên trang đó, bấm Lấy danh sách (`lark-cli im +chat-list --as user --types group,p2p`), rồi Theo dõi hoặc Bỏ theo dõi từng cuộc hay nhiều cuộc đã chọn. Danh sách theo dõi lưu trong `relay/subscriptions` của `host.kv`. Cuộc mới theo dõi được ghi mốc ngay, nên tin cũ không bị gửi. Bỏ theo dõi thì xóa mốc của cuộc đó.
- `lark-relay` và `prd-digest` luôn gọi `lark-cli` với app thật `cli_ab983b383af89f01`, không đi theo profile test company. Người nhận bản tóm tắt là open id trong `bot/lib/relay-targets.ts`. Chưa theo dõi cuộc nào thì relay không đọc tin.
- `relay-forward` không gửi khi listener tắt, khi phiên là eval, hoặc khi `message_id` đó đã gửi rồi.
- Listener cần `lark-cli` và keychain trên máy. Nó chỉ chạy local, không chạy trên Cursor hosting.

## Kiểm tra

```bash
npx agent-sdk validate --dir .
npm run check
npx agent-sdk eval --dir . --list
```

`run` và `eval` không nạp `.env.local`. Nạp file đó trước, nếu không kết nối Meegle trả `unauthorized` và mọi phiên đều hỏng:

```bash
( set -a; . ./.env.local; set +a; npx agent-sdk eval --dir . )
( set -a; . ./.env.local; set +a; npx agent-sdk eval --dir . lark-relay )
( set -a; . ./.env.local; set +a; npx agent-sdk run --dir . --message "Tóm tắt report này: ..." )
```

## Cấu trúc

```
bot/
  agent.ts            model, hosting, secret
  instructions.md     prompt của cửa ngõ
  tools/              mỗi file là một tool (tên file là tên tool)
  subagents/<id>/     agent con: agent.ts + instructions.md
  channels/           map, upload, usage, lark-relay
  skills/             lark, prd-outline
  schedules/          weekday-digest (08:00 giờ Việt Nam, thứ Hai đến thứ Sáu)
  mcp-connections/    meegle (chỉ đọc)
  host-connections/   gitnexus
  hooks/              memory, usage
  lib/                code dùng chung, không được discover
evals/                eval theo filesystem
scripts/              patch playground
```

Agent con chỉ nhận `description`, model và prompt. Tool, skill, và channel của agent con phải đặt ở cấp gốc `bot/`.

## Deploy

1. Commit và push lên một nhánh.
2. `npx agent-sdk validate --dir .`
3. `npx agent-sdk deploy --dir . --dry-run --json`, xem lại slug và ref.
4. `npx agent-sdk deploy --dir .` trong terminal của bạn. Lần deploy đầu in một alias token một lần. Cất token đó.
5. Đặt secret: `printf %s "$MEEGLE_MCP_TOKEN" | npx agent-sdk secret set product-ops MEEGLE_MCP_TOKEN`.

Tool dùng `lark-cli`, thư mục local, hoặc GitNexus chỉ chạy được trên máy có các công cụ đó.
