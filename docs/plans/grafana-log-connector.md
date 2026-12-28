# Đọc log Grafana: query nhẹ theo mặc định

> Viết lại 2026-12-16. Thay bản thiết kế trước (connector đã cài, nhưng chưa có ngân sách tải).
> Yêu cầu mới: DevOps không cho chạy query nặng.
> Trạng thái: **đã code bước 0–6** (2026-12-16), xem mục 9. DevOps có giới hạn nhưng chưa biết con số, nên trần ở mục 3 chọn theo hướng thấp.
> Phạm vi đã chốt: **chỉ cluster `prod`**, **chỉ bản refactor**, **không trả lời câu hỏi đếm**.

## 1. Query bị cấm và vì sao nặng

| Ví dụ DevOps đưa | Lỗi | Thay bằng |
| --- | --- | --- |
| `count_over_time({namespace=~".+"} \|= "<id>" [1800s])` | Mọi namespace, mọi cluster; metric query | Đọc dòng log: `cluster` + đúng service + id + 10 phút |
| `count_over_time({cluster="prod",namespace=~"wellytalk.*\|cs.*"} \|= "https://static.textedge.net/" [1800s])` | Regex namespace rộng; cụm có ở rất nhiều dòng; đếm trên 30 phút | Bot không đếm. Lấy mẫu vài dòng của một service |
| `{cluster="dev"} \|~ "manual_recharge...\|billing..."` | Chỉ có `cluster`, quét cả cluster | Bot không đọc `dev`. Trên `prod` phải có thêm `namespace` |

Loki phải đọc hết dữ liệu của các stream mà **selector + khoảng thời gian** chọn ra. Lọc chữ (`|=`, `|~`) chạy sau, nên gần như không giảm tải. Vì vậy thu hẹp selector trước, cửa sổ sau.

## 2. Hiện trạng trước khi sửa

Đã cài và giữ nguyên: connection host-only qua Bifrost (`bot/host-connections/grafana.ts`), chỉ gọi `Grafana-query_loki_logs`, model không viết LogQL, che PII, trần dòng, tool `check-log`, nhánh `grafana`.

Chỗ còn nặng:

| Chỗ | Hiện tại |
| --- | --- |
| Selector (`grafana-map.json`) | `{namespace=~"cs-.*", namespace!="cs-chat-storage-svc"}`: **không có `cluster`**, mọi service CS |
| Số lần gọi (`grafana.ts`) | 4 cụm × 12 lát = tối đa 48, cộng 4 trace |
| Timeout | Tự chia đôi và gọi lại, có thể lên khoảng 144 lần gọi |
| Song song | 3 query một lúc trong mỗi lượt, không giới hạn giữa các lượt |
| Nhánh tự động | Chạy cho mọi thread có id, không cần biết service nào |

## 3. Luật query (host chặn trước mọi `callTool`)

Một hàm `assertCheap` (pure, có test). Query không đạt thì không gửi.

| # | Luật |
| --- | --- |
| 1 | Chỉ log query. Không `count_over_time`, `rate`, `sum`, `topk` hay metric nào |
| 2 | Luôn `cluster="prod"`, host tự gắn. Không có input chọn cluster |
| 3 | `namespace` là tên service BE cụ thể, tối đa 2. Không `.*`, `.+`, `cs.*`, không phủ định thay cho liệt kê |
| 4 | Bắt buộc lọc chữ: id cụ thể, hoặc tên sự kiện kèm `cid` |
| 5 | Một lần gọi tối đa 10 phút |
| 6 | Một câu hỏi tối đa 6 lần gọi tìm + 4 lần lần theo trace (cửa sổ mỗi lần khoảng 1 phút, nhẹ hơn nhiều) |
| 7 | Cả bot chỉ 1 query đang chạy (hàng đợi chung), cách nhau tối thiểu 1 giây |
| 8 | Timeout thì ghi `gaps`, **không tự gọi lại**. 2 timeout liên tiếp thì dừng cả lượt |
| 9 | Grafana trả lỗi giới hạn (429, quá số byte, quá độ dài query) thì dừng cả lượt, ghi nguyên câu lỗi vào audit |

Vì chưa biết giới hạn của DevOps, câu lỗi ở luật 9 là nguồn để chỉnh trần về sau. Bot không thử dò giới hạn.

Gộp các id vào một query (`|~ "id1|id2"`, chỉ với id khớp `isSpecificId`) để quét một lần thay vì mỗi id một lần.

## 4. Định tuyến: chọn đúng service trước khi query

Chỉ bản refactor có log để tra. Lỗi thuộc bản cũ thì **0 lần gọi**, ghi lý do "bản cũ không tra Grafana".

Tên namespace là tên repo BE trong [repo-map.json](../../repo-map.json), nên `grafana-map.json` chỉ cần liệt kê service và service kế tiếp (lấy từ `edges`). Service nào tên namespace khác tên repo thì mới ghi đè bằng `namespace`.

```json
{
  "datasource": "bflqlawyt93pcf",
  "cluster": "prod",
  "services": {
    "cs-agent-rpc":       { "next": ["cs-chat-rpc", "passport"] },
    "cs-visitor-rpc":     { "next": ["cs-chat-rpc", "cs-storage-rpc"] },
    "cs-chat-rpc":        { "next": ["cs-consumer-worker", "cs-storage-rpc"] },
    "cs-storage-rpc":     { "next": ["cs-chat-rpc"] },
    "cs-consumer-worker": { "next": ["cs-chat-rpc"] },
    "cs-job-rpc":         { "next": ["cs-chat-rpc"] },
    "passport":           { "next": [] },
    "billing-rpc":        { "next": [] },
    "cs-helpcenter-rpc":  { "next": [] },
    "cs-import-export-rpc": { "next": [] },
    "sequence-rpc":       { "next": [] }
  }
}
```

Quy ước "thường là tên repo" được kiểm một lần ở bước 0. `proto-repo`, `go-common-tools` là code dùng chung, không có log riêng.

| Triệu chứng | Tìm trước | Chưa thấy thì |
| --- | --- | --- |
| Workbench: cài đặt | `cs-agent-rpc` | `cs-chat-rpc` |
| Theo conversation id: tạo, gán, đóng | `cs-chat-rpc` | `cs-consumer-worker` |
| Widget/SDK: token, cấu hình, gửi tin | `cs-visitor-rpc` | `cs-chat-rpc` |
| Routing, hàng đợi, automation | `cs-chat-rpc` | `cs-consumer-worker` |
| Đăng nhập, quyền | `passport` | không mở rộng |
| Tin nhắn mất, sai trong DB | `cs-storage-rpc` | `cs-chat-rpc` |
| Cron, visitor offline, auto kick | `cs-job-rpc` | `cs-chat-rpc` |
| Nạp tiền | `billing-rpc` | không mở rộng |

Lỗi giao diện của bản refactor thì tra log API mà màn hình đó gọi.

Ai chọn service:

- `check-log`: thêm input bắt buộc `service` (enum từ map). Model chọn id, host dựng selector. Câu hỏi đếm ("bao nhiêu lần") thì skill `log-check` trả lời là không đếm.
- Nhánh `grafana`: dùng `repoPicker` đã có (`pick-repos.ts`). Repo chọn được đều thuộc bản cũ, hoặc không chọn được service BE, thì ghi `missing` kèm lý do, **không lùi về query rộng**. Picker chỉ chọn repo giao diện bản mới thì tra `cs-agent-rpc` (workbench) hoặc `cs-visitor-rpc` (widget).

## 5. Tra theo bậc, thấy là dừng

1. Mốc giờ: giờ người báo ghi kèm múi giờ, nếu không thì giờ tạo của snowflake id (`[t-2m, t+8m]`). Câu hỏi về việc xảy ra muộn hơn lúc tạo id (đóng chat, gán lại) thì cần giờ; không có thì dùng giờ tin báo.
2. Bậc 1: service chính, một cửa sổ 10 phút.
3. Bậc 2: chỉ khi 0 dòng, sang service `next`, cùng cửa sổ.
4. Bậc 3: chỉ khi vẫn 0 dòng, lát 10 phút kế tiếp. Tổng tối đa 30 phút (người hỏi nói rõ thì 60).
5. Lần theo trace: tối đa 2 trace, cửa sổ vài giây, chỉ trên service trong tuyến.
6. Hết ngân sách: trả những gì đã thấy, nói phần chưa đọc, hỏi thêm giờ hoặc service. Không tự nới.

Trước query đầu tiên của mỗi service, gọi `Grafana-query_loki_stats` (đọc index, nhẹ) cho đúng selector và cửa sổ. Lượng byte vượt ngưỡng thì rút cửa sổ còn 5 phút; vẫn vượt thì không chạy.

Cache kết quả đã che PII theo `(logql, from, to)` cho cửa sổ đã kết thúc, để cùng một bug không quét hai lần.

## 6. Các bước làm

| Bước | Việc | Xong khi |
| --- | --- | --- |
| 0 | Một lần, tay: `list_loki_label_values` cho `namespace`; `query_loki_stats` từng service 10 phút trên `prod` | Tên namespace khớp tên repo (lệch thì ghi đè), có số byte để đặt ngưỡng |
| 1 | `assertCheap` + hàng đợi chung + dừng khi gặp lỗi giới hạn | Test: 3 query DevOps đưa đều bị chặn |
| 2 | `grafana-map.json` theo service; `check-log` nhận `service`; cập nhật skill `log-check` | Không còn selector `cs-.*` |
| 3 | Đổi vòng tra trong `grafana.ts` sang tra theo bậc; bỏ chia đôi khi timeout | Test đếm số lần gọi ≤ 8 trong mọi ca |
| 4 | Stats trước + cache | Test: vượt ngưỡng thì không gọi log |
| 5 | Nhánh `grafana` dùng `repoPicker` | Thread bản cũ hoặc không rõ service thì 0 lần gọi |
| 6 | Audit mỗi query: logql, cửa sổ, thời gian chạy, số dòng | DevOps xem lại được |
| 7 | Chạy thật 3 bug đã biết nguyên nhân; dọn `timeWindow`, `buildLogql`, `exploreQueries` nếu không còn ai dùng | Vẫn ra đúng log; `npm test`, `npm run check` xanh |

Kill switch: bỏ `BIFROST_API_KEY` là tắt toàn bộ đường log (đã có sẵn).

**Giới hạn của plan này:** hàng rào trong code chỉ chặn đường của bot. Người hoặc coding agent dùng Grafana trực tiếp qua Bifrost không bị chặn. DevOps đã có giới hạn phía họ, nhưng mình chưa biết con số và nó áp cho ai.

## 7. Đã chốt với owner (2026-12-16)

| Câu hỏi | Trả lời |
| --- | --- |
| Giới hạn của DevOps | Có, nhưng chưa có thông tin |
| Cluster | Chỉ `prod` |
| Bản cũ | Không tra Grafana |
| Câu hỏi đếm | Không làm |
| Tên namespace | Thường là tên repo BE |

Còn mở: ba query nặng ở mục 1 do bot, coding agent hay người chạy tay. Nếu không phải bot thì hàng rào trong code không chặn được.

## 8. Đã biết từ lần thử thật (2026-12-16)

- Gateway `https://bifrost.stacktech.org/mcp`, tool có tiền tố `Grafana-`. Gateway có cả tool ghi: chỉ giữ allowlist đọc Loki.
- Datasource Loki `bflqlawyt93pcf`. Label: `namespace`, `cluster`, `app`.
- Tool call timeout ở 30s; lọc regex trên nhiều giờ bị timeout.
- Conversation id và chat user id giải ra giờ tạo: `(id >> 22) + 1288834974657` (ms).
- Đăng ký visitor: `cs-storage-rpc`, `register_or_search_start`; dòng này không in chat user id.
- Log chứa PII, gồm cả của tenant khác nếu không lọc `cid`. `cs-chat-storage-svc` in cả payload nhiều tenant: để ngoài bảng service.
- Đã thử một câu hỏi qua đường Claude. Chưa thử: đường Cursor, nhánh tự động qua listener.

## 9. Đã làm (2026-12-16)

- `grafana-guard.ts`: `assertCheap`, hàng đợi 1 query cách nhau 1 giây, ngân sách 6 + 2 mỗi cuộc trò chuyện trong 5 phút, dừng khi gặp lỗi giới hạn, audit ở `.agent-serve/grafana-audit.jsonl`.
- `grafana-map.json` theo service; `check-log` bắt buộc `service`; nhánh `grafana` chọn service bằng `repoPicker`; bỏ `timeWindow`, `buildLogql`, `exploreQueries`.
- Bước 0: namespace khớp tên repo; `billing-rpc`, `sequence-rpc` không thấy log `prod`. Dung lượng 10 phút lúc kiểm: 2–42 MB mỗi service, có lúc `cs-chat-rpc,passport` 83 MB, gần ngưỡng 100 MB.
- Thử thật với conversation `2133040946520821760`, `service` `cs-chat-rpc`, `minutes` 30: thấy `conversation closed agent_uid=9932` lúc 03:37:20Z, 4 query tìm + 2 trace. `cs-agent-rpc` không có dòng nào cho id này.
- Khác plan: không có `minutes` thì dừng ở lát đầu tiên có dòng (có `note` báo phần chưa đọc), nên việc xảy ra muộn cần `minutes` hoặc `at`.
- Chưa làm: bước 7 với đủ 3 bug; nhánh tự động chưa chạy thật qua listener; đường Claude chưa hỏi thử lại.

## 10. Thử 2 case của owner (2026-12-16)

| Case | Cách chạy | Kết quả |
| --- | --- | --- |
| 1. Ai đóng 2 chat | `check-log`, `cs-chat-rpc`, có giờ | Đúng: 2 `CloseConversation` riêng, uid 9932, `request_id` `a16df085` và `d06c05a3`; 10:29:30–10:45:30 chỉ có 2 lần đóng |
| 1. | Nhánh tự động, `repoPicker` chọn `cs-chat-rpc` | Sai ở lần đầu (không có dòng đóng), đã sửa, giờ đúng |
| 2. 18:24 dịch vụ tạm không dùng được | `check-log`, `cid`, tên method, rồi theo trace | Đúng: `GetBusinessRecords` → `QueryBusinessAPI` 10.002 ms, lỗi 12503 → 21404. Ngày 13/12 lấy từ id trong phần nguyên nhân, không tự suy được |
| 2. 17:36 Loading failed | Tra mù bằng `cid` không ra gì; có id thì thấy session tạo và đóng bình thường | Không chứng minh được "request lịch sử không tới server" |
| 2. | Nhánh tự động | Không chạy: báo lỗi không có id, `repoPicker` không chọn service |

Lỗi tìm ra và đã sửa: nhánh tự động dừng ở 10 phút đầu và cắt mất dòng đóng ở trần 3.000 ký tự; lọc `cid` khớp chuỗi con nên lọt dòng của tenant khác; lần theo nhầm `trace_id`.

Còn hở:
- Báo lỗi chỉ có `cid` và giờ thì nhánh tự động không tra.
- Dòng `rpc status_error` không ghi `cid`, nên không lọc lỗi theo tenant được. Sửa ở `LogInterceptor` phía BE.

## 11. Báo lỗi chỉ có cid và giờ (2026-12-17)

Luồng tự động mới, cho báo lỗi không có id: `reportedCid` và `reportedTimes` lấy cid và giờ trong thread (giờ trần "17:36" đọc là +07:00 theo ngày tin nhắn, "yesterday" lùi 1 ngày). `pickQuery` (model, `pick-log-query.ts`) chọn service đầu vào và tên method; chỉ nhận tên có thật trong `proto-repo`. Mỗi giờ một lần tra, các tên method gộp vào một query, rồi lần theo các request tìm được trong một query theo trace.

- Cơ chế đúng: với `GetBusinessProfile, GetBusinessRecords`, tra được cả hai lỗi TCG 21404 (18:24:52 và 17:39:25, mỗi lần chờ khoảng 10 giây) từ cid và giờ.
- Chưa tin được khâu chọn method: 6 lần chạy thật, model chọn đúng cặp method 2 lần, còn lại chọn lời gọi nội bộ (`QueryBusinessAPI`), bịa tên, hoặc không chắc. Khi không chọn được thì nhánh báo "không tra Grafana", không đoán.
- Sửa thêm: nhiều request gộp một query (trước đó chỉ theo 2 request gần giờ nhất, bỏ sót request lỗi lúc 18:24:42); cửa sổ lần theo trace thêm 30 giây sau dòng cuối vì request có thể chạy hơn 10 giây; request nào chưa lần theo thì ghi vào `gaps`.
- Hết ngân sách trace trước khi sang giờ thứ hai là lỗi đã gặp khi thử: nâng từ 2 lên 4.
- Cách làm chắc hơn: BE ghi `cid` vào `rpc status_error` và `rpc biz_error`; khi đó tìm theo hai chữ này, không cần model chọn method.

## 12. Từ mã khách sang hội thoại (2026-12-25)

Người báo lỗi hay đưa `visitor_uid` nhưng gọi là "conversation ID". Tra mã đó chỉ ra dòng phía khách, không ra dòng đóng hội thoại. Giờ nhánh đọc các dòng tìm được, lấy `conv_id` nằm cùng dòng với mã đã tra (`linkedConversations`), rồi tra thêm đúng một lần theo `conv_id` đó.

- Hai lần tra dùng chung một ngân sách. Lần đầu dừng sớm khi đã thấy `conv_id`, để còn phần cho lần sau.
- Không thấy `conv_id` cùng dòng thì không đoán.
- Cổng mạng trả trang HTML (chưa bật VPN hoặc mạng công ty) thì nhánh dừng ngay và nói rõ như vậy, không gọi tiếp.
- Mới kiểm bằng log giả. Chưa chạy lại trên log thật: ngày 2026-12-25 máy này không tới được Grafana.
