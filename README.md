# product-ops

Agent cửa ngõ cho việc product-ops, viết bằng `@grok/agent-sdk`. Đây là runtime local cho một người dùng trên máy Mac cá nhân. Agent nhận câu hỏi bằng tiếng Việt và điều phối các agent con:

| Agent con | Việc |
| --- | --- |
| `find-bug` | Tìm log liên quan và nói chỗ, lý do |
| `summarize-report` | Tóm tắt một hội thoại hoặc report |
| `check-bug` | Đối chiếu bug với source đã analyze bằng GitNexus |
| `prd-digest` | Lập mục lục PRD, trả lời một yêu cầu, đọc và gửi tin Lark |
| `classify` | Chọn route cho room |
| `clarify` | Nêu yêu cầu, câu còn mở và chỗ lệch PRD |
| `coding` | Sửa code trong checkout đã chốt, tạo branch và commit local |
| `judge` | Chấm specialist output thành pass, retry hoặc ask |
| `output` | Viết câu cuối và giữ gate gửi private Lark summary |
| `lark-relay` | ID vận hành/bench của listener; không trực tiếp tóm tắt tin |
| `tuner` | Viết plan tối ưu prompt từ các case đã chấm |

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

Mở `http://127.0.0.1:5173/`. Agent dev process tự nạp `.env.local`.

`npm run dev` chạy agent API ở `http://127.0.0.1:3000`, web ở `http://127.0.0.1:5173`, và bật listener Lark. Log có dòng `lark-relay: đang đọc nhóm ... bằng user token`. Muốn chạy mà không nghe Lark:

```bash
npm run dev:quiet
```

### Model riêng theo từng agent (`plan-model`)

Mỗi subagent có thể chạy bằng model khác Cursor qua file `bot/subagents/<id>/model.dev.local.json` (Git bỏ qua). Thiếu file hoặc `enabled: false` thì agent dùng Cursor như cũ. Phase 0 mới bật cho `classify`; [mẫu cấu hình](bot/subagents/classify/model.dev.example.json).

| `provider` | Gọi gì | Tính vào đâu | Trường |
| --- | --- | --- | --- |
| `claude-plan` | `claude -p` (Claude Code CLI) | Quota gói Claude Pro/Max | `model`: `haiku`, `sonnet`, `opus` hoặc ID đầy đủ |
| `codex-plan` | `codex exec` | Quota gói ChatGPT | `model` tùy chọn |
| `openai-api` | Endpoint Chat Completions | API key, tính theo token | `endpoint`, `model`, `apiKey` |

`claude-plan` cần `claude` đã `/login` bằng tài khoản gói. Host bỏ mọi biến `ANTHROPIC_*` khi gọi, tắt mọi tool của CLI và chạy trong thư mục tạm trống, nên lượt gọi không dùng API key và không đọc repo. `codex-plan` cần `codex login` bằng ChatGPT, chạy sandbox `read-only`. Dạng config cũ của classify (`enabled`, `endpoint`, `model`, `apiKey`, không có `provider`) vẫn đọc như `openai-api`.

Khởi động lại dev server sau khi sửa config. Thử riêng bằng `npm run bench -- classify "Tìm log lỗi đăng nhập."`. Khi bật, Cursor vẫn chạy cửa ngõ và một lượt ngắn của agent để gọi `plan-model` rồi ghi route; phần suy nghĩ do model riêng làm. Provider lỗi (hết quota, chưa đăng nhập) thì lượt dừng ở bước đó với dòng `Lỗi <agent>:`.

## Lark relay

Lark chỉ đẩy event tin nhắn (`im.message.receive_v1`) cho bot. Để không phải thêm bot vào nhóm, `bot/lib/relay-runner.ts` đọc các cuộc hội thoại đang theo dõi bằng user token: cứ 30 phút chạy `lark-cli im +chat-messages-list --as user --start <mốc> --page-all` cho từng cuộc, rồi so `message_id` với danh sách đã thấy trong `host.kv`. Mỗi cuộc có mốc thời gian riêng (`relay/cursor/<chat_id>`), đọc lùi 2 phút để không hụt tin ở ranh giới. Lần đầu chỉ ghi mốc, không gửi tin cũ.

Mỗi user message mới hiện mở một session riêng. Message đi qua gateway, `classify` và room; khi route/gate cho phép, `output` gọi `relay-forward` để gửi private summary cho owner. `lark-relay` không còn trực tiếp tóm tắt hoặc gửi tin.

Listener hiện chưa đọc reply trong Lark thread, chưa group nhiều message thành incident và chưa chạy investigation dài. Thread discovery/polling là capability được lên kế hoạch trong [`docs/plans/proactive-investigation.md`](docs/plans/proactive-investigation.md), không phải hành vi hiện tại.

- User đã `lark-cli auth login` phải ở trong các cuộc hội thoại đó và có scope `im:message.group_msg:get_as_user`. Bot không cần ở trong nhóm.
- Eval trong playground không gửi tin thật: `relay-forward` trả `reason: eval`.
- Bấm **lark-relay** trong danh sách agent ở thanh bên (`/product-ops/v1/channels/lark-relay/board/status`) để xem trạng thái, lần đọc tiếp theo, log trực tiếp, và tin gần đây kèm link tới phiên. Dòng đó hiện Đang chạy khi listener đang bật. Nút Bật, Khởi động lại, Tắt, Kiểm tra quyền. Độ trễ tối đa khoảng 30 phút; muốn đọc ngay thì bấm Khởi động lại. Khi một lần đọc lỗi (ví dụ Lark trả 429 hoặc token hết hạn), nó tự thử lại sau 10, 30, rồi 60 giây. Log chỉ nằm trong bộ nhớ của server, nên restart server thì log mất.
- Chọn cuộc hội thoại: ở mục **Cuộc hội thoại** trên trang đó, bấm Lấy danh sách (`lark-cli im +chat-list --as user --types group,p2p`), rồi Theo dõi hoặc Bỏ theo dõi từng cuộc hay nhiều cuộc đã chọn. Danh sách theo dõi lưu trong `relay/subscriptions` của `host.kv`. Cuộc mới theo dõi được ghi mốc ngay, nên tin cũ không bị gửi. Bỏ theo dõi thì xóa mốc của cuộc đó.
- `lark-relay` và `prd-digest` luôn gọi `lark-cli` với app thật `cli_ab983b383af89f01`, không đi theo profile test company. Người nhận bản tóm tắt là open id trong `bot/lib/relay-targets.ts`. Chưa theo dõi cuộc nào thì relay không đọc tin.
- `relay-forward` không gửi khi listener tắt, khi phiên là eval, hoặc khi `message_id` đó đã gửi rồi.
- App Lark hiện được cố định trong `bot/lib/lark-bin.ts`; owner nhận private summary được cố định trong `bot/lib/relay-targets.ts` vì đây là single-user local runtime.
- Listener cần `lark-cli` và keychain trên máy. Nó chỉ chạy local, không chạy trên Cursor hosting.

## Schedule

`weekday-digest` chạy lúc 08:00 giờ Việt Nam từ thứ Hai đến thứ Sáu. Schedule chỉ chạy khi local runtime đang hoạt động.

## Terminal

Chạy workflow, chạy từng agent, test, và debug không cần trình duyệt: [`docs/terminal.md`](docs/terminal.md). Agent dùng skill [`.cursor/skills/terminal-run/SKILL.md`](.cursor/skills/terminal-run/SKILL.md).

```bash
npm run room -- --message "Tóm tắt report này: ..."
npm run bench -- clarify "Yêu cầu: thêm nút xóa nhãn."
npm run eval -- clarify
npm run trace -- .agent-serve/traces/<sessionId>.ndjson
```

## Kiểm tra

```bash
npx agent-sdk validate --dir .
npm run check
npm test
npm --prefix web run build
npx agent-sdk eval --dir . --list
```

`npm run check` chỉ typecheck `bot/` và `evals/`. Web có typecheck/build riêng qua `npm --prefix web run build`. `npm test` chạy unit test bằng `tsx --test bot/lib/*.test.ts`.

`run` và `eval` không nạp `.env.local`. Nạp file đó trước khi cần Meegle. Kết nối Meegle là optional: thiếu token không được chặn route không dùng Meegle. Việc cần Meegle thì báo thiếu token hoặc Meegle không đọc được.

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
docs/plans/           kế hoạch implementation sau quality baseline
docs/terminal.md      chạy workflow, từng agent, test và debug bằng terminal
docs/reviews/         biên bản kiểm tra và kịch bản retest
scripts/              patch playground
```

Agent con chỉ nhận `description`, model và prompt. Tool, skill, và channel của agent con phải đặt ở cấp gốc `bot/`.

## Hosted deploy (không phải target hiện tại)

Runtime đã chốt chạy trên máy Mac cá nhân. Các bước dưới đây chỉ để tham khảo; Lark user keychain, checkout local và GitNexus không tự hoạt động trên hosted runtime.

1. Commit và push lên một nhánh.
2. `npx agent-sdk validate --dir .`
3. `npx agent-sdk deploy --dir . --dry-run --json`, xem lại slug và ref.
4. `npx agent-sdk deploy --dir .` trong terminal của bạn. Lần deploy đầu in một alias token một lần. Cất token đó.
5. Đặt secret: `printf %s "$MEEGLE_MCP_TOKEN" | npx agent-sdk secret set product-ops MEEGLE_MCP_TOKEN`.

Tool dùng `lark-cli`, thư mục local, hoặc GitNexus chỉ chạy được trên máy có các công cụ đó.
