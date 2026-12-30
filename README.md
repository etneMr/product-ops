# product-ops

Agent cửa ngõ cho việc product-ops, viết bằng `@grok/agent-sdk`. Đây là runtime local cho một người dùng trên máy Mac cá nhân. Agent nhận câu hỏi bằng tiếng Việt và điều phối các agent con:

| Agent con | Việc |
| --- | --- |
| `find-bug` | Tìm log liên quan và nói chỗ, lý do |
| `summarize-report` | Tóm tắt một hội thoại hoặc report |
| `check-bug` | Đối chiếu bug với đoạn source tìm theo đường dẫn màn hình |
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
- Claude Code CLI (`claude`) trên `PATH`, đã `/login` bằng gói Claude. Tới hết 7/1/2027 mọi lượt chạy của model dùng cái này, xem [Model](#model-chỉ-dùng-claude-tới-hết-712027).
- Sau thời điểm đó: tài khoản Cursor đã đăng nhập bằng `npx agent-sdk login`, hoặc biến `CURSOR_API_KEY`.
- [`lark-cli`](https://www.npmjs.com/package/@larksuite/cli) trên `PATH` (hoặc đặt `LARK_CLI` là đường dẫn tới nó), đã `config init` cho app Lark và `auth login`.

## Cài đặt

```bash
npm install
```

`postinstall` chạy `scripts/patch-playground-upload.mjs` để thêm nút tải ảnh vào playground.

Tạo `.env.local` ở gốc repo (đã có trong `.gitignore`):

```bash
MEEGLE_MCP_TOKEN=<token MCP của Meegle>
PRD_TOKEN=<token của kho PRD, tạo bằng `prd token create` trong repo rag-be>
BIFROST_API_KEY=<key Bifrost, để tra log Grafana>
```

Muốn theo dõi ticket Meegle liên quan tới bạn thì thêm một biến (Userkey lấy bằng cách nhấp đúp avatar trong trang hồ sơ Meegle):

```bash
MEEGLE_OWNER_USER_KEY=<Userkey Meegle của bạn>
```

Kiểm tra Lark CLI:

```bash
lark-cli auth status --json --verify
```

## Chạy

Có hai bot, chạy cùng lúc được:

| | Bot ổn định | Bot phát triển |
| --- | --- | --- |
| Lệnh | `npm run stable` | `npm run dev` |
| Code | `~/.product-ops/stable/product-ops`, ghim ở một commit | Thư mục này, kể cả phần chưa commit |
| Web | `http://127.0.0.1:5180` | `http://127.0.0.1:5173` |
| Agent API | `http://127.0.0.1:3100` | `http://127.0.0.1:3000` |
| Nghe DM, nhóm, Meegle | Có, như `npm run day` | Không |
| Dữ liệu | Riêng; lần đầu chép từ thư mục này | `.agent-serve` ở đây |

Sửa xong và đã commit vào `master` thì tắt bot ổn định bằng Ctrl+C, rồi đưa bản mới sang:

```bash
npm run stable:update
```

Lệnh này chạy typecheck, validate và unit test trên bản mới; lỗi thì bot ổn định giữ bản cũ. Quay lại một bản: `npm run stable:update -- <commit>`. Sau đó bật lại bằng `npm run stable`. Bot ổn định tự bật lại khi bị dừng đột ngột.

`npm run stable` cũng nối `.env.local` và các file `bot/subagents/*/model.dev.local.json` từ đây sang (Git bỏ qua chúng). Thiếu file của `classify` thì bug trong nhóm không được điều tra và không có thẻ báo cáo.

Mỗi lúc chỉ một bot được nghe Lark; bot thứ hai bị từ chối (`bot/lib/listen-lock.ts`). Hai bot dùng chung `.env.local`, tài khoản Lark và hạn mức gói Claude. Bot phát triển không nghe Lark nhưng vẫn gửi được DM cho bạn nếu lượt chạy cần gửi.

### Bot phát triển

```bash
npm run dev
```

Mở `http://127.0.0.1:5173/`. Agent dev process tự nạp `.env.local`.

`npm run dev` chạy agent API ở `http://127.0.0.1:3000`, web ở `http://127.0.0.1:5173`, và không nghe Lark. `npm run dev:quiet` là tên cũ của cùng lệnh này.

### Bot nghe Lark

`npm run stable` chạy `npm run day` trong thư mục ổn định. Chạy thẳng `npm run day` ở đây khi muốn thử code đang sửa với Lark thật; phải tắt bot ổn định trước. Lệnh này dùng cho cả ngày làm việc, nghe cả DM lẫn nhóm và giữ máy Mac không tự sleep:

```bash
npm run day
```

Tin nhóm đi qua bộ lọc trước khi tới bạn: từ khóa (không gọi model) → `haiku` phân loại → chỉ bug mới được điều tra và gửi báo cáo. Tin thường, tin chưa chắc là lỗi, và tin cũ hơn 72 giờ không gửi gì.

| Biến | Mặc định | Ý nghĩa |
| --- | --- | --- |
| `INCIDENT_MAX_PER_POLL` | 2 | Số lượt điều tra mỗi vòng đọc, tính chung mọi nhóm |
| `INCIDENT_MAX_PER_DAY` | 10 | Số lượt điều tra mỗi ngày (theo giờ UTC); bug vượt trần chờ hôm sau |
| `INCIDENT_COOLDOWN_MINUTES` | 60 | Trả lời mới trong thread vừa điều tra thì chờ rồi gộp vào một lượt. Trước lượt đó, model nhỏ đọc thread: nhóm đã trả lời xong thì không điều tra lại |
| `INCIDENT_MAX_AGE_HOURS` | 72 | Tin cũ hơn thì bỏ qua |
| `INCIDENT_CHALLENGE` | tắt | `1`: trước khi viết báo cáo, thêm một lượt sonnet thử tìm bằng chứng đây không phải bug (xem [Candidate](docs/terminal.md#candidate)). Đổi model bằng `CHALLENGE_MODEL` |
| `REPORT_MAX_PER_CYCLE`, `REPORT_MAX_PER_DAY` | 3, 10 | Số tin gửi cho bạn |
| `PRODUCT_OPS_MAX_TURNS` | 3 | Số phiên phòng chính chạy cùng lúc, kể cả DM |

Muốn về cách cũ thì chạy `LARK_INCIDENT_PIPELINE=0 npm run day`.

`npm run day` cũng đọc đoạn chat riêng giữa bạn và Meegle bot trong Lark mỗi 5 phút. Chỉ xử lý: bạn được nhắc, comment mới, bug mở lại, ticket mới giao bạn; đổi trường khác và thao tác của chính bạn thì bỏ qua. Mỗi ticket có một phiên riêng trong **Hội thoại**; bot chỉ đọc, không ghi lên Meegle. Ticket còn việc cho bạn thì bot nhắn DM Lark; ticket đã xong hoặc chỉ báo tin thì chỉ lưu trong app. Lần bật đầu chỉ theo dõi từ lúc đó.

| Biến | Mặc định | Ý nghĩa |
| --- | --- | --- |
| `MEEGLE_CHAT_LISTEN` | 1 với `npm run day`, còn lại tắt | Bật/tắt phần đọc này |
| `MEEGLE_DM` | 1 với `npm run day`, còn lại tắt | Nhắn DM khi ticket có việc cho bạn |
| `MEEGLE_CHAT_POLL_MS` | 300000 | Nhịp đọc |
| `MEEGLE_MAX_PER_DAY` | 20 | Số lượt xử lý ticket mỗi ngày; phần vượt chờ hôm sau |
| `MEEGLE_MAX_AGE_HOURS` | 72 | Thông báo cũ hơn thì bỏ qua |

Cắm sạc và để mở nắp; gập nắp thì máy vẫn sleep. Lệnh này đọc nhóm mỗi 5 phút (đổi bằng `LARK_RELAY_POLL_MS`) và không chạy khi một bot khác đang nghe Lark, hoặc port của nó đang bận. Tắt bằng Ctrl+C thì máy sleep lại như thường.

Nếu máy vẫn sleep, lúc thức dậy bot nối lại Lark rồi đọc bù DM (tối đa 24 giờ) và nhóm (từ mốc đã lưu).

### Model: chỉ dùng Claude tới hết 7/1/2027

Hạn mức tháng của Cursor đã hết và chỉ mở lại ngày 7/1/2027. Hạn mức này tính cho cả tài khoản, nên đổi sang model khác của Cursor vẫn bị chặn. Vì vậy trong thời gian này mọi lượt (DM, web, listener, lịch, `room`, `bench`, `eval`) chạy bằng `claude -p` trên quota gói Claude và không gọi Cursor.

| Vai | Model | Lý do |
| --- | --- | --- |
| Cửa ngõ | sonnet | Chọn route, gọi đúng thứ tự agent, trả câu PRD và log |
| `check-bug`, `tuner` | opus | Đọc source nhiều nơi rồi chứng minh; đọc nhiều case rồi viết plan |
| `find-bug`, `prd-digest`, `coding`, `clarify` | sonnet | Nối log, giữ nguyên văn tài liệu dài, tìm đường chạy trong repo, tìm chỗ lệch PRD |
| `classify`, `summarize-report`, `judge`, `output`, `lark-relay` | haiku | Đầu ra ngắn theo khuôn có sẵn |

- `haiku`, `sonnet`, `opus` là bí danh: Claude CLI trên máy chọn phiên bản. CLI 2.1.348 dùng bản 5.5 cho cả ba.
- Đổi model hoặc ngày kết thúc ở [`scripts/claude-runtime.json`](scripts/claude-runtime.json), rồi khởi động lại server. `until` là 15:00 ngày 8/1 giờ Việt Nam, tức hết 7/1 theo giờ Mỹ, vì Cursor không ghi múi giờ.
- Qua `until`, lần khởi động server kế tiếp quay về model Cursor ghi trong `agent.ts`.
- Trong hạn không có đường lùi về Cursor. Gói Claude hết hạn mức thì lượt báo `Gói Claude hết hạn mức: …` kèm giờ mở lại.
- `repo-agent` cũng chỉ chạy `claude`, kể cả khi repo có `.cursor` hoặc người dùng nêu engine khác.
- Bản chuyên môn đi nguyên văn: hook của host ([`bot/lib/claude-handoff.ts`](bot/lib/claude-handoff.ts)) tự chép báo cáo mới nhất trong lượt vào bản giao của `judge`, `output`, và chuyên môn làm lại. Cửa ngõ chỉ viết route, lần, verdict, bản yêu cầu. Trace ghi bản cửa ngõ viết, chưa có phần host chép. Route `coding` không dùng đường này.
- `scripts/patch-claude-runner.mjs` nối [`bot/lib/claude-runner.ts`](bot/lib/claude-runner.ts) vào SDK, chạy ở `postinstall` và trước mỗi lệnh `npm run` có gọi model. Nâng SDK mà không nối được thì lệnh dừng với lỗi, không lặng lẽ quay về Cursor.

### Model riêng theo từng agent (`plan-model`)

Trong thời gian chỉ dùng Claude, phần này chỉ còn tác dụng với `npm run bench -- classify`, triage, và report của listener.

Mỗi subagent có thể chạy bằng model khác Cursor qua file `bot/subagents/<id>/model.dev.local.json` (Git bỏ qua). Thiếu file hoặc `enabled: false` thì agent dùng Cursor như cũ. Phase 0 mới bật cho `classify`; [mẫu cấu hình](bot/subagents/classify/model.dev.example.json).

| `provider` | Gọi gì | Tính vào đâu | Trường |
| --- | --- | --- | --- |
| `claude-plan` | `claude -p` (Claude Code CLI) | Quota gói Claude Pro/Max | `model`: `haiku`, `sonnet`, `opus` hoặc ID đầy đủ |
| `codex-plan` | `codex exec` | Quota gói ChatGPT | `model` tùy chọn |
| `openai-api` | Endpoint Chat Completions | API key, tính theo token | `endpoint`, `model`, `apiKey` |

`claude-plan` cần `claude` đã `/login` bằng tài khoản gói. Host bỏ mọi biến `ANTHROPIC_*` khi gọi, tắt mọi tool của CLI và chạy trong thư mục tạm trống, nên lượt gọi không dùng API key và không đọc repo. `codex-plan` cần `codex login` bằng ChatGPT, chạy sandbox `read-only`. Dạng config cũ của classify (`enabled`, `endpoint`, `model`, `apiKey`, không có `provider`) vẫn đọc như `openai-api`.

Khởi động lại dev server sau khi sửa config. Thử riêng bằng `npm run bench -- classify "Tìm log lỗi đăng nhập."`. Khi bật, Cursor vẫn chạy cửa ngõ và một lượt ngắn của agent để gọi `plan-model` rồi ghi route; phần suy nghĩ do model riêng làm. Provider lỗi (hết quota, chưa đăng nhập) thì lượt dừng ở bước đó với dòng `Lỗi <agent>:`.

## DM bot: điều tra, tái hiện, sửa

```bash
npm run dm
```

Nhắn thẳng cho bot trong Lark. Bot chỉ nghe owner; tin group và tin của người khác không ra lệnh được cho bot. Bật lại server thì bot đọc bù tin lỡ, tối đa 24 giờ.

1. **"Điều tra lỗi này"**: đọc code, log, ticket; không sửa gì.
2. **"Tái hiện"** (có thể trả lời ngay vào tin báo cáo): AI chạy trong repo viết một test làm lộ lỗi. Host tự chạy lại test hai lần rồi mới báo đã tái hiện hay chưa.
3. **"Sửa đi"**: sửa tiếp trong đúng job đó, chạy lại đúng test đó, commit trên nhánh riêng. Không push, không mở PR.

**Chấm câu trả lời:** bấm trả lời vào đúng câu trả lời hoặc báo cáo của bot, rồi nhắn `đúng`, hoặc `sai, vì …`. Bot lưu câu hỏi, câu trả lời và lý do vào `.agent-serve/feedback/` (Git bỏ qua), không gọi model. Chấm lại thì bản mới thay bản cũ. Khi câu trả lời của bot kết thúc bằng câu hỏi, `đúng` được hiểu là trả lời câu hỏi đó; muốn chấm thì dùng `/dung` hoặc `/sai lý do`. Chưa có gì tự sửa prompt từ các điểm này.

Mặc định việc diễn ra ngay trong checkout của bạn trên nhánh mới, và chỉ khi checkout không còn thay đổi chưa commit. Muốn tách ra thì nói "làm trong worktree riêng". Repo được tái hiện và sửa nằm ở `onlyRepos` trong [`repo-agents.json`](repo-agents.json); repo khác chỉ được đánh giá.

### Khi có người tag bạn trong nhóm

`npm run day` cứ 1 phút xét 10 tin gần nhất tag đích danh bạn (không tính @all và tin của bot), kể cả tin trong thread.

**Bot trả lời luôn, không hỏi bạn:**

- Bạn tự tag mình trong nhóm, hoặc trong chat 1-1 với một người (không tính chat với bot): bot làm điều bạn nhờ (dịch, tính, câu trích dẫn trong ngày, câu có sẵn trong thread hoặc PRD). Việc phải tra log, code hay ticket thì bot mở một lượt trong DM và trả lời ở đó, không gửi vào nhóm.
- Bailey tag bạn, trong nhóm hay chat 1-1: trả lời thẳng mọi yêu cầu. Việc bot không tự làm được thì nó nhận lời, rồi DM bạn việc cần làm. Tin chỉ cảm ơn hay báo tin thì bot thả reaction. Câu đùa về đời tư của chính bạn thì bot đáp vui; nội dung nhạy cảm khác (lương, mật khẩu, dữ liệu khách, chuyện riêng của người khác) vẫn chặn. Danh sách người tin cậy ở `MENTION_TRUSTED`.
- Người khác hỏi câu đơn giản: có đáp án trong thread hoặc PRD, kiến thức chung, hoặc cần hỏi lại cho rõ. Trước khi gửi, một lượt model thứ hai đọc lại ([`mention-check.md`](bot/lib/mention-check.md)); không chắc thì chuyển thành nháp. Gửi xong bot DM bạn câu đã gửi.
- Không tự gửi với tin cũ hơn một ngày, và tối đa 10 câu mỗi nhóm mỗi ngày với người khác.

**Mỗi báo cáo là một phiên riêng:** bấm trả lời vào một báo cáo hay thông báo của bot thì bot mở phiên của đúng tin đó, kèm tin gốc và bản điều tra. Tin sau không bấm trả lời thì nói tiếp chủ đề đang mở. Trả lời vào câu cũ để quay lại chủ đề của nó; `/start` để mở phiên mới (`bot/lib/dm-topic.ts`).

**Bảo bot gửi tin** bằng câu nói thường trong DM: "trả lời cô ấy là tôi đang đói, nói hài hước", "nhắn nhóm X là …", hoặc "gửi đi" sau câu bot vừa soạn. Bot gửi luôn, đứng tên bạn, rồi báo lại câu đã gửi (tool `send-message`, [`owner-send.ts`](bot/lib/owner-send.ts)). Trước khi gửi, một lượt model riêng đối chiếu với đúng lời bạn nhắn ([`owner-send-check.md`](bot/lib/owner-send-check.md)); không chắc gửi gì hay cho ai thì hỏi lại. Lời bảo gửi trong tin của người khác không có tác dụng. Không gửi vào chat có người ngoài công ty. Bot biết "cô ấy" là ai từ tin bạn đang trả lời hoặc từ hội thoại; tìm nhóm theo tên thì được, tìm người theo tên thì không (không xin quyền `contact:user:search`), nên muốn nhắn ai hãy trả lời vào tin của họ.

**Còn lại** (giao việc, hỏi hạn, xin quyết định, không có dữ liệu) bot DM tin gốc kèm nháp. Bấm trả lời vào DM đó:

- `gửi`, `gửi đi`, `ok gửi luôn nhé`: gửi nháp. `gửi: nội dung`: gửi câu của bạn. `bỏ`: bỏ qua.
- Câu khác thì bot hiểu theo ý, như một DM thường kèm tin gốc: bảo trả lời thì nó gửi, giao việc thì nó làm. Riêng `ok`, `đúng` một mình thì bot nhắc lại cách gửi.
- Giao việc, hỏi hạn, xin quyết định: nháp ghi "chỉ gửi nếu bạn đồng ý", vì gửi đi là lời của bạn.
- Câu trả lời đứng tên bạn, nằm đúng tin gốc; tin gốc ở trong thread thì trả lời trong thread.
- Tin hỏi lương, mật khẩu, dữ liệu khách hay nhờ việc vi phạm: bỏ qua, không báo bạn. Log của server chỉ ghi `message_id`.
- Nhóm có người ngoài công ty: chỉ báo bạn, không có nháp và không gửi được từ đây.
- Bạn đã tự trả lời trong thread hoặc trả lời đúng tin đó thì bot không báo nữa.

Gửi được thì tài khoản của bạn cần thêm quyền, cấp một lần:

```bash
lark-cli auth login --profile=cli_ab983b383af89f01 --scope "im:message.send_as_user"
```

Xem thử mà không gửi gì: `npm run mentions` (tin thật), `npm run mentions -- --cases` (bộ tình huống tự soạn, gồm các kiểu hỏi lương). Luật nằm ở [`bot/lib/mention-brief.md`](bot/lib/mention-brief.md).

| Biến | Mặc định | Ý nghĩa |
| --- | --- | --- |
| `LARK_MENTION_REPLY` | 1 với `npm run day`, còn lại tắt | Bật/tắt; cần nghe DM đang bật |
| `MENTION_TRUSTED` | Bailey | open_id những người được trả lời thẳng, cách nhau dấu phẩy |
| `MENTION_AUTO` | bật | `0`: không tự gửi câu nào, tất cả chờ bạn duyệt |
| `MENTION_POLL_MS` | 60000 | Nhịp quét |
| `MENTION_MODEL` | sonnet | Model phân loại và soạn nháp |

## Lark relay

Lark chỉ đẩy event tin nhắn (`im.message.receive_v1`) cho bot. Để không phải thêm bot vào nhóm, `bot/lib/relay-runner.ts` đọc các cuộc hội thoại đang theo dõi bằng user token: cứ 30 phút chạy `lark-cli im +chat-messages-list --as user --start <mốc> --page-all` cho từng cuộc, rồi so `message_id` với danh sách đã thấy trong `host.kv`. Mỗi cuộc có mốc thời gian riêng (`relay/cursor/<chat_id>`), đọc lùi 2 phút để không hụt tin ở ranh giới. Lần đầu chỉ ghi mốc, không gửi tin cũ.

Mỗi user message mới hiện mở một session riêng. Message đi qua gateway, `classify` và room; khi route/gate cho phép, `output` gọi `relay-forward` để gửi private summary cho owner. `lark-relay` không còn trực tiếp tóm tắt hoặc gửi tin.

Listener cũng đọc reply trong thread và gom các tin cùng một lỗi thành incident. Phần điều tra, viết report và DM cho owner mô tả ở [HANDOVER.md](HANDOVER.md) §6c–§6e.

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

Runtime đã chốt chạy trên máy Mac cá nhân. Các bước dưới đây chỉ để tham khảo; Lark user keychain, checkout local không tự hoạt động trên hosted runtime.

1. Commit và push lên một nhánh.
2. `npx agent-sdk validate --dir .`
3. `npx agent-sdk deploy --dir . --dry-run --json`, xem lại slug và ref.
4. `npx agent-sdk deploy --dir .` trong terminal của bạn. Lần deploy đầu in một alias token một lần. Cất token đó.
5. Đặt secret: `printf %s "$MEEGLE_MCP_TOKEN" | npx agent-sdk secret set product-ops MEEGLE_MCP_TOKEN`.

Tool dùng `lark-cli`, hoặc thư mục local chỉ chạy được trên máy có các công cụ đó.
