# Bật nhận event Meegle cho product-ops

Ngày đối chiếu: **28/12/2026**. Tài liệu dành cho cấu hình trên Mac và mã hiện tại trong repository `product-ops`.

> **Đường này đang tắt.** Từ 28/12/2026 product-ops đọc thông báo Meegle bot gửi bạn trong Lark (`bot/lib/meegle-chat.ts`, xem README, mục Chạy), không cần URL công khai hay plugin. Chỉ làm theo tài liệu này nếu cần nhận event gần như tức thì. Khi đó đặt lại `MEEGLE_CALLBACK_TOKEN`, và tắt đường đọc chat bằng `MEEGLE_CHAT_LISTEN=0` để một thay đổi không mở hai lượt.

Mục tiêu: khi bạn được nhắc tới trong ticket/comment, nhận comment bổ sung của ticket đang xử lý, hoặc một bug liên quan bị mở lại, product-ops đọc thay đổi và tiếp tục phân tích trong phiên của ticket đó.

**Trạng thái:** mã nhận webhook và unit test đã có; chưa xác nhận toàn luồng trên plugin Meegle thật. Ngày 28/12/2026 đã thử trên server local với ticket thật và comment giả lập dạng Automation: ca A (nhắc đúng owner), E (nhắc người khác) và F (gửi trùng) đạt; mỗi lượt dùng khoảng 46.000–49.000 token đầu vào. Ca B, C, D, G và chữ ký Event Listener thật chưa thử. Tài liệu này phân biệt rõ cấu hình theo tài liệu nền tảng, hành vi đã có trong mã và phần cần nghiệm thu thực tế.

## 1. Luồng nhận event

```mermaid
flowchart TD
  A[Ticket: tạo mới, đổi trường, đổi trạng thái] --> B[Event Listener của plugin]
  C[Comment mới] --> D[Rule Automation: Webhook]
  B --> E[URL HTTPS công khai]
  D --> E
  E --> F[product-ops: xác thực và lưu hàng đợi]
  F --> G[Trả HTTP 200 cho Meegle]
  F --> H[Đọc ticket qua Meegle MCP]
  H --> I[Tiếp tục phiên riêng của ticket]
  I --> J[Agent đọc thay đổi, chọn việc cần tiếp tục]
```

Bản hiện tại có một endpoint nhận cả hai định dạng:

```text
POST /product-ops/v1/channels/meegle-events/events
```

Hai nguồn cần cấu hình:

| Nguồn | Dữ liệu mã hiện tại nhận | Cách xác thực |
| --- | --- | --- |
| Event Listener của plugin | Event có mã số, nằm trong `data` | Chữ ký callback và thời gian gửi |
| Webhook trong Automation | Event có tên, gồm `header` và `payload` | `header.token` |

Đây là hai hợp đồng riêng trong [parser và hàng đợi](../bot/lib/meegle-events.ts). Theo tài liệu webhook của Feishu Project, thao tác comment có event `WorkitemCommentEvent` và được gửi bằng POST. Tích hợp này dùng định dạng đó cho comment; cần đối chiếu một payload thật của tenant Meegle khi bật lần đầu. [Đặc tả webhook](https://www.feishu.cn/content/49fq0rvm)

## 2. Những gì cần chuẩn bị

| Cần có | Dùng để làm gì |
| --- | --- |
| Quyền quản lý hoặc cộng tác trên plugin | Thêm cấu hình Event Listener và phát hành phiên bản |
| Người có quyền cấu hình không gian | Cài/cập nhật plugin và thiết lập Automation |
| `MEEGLE_PLUGIN_ID` | Xác định plugin nhận callback khi kiểm tra chữ ký |
| `MEEGLE_CALLBACK_TOKEN` | Xác thực event tới server |
| `MEEGLE_OWNER_USER_KEY` | Đối chiếu mention và người phụ trách với tài khoản của bạn |
| `MEEGLE_MCP_TOKEN` đọc được ticket thử | Lấy nội dung ticket sau khi nhận event |
| Server Node và URL HTTPS công khai | Để Meegle gọi được callback |
| Claude CLI sử dụng được | Để agent xử lý nội dung đã nhận |

`MEEGLE_CALLBACK_TOKEN` xác thực chiều **Meegle → server**. `MEEGLE_MCP_TOKEN` xác thực chiều **server → Meegle MCP**. Mã hiện tại dùng hai biến này độc lập; Plugin Secret không nằm trong cấu hình receiver này.

Không đưa token thật vào file Markdown, ảnh chụp công khai hoặc commit Git. Các mẫu bên dưới đều là placeholder. `.env.local` đã được repository loại khỏi Git bằng `.gitignore`.

## 3. Lấy ba giá trị cấu hình

### 3.1. Mở hoặc tạo plugin

Trong workspace Meegle, mở menu avatar ở góc trái dưới → **Developer Platform**. Chọn plugin dành cho tích hợp này; nếu chưa có, tạo plugin mới, ví dụ `Product Ops Listener`. [Hướng dẫn tạo plugin](https://meegle.com/b/helpcenter/developer/plugin-handbook-create-a-plugin)

Tên menu có thể khác theo ngôn ngữ/giao diện. Các đường dẫn bên dưới mô tả chức năng cần tìm; chưa được đối chiếu trực tiếp trong tenant của bạn.

### 3.2. Plugin ID

Mở plugin → **Basic Information** → copy **Plugin ID**. Lưu vào `MEEGLE_PLUGIN_ID`. Tài liệu credentials của Meegle xác nhận vị trí này cũng chứa Plugin Secret, nhưng receiver hiện tại chỉ cần ID. [Vị trí credentials](https://meegle.com/b/helpcenter/developer/plugin-access-token-obtain-a-plugin-access-token)

Lấy ID của plugin đang đăng ký nhận Event Listener. Không suy ra ID này từ tên không gian, mã ticket hoặc app Lark đang dùng cho DM.

### 3.3. Callback token

Trong phần chức năng plugin → **Event Listener**, đặt token callback rồi lưu cùng giá trị vào `MEEGLE_CALLBACK_TOKEN`. Receiver hiện tại yêu cầu token có giá trị. [Cấu hình Event Listener](https://meegle.com/b/helpcenter/developer/event-listener)

Trên Mac, có thể tạo chuỗi ngẫu nhiên và đưa thẳng vào clipboard:

```bash
openssl rand -hex 32 | pbcopy
```

Dán cùng chuỗi đó vào cấu hình callback của Meegle và `.env.local`. Khi thêm rule Automation ở bước 7, dùng cùng token vì receiver hiện tại chỉ đọc một biến callback token cho cả hai nguồn.

Nếu màn hình hiển thị token đã sinh sẵn, dùng đúng giá trị của cấu hình đang có. Đọc nhãn và phạm vi của trường: token cho **cài/gỡ plugin** là một loại callback khác, không phải token Event Listener của ticket. Meegle có mục riêng cho callback cài/gỡ plugin trong trang phát hành. [Cấu hình phát hành plugin](https://meegle.com/b/helpcenter/developer/plugin-handbook-publish-a-plugin)

### 3.4. User key của bạn

Trong Meegle, bấm avatar bên trái để mở hồ sơ cá nhân. **Nhấp đúp avatar trong trang hồ sơ** để copy Userkey, rồi lưu vào `MEEGLE_OWNER_USER_KEY`. Đây là cách lấy Userkey được tài liệu Meegle mô tả. [Cách lấy Userkey](https://meegle.com/b/helpcenter/product/integration-with-zapier)

Đặt user key trong dấu nháy khi lưu cấu hình để giữ dạng chuỗi. Điền danh tính của **người cần được theo dõi**, không lấy người thao tác gần nhất trên ticket làm mặc định. Mã hiện tại không tự chuyển đổi `open_id` của Lark sang Meegle user key.

## 4. Cấu hình server local

Mở file `.env.local` tại gốc `/Users/hango/Projects/product-ops`. Thêm hoặc sửa từng biến, giữ các cấu hình khác đang có:

```dotenv
MEEGLE_PLUGIN_ID="MII_THAY_BANG_PLUGIN_ID"
MEEGLE_CALLBACK_TOKEN="THAY_BANG_CALLBACK_TOKEN"
MEEGLE_OWNER_USER_KEY="THAY_BANG_USER_KEY_CUA_BAN"

# Giữ token đọc Meegle đang dùng; không thay bằng callback token.
MEEGLE_MCP_TOKEN="TOKEN_MCP_DOC_TICKET_DANG_DUNG"
```

Không tạo thêm một dòng trùng tên biến ở cuối file. Nếu shell đã `export` một giá trị cũ, giá trị đó có thể thắng cấu hình trong file; cần kiểm tra môi trường khởi động khi debug.

Ban đầu có thể chưa đặt bộ lọc không gian. Sau khi đã xác minh `data.project_key` hoặc `payload.project_key` thật, giới hạn phạm vi bằng:

```dotenv
MEEGLE_EVENT_PROJECT_KEYS="PROJECT_KEY_THAT"
```

Nhiều không gian phân cách bằng dấu phẩy. Bộ lọc hiện tại so khớp nguyên chuỗi với project key trong event; không tự đổi tên miền ngắn của không gian sang project key. Không mặc nhiên dùng `onjs37` chỉ vì đó là không gian mặc định của các thao tác đọc ticket khác.

### 4.1. Khởi động

Nếu một server product-ops đang chạy, dừng đúng tiến trình đó và bật lại sau khi lưu cấu hình. Với giao diện hiện tại:

```bash
cd /Users/hango/Projects/product-ops
npm run dev:quiet
```

Backend dùng cổng **3000**; giao diện ở [http://127.0.0.1:5173/](http://127.0.0.1:5173/). `dev:quiet` là script có sẵn và không chủ động bật relay nhóm trong `dev-web.mjs`; các listener Lark vẫn có thể được bật qua biến môi trường riêng của chúng.

Nếu đã dùng `npm run dev` hoặc `npm run day`, channel Meegle cũng được nạp trong server đó. Không cần mở thêm server thứ hai để nghe Meegle. `npm run day` còn bật các luồng DM/nhóm và điều tra/báo cáo theo cấu hình của script, nên không cần dùng riêng lệnh này chỉ để thử webhook.

`npm run dm` dùng cổng mặc định **4310**. Nếu chọn server đó, mọi lệnh tunnel và URL local bên dưới phải dùng 4310 thay cho 3000. Không trộn cổng của hai server.

Listener Meegle được nạp từ [channel](../bot/channels/meegle-events.ts). Không có biến `MEEGLE_LISTEN`, nút Start riêng hay endpoint `/status` của Meegle trong bản hiện tại. Worker đọc hàng đợi lúc khởi động, khi có webhook và mỗi 30 giây.

### 4.2. Kiểm tra endpoint đã được nạp

Lệnh sau chỉ gửi JSON rỗng, không tạo công việc cho model:

```bash
curl -i \
  -X POST 'http://127.0.0.1:3000/product-ops/v1/channels/meegle-events/events' \
  -H 'Content-Type: application/json' \
  --data '{}'
```

Khi token và owner user key đã có, kết quả dự kiến là **HTTP 400**: đã vào đúng receiver nhưng payload rỗng không hợp lệ. Đây là phép thử đường dẫn, chưa xác minh Plugin ID, chữ ký hay khả năng đọc ticket. Nếu thiếu token hoặc owner user key thì receiver trả **503** ngay từ bước cấu hình.

Nếu trả 404, kiểm tra đúng server và cách mount. Scripts hiện tại dùng đường dẫn có `/product-ops`; SDK chạy với chế độ `single` sẽ dùng `/v1/channels/meegle-events/events` không có tiền tố đó. Truy cập bằng trình duyệt là GET, trong khi endpoint chỉ khai báo POST.

## 5. Tạo URL HTTPS để Meegle gọi được

URL `127.0.0.1` chỉ trỏ về máy đang mở nó. Callback cần URL công khai; hướng dẫn này dùng tunnel vào backend local.

Trên Mac, nếu chưa có `cloudflared`, cài theo hướng dẫn Cloudflare:

```bash
brew install cloudflared
```

Lệnh Homebrew này được Cloudflare công bố cho macOS. [Cài cloudflared](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/)

Ở terminal thứ hai:

```bash
cloudflared tunnel --url http://127.0.0.1:3000
```

Cloudflare sẽ in URL HTTPS tạm. Ghép URL đó với đường dẫn receiver:

```text
https://TEN-TUNNEL.trycloudflare.com/product-ops/v1/channels/meegle-events/events
```

Quick Tunnel không cần tài khoản/domain Cloudflare, phù hợp thử nghiệm. URL đổi khi tạo tunnel mới và dừng hoạt động khi tiến trình tunnel tắt. Dùng thường xuyên nên chuyển sang tunnel có hostname cố định. [Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)

Giữ terminal server và tunnel chạy trong lúc thử. Không dùng cơ chế đăng nhập email tương tác trước callback: Meegle là HTTP client gửi event. Nếu cần giới hạn bề mặt công khai khi triển khai lâu dài, cấu hình proxy/tunnel chỉ chuyển tiếp đúng đường dẫn webhook này; đó là cấu hình triển khai bổ sung, chưa được thực hiện trong repository.

## 6. Đăng ký Event Listener trong plugin

Trong **Event Listener**, điền URL/token ở trên và chọn loại ticket cần theo dõi. Đăng ký event phải nằm trong phiên bản plugin đã phát hành và được cài vào không gian. [Quy trình Event Listener](https://meegle.com/b/helpcenter/developer/event-listener)

### 6.1. Event cần bật cho bản receiver hiện tại

Bảng này lấy từ tập mã được parser chấp nhận trong repository:

| Mã | Ý nghĩa | Khi nào cần |
| --- | --- | --- |
| `1001` | Tạo work item | Ticket mới có nội dung/mention cần đọc |
| `1009` | Sửa trường | Đổi mô tả hoặc trường có liên quan tới bạn |
| `3001` | Đổi trạng thái | Theo dõi bug mở lại trong workflow dạng trạng thái |
| `2004` | Rollback node | Theo dõi quay lại bước trước trong workflow dạng node |
| `2003` | Khôi phục node | Chỉ bật khi quy trình thực tế cần theo dõi thao tác này |
| `1004` | Khôi phục work item sau hủy/dừng | Tùy nhu cầu; thao tác này chưa tự chứng minh bug re-open |

Không có một event tên `reopen` được hard-code trong parser. Agent cần đối chiếu thay đổi trước/sau, loại bug, người phụ trách và lịch sử trong phiên. Chọn tất cả event trên Meegle không làm receiver xử lý thêm các mã nằm ngoài bảng.

### 6.2. Phát hành và cài trong không gian

Trong plugin, vào mục quản lý phát hành → tạo phiên bản, ghi mô tả, chọn phạm vi sử dụng nội bộ phù hợp và phát hành theo quy trình tenant. Với plugin đã phát hành, kiểm tra phiên bản mới có tự cập nhật hay cần quản trị viên nâng cấp thủ công. [Phát hành plugin](https://meegle.com/b/helpcenter/developer/plugin-handbook-publish-a-plugin)

Quản trị viên vào **Space Configuration → Plug-in Management** của không gian đích để thêm plugin hoặc cập nhật bản đang cài. Không gian cần xuất hiện trong phạm vi phân phối của plugin. [Cài plugin trong không gian](https://meegle.com/b/helpcenter/developer/plugin-handbook-create-a-plugin)

Chỉ đổi callback URL thì có thể lưu để cập nhật ngay; đổi đăng ký event cần kiểm tra phiên bản đã cài. [Cập nhật callback](https://meegle.com/b/helpcenter/developer/event-listener)

## 7. Cấu hình nhận comment bằng Automation

Tạo một rule trong phần Automation của không gian, với ý định **khi có comment mới trên loại ticket cần theo dõi thì gửi Webhook**. Meegle có thao tác Webhook trong Automation; cách bố trí menu cần xem trên tenant thực tế. [Thao tác Automation](https://meegle.com/b/helpcenter/product/automation-operations)

Điền rule theo bảng:

| Thành phần | Giá trị cần cấu hình |
| --- | --- |
| Trigger | Thao tác comment/comment mới |
| Phạm vi | Loại ticket cần theo dõi trong không gian đang thử |
| Action | Webhook chuẩn của nền tảng |
| URL | Cùng callback URL đã dùng cho Event Listener |
| Token | Cùng giá trị `MEEGLE_CALLBACK_TOKEN` |
| Trạng thái rule | Đã lưu và được bật |

Receiver mong đợi `header.event_type` bằng `WorkitemCommentEvent`, `header.uuid`, `header.token`, cùng `payload.id`, `payload.project_key`, `payload.work_item_type_key` và nội dung comment. Đây là các trường receiver kiểm tra; cần giữ định dạng chuẩn khi cấu hình rule. Đặc tả nền tảng dùng cấu trúc `header`/`payload` cho comment. [Định dạng comment webhook](https://www.feishu.cn/content/49fq0rvm)

Không cần tự tạo một event có tên “được mention”. Receiver đưa comment vào agent để đối chiếu người được nhắc tới. Với đề xuất triển khai này, dùng Event Listener cho thay đổi trường/trạng thái và Automation cho comment, tránh đăng ký cùng một thay đổi ở cả hai nơi khi chưa cần.

Nếu UI chỉ có thao tác HTTP tùy chỉnh với body do người dùng tự dựng, hoặc callback thật có định dạng khác, dừng ở bước đối chiếu payload. Không xác nhận cấu hình hoàn tất chỉ vì đã điền URL.

### 7.1. Kiểm tra mention có đủ danh tính

Tài liệu rich text Meegle mô tả mention dạng Markdown có metadata danh tính đi kèm; `id` có thể là `lark_user_id` hoặc Meegle `user_key`. Tài liệu còn mô tả `mention_user_keys` để ánh xạ về user key. Vì vậy, giữ nguyên nội dung rich text và metadata khi kiểm tra, không chỉ nhìn chữ `@Tên`. [Định dạng Markdown của Meegle](https://meegle.com/b/helpcenter/developer/8l9cewua)

Mã hiện tại giữ nội dung trong `data`/`payload` cho agent và chưa có bộ chuyển đổi danh tính mention riêng. Chưa xác minh mapping này trên payload thật của bạn; đây là một tiêu chí bắt buộc trong bước nghiệm thu. Nếu nguồn chỉ có tên hiển thị mà thiếu bằng chứng về user key, skill yêu cầu agent nói chưa đối chiếu được.

Parser hiện chỉ chuyển `data` của native hoặc nội dung `payload` kèm operator của automation vào bản giao. Metadata ở cấp ngoài các khối đó không tự được mang theo. Nếu callback thật đặt ánh xạ mention ở cấp ngoài, cần bổ sung adapter sau khi đối chiếu payload; không thể chỉ cấu hình token để giải quyết trường hợp này.

## 8. Nhận event và làm việc tiếp khác nhau thế nào?

Theo mã hiện tại, thứ tự xử lý là:

1. Kiểm tra cấu hình, định dạng và xác thực callback.
2. Lọc mã event/không gian, chống trùng theo định danh event và ticket.
3. Ghi event vào `host.kv`, rồi trả HTTP 200.
4. Worker gọi `get_workitem_brief` với `fields: ["_all"]` để đọc ticket.
5. Gửi event cùng ticket vừa đọc vào phiên trên channel `meegle-events`.
6. Agent dùng [skill Meegle](../bot/skills/meegle-events.md) để xác định phần liên quan và gọi phòng tiếp nhận khi cần.

Event Listener yêu cầu phản hồi trong 1 giây. Receiver lưu trước, chạy model nền sau. [Yêu cầu callback](https://meegle.com/b/helpcenter/developer/event-listener)

Phiên được khóa theo bộ **project key + loại work item + work item ID**. Các event sau của cùng bộ tiếp tục cùng phiên. Lịch sử từng nằm trong DM hoặc một phiên web khác không tự được nhập vào phiên ticket mới. Muốn đối chiếu việc cũ ở ngoài phiên, cần đưa đúng báo cáo/bằng chứng đó vào yêu cầu.

Tất cả event hợp lệ thuộc loại/phạm vi được hỗ trợ đều có thể đi tới bước đọc ticket và model trước khi model quyết định “không liên quan”. Bản hiện tại chưa có bộ lọc mention ở host để loại chúng trước khi dùng model.

Agent có thể tiếp tục đọc, phân tích, đối chiếu và đề xuất bước tiếp. Theo skill, mention/comment/re-open không tự trở thành lệnh cho phép sửa code, chạy lại job sửa hoặc gửi tin ra ngoài. Kết nối Meegle hiện tại chỉ mở tool đọc. Kết quả được giữ trong phiên app; chưa có cơ chế tự ghi comment vào ticket hoặc DM kết quả của channel này.

## 9. Nghiệm thu trên event thật

Chọn một ticket thử trong không gian đã cài đúng phiên bản plugin. Ghi lại ID ticket, thời gian thao tác và tài khoản đang thử. Khi thử mention, chọn người dùng từ danh sách gợi ý của Meegle để tạo mention có danh tính.

| Ca | Thao tác | Bằng chứng cần thấy |
| --- | --- | --- |
| A. Mention trong comment | Người khác nhắc đúng bạn và thêm một yêu cầu rõ | Automation gửi event; agent đối chiếu đúng owner và đọc yêu cầu |
| B. Mention trong mô tả | Thêm mention mới vào mô tả | Event `1009`; phần thay đổi có metadata nhận diện được bạn |
| C. Comment tiếp theo | Bổ sung dữ kiện trên ticket đã có phiên liên quan bạn | Giữ cùng session, dùng được kết quả trước |
| D. Bug mở lại | Đóng rồi mở lại bug đang giao bạn hoặc đã xử lý trong phiên | Đọc được chuyển trạng thái/rollback; tiếp tục điều tra dựa trên dữ kiện mới |
| E. Không liên quan | Comment nhắc người khác trên ticket chưa liên quan bạn | Agent không tự nhận việc cho bạn |
| F. Gửi trùng | Nền tảng gửi lại cùng event ID | Không mở thêm lượt xử lý cho cùng event/ticket đã được nhận |
| G. Khác ticket | Thử trên ticket thứ hai | Không trộn lịch sử vào phiên ticket thứ nhất |

Không tạo mới rule/event ID để kiểm tra ca trùng: định danh mới được coi là event mới.

### 9.1. Xem kết quả ở đâu?

Mở [giao diện local](http://127.0.0.1:5173/) → **Hội thoại**. Bản UI hiện tại chỉ liệt kê 12 phiên gần nhất; phần preview chưa có định dạng đẹp riêng cho JSON event Meegle. Nếu khó tìm, lấy `session=ses_...` trong log để mở:

```text
http://127.0.0.1:5173/hoi-thoai?session=ses_THAY_BANG_SESSION_ID
```

Không phải event nào cũng đã có session: worker chỉ mở phiên sau khi đọc ticket thành công. Nếu đang `pending` vì MCP không đọc được ticket, chưa có phiên mới là hành vi có thể xảy ra.

### 9.2. Các mức xác nhận

| Mức | Đã xác nhận | Chưa tự chứng minh |
| --- | --- | --- |
| Endpoint trả 400 cho JSON rỗng | Route có hoạt động và đã qua kiểm tra cấu hình tối thiểu | Meegle gửi được event thật |
| Callback trả `200`, `accepted > 0` | Event đã được lưu | Đã đọc ticket hay chạy model xong |
| Log có `finished session=...` | Lượt model kết thúc với trạng thái finished | Kết luận nghiệp vụ chính xác |
| Mở phiên, đối chiếu ca A–G | Hành vi có đúng kỳ vọng hay không | Độ ổn định lâu dài nếu chưa chạy theo dõi |

Nếu có lịch sử gửi/thực thi trên Meegle, giữ mã phản hồi và thời gian để đối chiếu. Khi chia sẻ payload debug, che token, email và nội dung nhạy cảm; giữ tên trường, loại event và cấu trúc để kiểm tra tương thích.

## 10. Đọc phản hồi và xử lý lỗi

### 10.1. Phản hồi HTTP của receiver

| Kết quả | Nghĩa trong mã hiện tại | Việc kiểm tra |
| --- | --- | --- |
| Không kết nối được/timeout | Request chưa hoàn tất tới receiver | Server, cổng, mạng, tunnel và URL đang lưu trên Meegle |
| `404` hoặc lỗi method | Sai đường dẫn/cách mount hoặc dùng GET | Tiền tố `/product-ops`, hậu tố `/events`, phương thức POST |
| `400` | Payload không khớp schema | Phân biệt native `data` và automation `header`/`payload`; kiểm tra các trường bắt buộc |
| `401` | Không qua xác thực | Token, Plugin ID với native, thời gian máy và đúng loại callback |
| `503` | Thiếu callback token/owner key, inbox chưa bind, đầy hàng đợi hoặc lỗi lưu | Biến môi trường thực tế của server và khả năng ghi KV |
| `200`, `accepted: 0` | Không thêm delivery mới | Event trùng, ngoài bộ lọc project hoặc mã event chưa hỗ trợ |
| `200`, `accepted: 1` | Đã thêm một delivery | Tiếp tục xem worker và phiên agent |
| `200`, `accepted > 1` | Có nhiều delivery mới trong callback | Có thể là native payload chứa nhiều work item |

Receiver hiện tại trả body lỗi ngắn `{"ok": false}`. Không có thông báo chi tiết về trường cấu hình sai trong response; cần đối chiếu bảng trên với mã và log vận hành.

### 10.2. Log worker

Các dòng minh họa dưới đây dùng placeholder, không phải bằng chứng event thật:

```text
[meegle-events] EVENT_KEY pending
[meegle-events] EVENT_KEY finished session=ses_EXAMPLE
[meegle-events] EVENT_KEY error session=ses_EXAMPLE
[meegle-events] EVENT_KEY cancelled session=ses_EXAMPLE
```

| Log | Cách hiểu |
| --- | --- |
| `pending` | Event vẫn ở hàng đợi; chưa hoàn tất bước đọc/admission/khôi phục session. Worker không in nguyên văn lỗi upstream |
| `finished` | Model kết thúc lượt; đọc kết quả trong session |
| `error` | Lượt đã được nhận nhưng kết thúc lỗi; xem lỗi trong session/trace |
| `cancelled` | Lượt bị hủy; không tự đồng nghĩa “chưa từng làm gì” |

Nếu `pending`, kiểm tra `MEEGLE_MCP_TOKEN`, quyền xem ticket của danh tính token, kết nối MCP và trạng thái session nếu đã có. Callback token đúng vẫn có thể nhận event thành công trong khi token đọc ticket thiếu quyền.

Nếu Claude hết hạn mức, event có thể đã nhận nhưng lượt model thất bại. Bản hiện tại ghi receipt `failed`; cùng event gửi lại sẽ không tự chạy lại sau khi quota hồi phục. Cần mở đúng phiên để kiểm tra và chủ động yêu cầu tiếp tục, hoặc xử lý theo quy trình vận hành. Không đổi provider chỉ để vượt cấu hình runtime của dự án.

### 10.3. Xác thực native khi cần debug

Mã hiện tại tính chữ ký bằng SHA-256 từ **Plugin ID cấu hình ở server + `request_time` + callback token**, rồi so với `signature`. Công thức này được mô tả trong tài liệu callback của Meegle. [Xác thực chữ ký](https://meegle.com/b/helpcenter/developer/compatibility-and-signiture-verification)

Receiver chấp nhận `request_time` lùi tối đa 30 phút hoặc tiến tối đa 5 phút so với đồng hồ server. Đây là cửa sổ do implementation hiện tại đặt. Dùng đúng ID của plugin nhận callback và đồng bộ thời gian máy khi kiểm tra 401.

Automation không dùng nhánh chữ ký này; parser đối chiếu `header.token` với callback token. Không tự đổi dạng payload của một nguồn sang nguồn còn lại khi debug.

## 11. Giới hạn cần biết trước khi bật lâu dài

Các điểm dưới đây được đối chiếu từ mã hiện tại, chưa phải cam kết của Meegle:

- **Một tiến trình xử lý inbox.** Khóa tuần tự nằm trong tiến trình; chưa có cơ chế phối hợp nhiều replica dùng chung KV. Không cấu hình cùng endpoint tới nhiều server chia sẻ inbox khi chưa bổ sung điều phối.
- **Worker tuần tự.** Một lượt model lâu có thể làm event khác chờ. Sau lỗi có bắt được, worker chặn ticket đó trong lượt drain và có thể xét ticket khác; không có bảo đảm xử lý song song.
- **Tối đa 1.000 delivery chờ.** Inbox đầy thì enqueue thất bại và callback trả 503. Receipt đã xử lý hiện chưa có cơ chế tự dọn trong module này.
- **Chống trùng theo ID.** Hai nguồn phát cùng thay đổi với ID khác nhau vẫn có thể mở hai lượt; không có bộ khử trùng theo nội dung.
- **Kết quả admission chưa rõ sẽ được giữ lại.** Nếu crash sau khi bắt đầu gửi vào model nhưng chưa lưu được session ID, event có thể ở trạng thái cần kiểm tra thủ công để tránh chạy tool lặp. Chưa có giao diện retry/reconcile riêng cho Meegle.
- **Chưa bù lịch sử tự động từ Meegle.** Event chưa tới máy khi server tắt không nằm trong inbox local. Không nên suy ra rằng bật server lại sẽ lấy đủ thay đổi đã bỏ lỡ. Nền tảng chỉ có số lần gửi lại hữu hạn. [Cơ chế gửi lại Event Listener](https://meegle.com/b/helpcenter/developer/event-listener)
- **Không tự nhập lịch sử từ DM.** Phiên ticket mới chỉ có dữ liệu được đưa vào phiên đó. Bằng chứng của lần sửa trước cần có trong ticket hoặc được bổ sung đúng phiên.
- **Nhận diện liên quan do model thực hiện.** Mention cùng tên, ID không ánh xạ được, hoặc status chỉ có mã chưa đủ ngữ nghĩa đều cần kiểm tra thực tế.
- **Chưa có bảng điều khiển webhook riêng.** Theo dõi bằng phản hồi gửi event, log worker và session. Chưa có endpoint trạng thái, dead-letter UI hay nút gửi lại event.
- **Chưa có gửi kết quả ra Meegle/Lark cho channel này.** Bật webhook không đồng nghĩa bật ghi comment hoặc thông báo DM.

Giữ dữ liệu trạng thái của server để bảo toàn hàng đợi/receipt/session. Không xóa `.agent-serve` để thử lại một event khi chưa xác định state root và những phiên cần giữ.

## 12. Checklist bật lần đầu

- [ ] Đã lấy Plugin ID từ đúng plugin trong Developer Platform.
- [ ] Đã đặt callback token và dùng cùng giá trị ở server, Event Listener, Automation.
- [ ] Đã lấy user key từ hồ sơ Meegle của chính người cần theo dõi.
- [ ] Đã kiểm tra token MCP đọc được ticket thử.
- [ ] Chỉ có một server product-ops được chọn để nhận webhook.
- [ ] Đã khởi động lại server sau khi sửa cấu hình.
- [ ] Phép thử JSON rỗng vào đúng URL local cho kết quả dự kiến.
- [ ] Tunnel trỏ đúng cổng backend và callback URL đầy đủ đã được lưu.
- [ ] Đã phát hành/cài phiên bản chứa cấu hình Event Listener.
- [ ] Rule Automation cho comment đã lưu và bật.
- [ ] Event thật trả `accepted > 0`; đã đối chiếu payload mention và dữ liệu trạng thái.
- [ ] Đã mở session để kiểm tra kết quả, thay vì chỉ dựa vào HTTP 200.
- [ ] Đã thử các ca mention, comment tiếp theo, re-open, không liên quan và gửi trùng.
- [ ] Đã ghi lại session/event ID cho các ca chưa đạt trước khi dùng với công việc hằng ngày.

## 13. Mã nguồn và bằng chứng đã đối chiếu

| Phần | File |
| --- | --- |
| Route callback, khởi động worker và timer | [bot/channels/meegle-events.ts](../bot/channels/meegle-events.ts) |
| Schema, xác thực, bộ lọc, hàng đợi, session và receipt | [bot/lib/meegle-events.ts](../bot/lib/meegle-events.ts) |
| Unit test receiver/inbox | [bot/lib/meegle-events.test.ts](../bot/lib/meegle-events.test.ts) |
| Chính sách xử lý mention, comment và re-open | [bot/skills/meegle-events.md](../bot/skills/meegle-events.md) |
| Tool Meegle được mở và bị chặn | [bot/mcp-connections/meegle.ts](../bot/mcp-connections/meegle.ts) |
| Model và skill của runtime Claude | [scripts/claude-runtime.json](../scripts/claude-runtime.json) |
| Lệnh khởi động app | [package.json](../package.json), [scripts/dev-web.mjs](../scripts/dev-web.mjs) |
| Danh sách phiên trên UI | [bot/lib/bot-roster.ts](../bot/lib/bot-roster.ts) |

Ở lượt triển khai receiver trước đó, `validate`, TypeScript và bộ unit test **343/343** đã qua. Đó là kết quả tại thời điểm chạy, không khẳng định mọi thay đổi sau đó trong repository đã được kiểm thử lại. Chưa có trace nghiệm thu một event thật của plugin Meegle; bước 9 là phần còn cần thực hiện trên tài khoản/không gian đích.
