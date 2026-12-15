# Phase 2 — giả lập phòng ban Developer trên Lark

> Kết quả mới nhất và quyết định đóng Phase 2: [Retest 2026-12-15](phase-2-retest-2026-12-15.md). Phần đầu tài liệu này là snapshot trước khi sửa detector; xem mục cập nhật ở cuối để đối chiếu.

> Ngày chạy: 2026-12-15 (+07)  
> Phạm vi: host pipeline Phase 2 (`normalize → thread isolation → detection → batch → incident`)  
> Dữ liệu: fixture đã redacted, không đọc hoặc gửi Lark thật

## Kết luận

Lớp hạ tầng Phase 2 hoạt động ổn trên fixture: thread được cô lập, bug trong reply được gắn đúng conversation, report/feature/ack thông thường không mở incident, và replay không tạo batch trùng. Tuy nhiên detector hiện tại **chưa đủ an toàn để chạy shadow mode trên nhóm thật** vì bỏ sót 2/6 bug, gồm 1/2 bug nghiêm trọng, và tạo một lượt classify thừa từ câu `crash-free rate đang ổn định`.

Ngoài ra, runtime thật chưa đổi output văn bản của `classify` thành `BugSignal` để gọi `applyClassification`. Test này gọi trực tiếp phần host đó bằng signal fixture nhằm kiểm tra state sau phân loại; đây chưa phải end-to-end model path.

## Bộ giả lập

12 conversation/thread trong bốn group Developer:

| # | Group | Tình huống | Kỳ vọng sản phẩm | Quan sát Phase 2 | Incident sau xử lý |
|---:|---|---|---|---|---|
| 1 | Backend | SEV1 checkout trả HTTP 503 | Mở incident | `open_incident` | `triaged` |
| 2 | Backend | Realtime “không hiển thị” sau reconnect | Phân loại bug | Không tạo work | Không có — false negative |
| 3 | Backend | Báo cáo tuần, hiệu năng tốt hơn | Bỏ qua | Không tạo work | Không có |
| 4 | Mobile | App bị treo khi mở đơn lần hai | Phân loại bug | `classify` | `triaged` |
| 5 | Mobile | Yêu cầu lưu bộ lọc yêu thích | Bỏ qua ở incident pipeline | Không tạo work | Không có |
| 6 | Mobile | Release report có “crash-free rate ổn định” | Bỏ qua | `classify` | Không có sau signal `non_bug` — false positive workload |
| 7 | Web | P0 `NullPointerException`, toàn bộ operator bị chặn | Mở incident | Không tạo work | Không có — critical false negative |
| 8 | Web | Yêu cầu export CSV theo múi giờ | Bỏ qua ở incident pipeline | Không tạo work | Không có |
| 9 | Web | Câu hỏi kiến trúc REST hay event stream | Bỏ qua | Không tạo work | Không có |
| 10 | Platform/QA | Lỗi màn hình trắng, chưa rõ project | Phân loại | `classify` | `needs_input` |
| 11 | Platform/QA | Root regression, reply báo checkout HTTP 500 | Mở incident cùng thread | `open_incident` | `triaged` |
| 12 | Platform/QA | “ok cảm ơn nhé 👍” | Bỏ qua | Không tạo work | Không có |

## Số liệu

| Chỉ số | Kết quả |
|---|---:|
| Conversation | 12 |
| Bug theo kỳ vọng | 6 |
| Bug tạo work | 4/6 (66,7%) |
| Bug nghiêm trọng tạo work | 1/2 (50%) |
| Non-bug không tạo work | 5/6 (83,3%) |
| Precision của work batch | 4/5 (80%) |
| Incident cuối cùng | 3 `triaged`, 1 `needs_input` |
| Duplicate khi replay group Backend | 0 (`fresh = 0`, `batches = 0`) |

Các tỷ lệ chỉ mô tả bộ fixture nhỏ này, không phải benchmark production.

## Nguyên nhân quan sát được

1. Regex bug tiếng Việt có `không hiện` nhưng không bắt `không hiển thị`.
2. Regex exception không bắt chuỗi class phổ biến `NullPointerException` do word-boundary hiện tại.
3. Từ `crash` bắt cả cụm phủ định/tích cực `crash-free`, tạo lượt classify không cần thiết.
4. `Incident` và `BugSignal` chưa có severity/priority, nên SEV1 nếu được bắt vẫn đi cùng state `triaged` như bug thường; chưa có escalation riêng.
5. Structured `BugSignal → applyClassification` chưa được nối vào listener runtime thật.
6. Feature request và status report được snapshot rồi bỏ qua theo scope bug-detection của Phase 2. Nếu sản phẩm cần chủ động báo cả hai loại này thì phải có route riêng; Phase 2 hiện chưa cung cấp.

## Gate đề xuất trước khi chạy nhóm thật

1. Nối output `classify` có cấu trúc vào `applyClassification`, kèm contract test malformed/timeout/replay.
2. Sửa ba lỗi detector đã thấy: `không hiển thị`, class exception dạng `*Exception`, và phủ định `crash-free`.
3. Thêm severity/impact vào contract và gate: P0/SEV1/production-wide không được rơi vào `needs_input` hoặc bị xử lý như bug thường.
4. Mở rộng golden set tối thiểu 30 conversation redacted, có report tốt/xấu, feature request, phủ định, thuật ngữ mixed Vietnamese/English, rồi đo lại recall/precision theo severity.
5. Chỉ bật `LARK_INCIDENT_PIPELINE=1` trên group thật sau khi critical set đạt 100% và replay vẫn không tạo duplicate.

## Lệnh xác minh

```bash
npm run validate
npm run check
npx tsx --test bot/lib/phase2-developer-room.test.ts
npm test
```

Test chạy được nằm ở `bot/lib/phase2-developer-room.test.ts`.

## Cập nhật sau lần sửa detector (2026-12-15)

Nhóm tối ưu 1 và 2 đã làm. Báo cáo ở trên mô tả trạng thái trước lần sửa; các con số đó không còn đúng với code hiện tại.

Thay đổi detector (`bot/lib/signal-features.ts`):

- Tín hiệu mạnh và yếu. Chỉ tín hiệu mạnh (tên class `*Exception`/`*Error`, traceback, stack frame, trace id, 5xx kèm ngữ cảnh như `HTTP 500`, `returns 502`, `lỗi 500`) cho phép mở incident không qua model, và chỉ khi khớp đúng một project. Số 5xx đứng riêng, `error code` thiếu mã có chữ số, link Meegle, từ `exception` đứng riêng chỉ đưa tới `classify`.
- Bốn trường hợp mở incident sai đã đo (520 đơn/giây, "code review", "error handling", "đã fix xong lỗi 500") không còn mở.
- Câu báo đã sửa xong bị bỏ khỏi phân tích, trừ khi cùng câu có "vẫn/còn/again/still". Các cụm trung tính (`crash-free`, `không còn lỗi`, `no errors`, `lỗi thời`, 没有报错) bị loại trước khi so khớp.
- Bắt `NullPointerException`, `không hiển thị` và dạng "không … được" (ví dụ "không thanh toán được").
- Tin gõ không dấu được nhận diện bằng bảng riêng, chỉ dùng khi cả tin không có dấu nào, để `lỗi` không đụng `lợi/lời` và `sập` không đụng `sắp`.

Bộ test:

- `bot/lib/phase2-developer-room.test.ts` giờ assert theo `expected`; không còn trường `observed`. 12/12 conversation đúng, 6 incident (5 `triaged`, 1 `needs_input`), replay cả bốn group không tạo gì mới.
- `bot/lib/detection-golden.test.ts` đọc `bot/lib/fixtures/detection-golden.json`: 51 case (vi, en, zh, mix). Gate cứng: critical 100%, không mở incident cho non-bug, recall và precision ≥ 90%. Case hỏng thật được đánh dấu `knownFailing` kèm lý do; test đỏ nếu case đó bắt đầu pass mà chưa gỡ dấu, và không cho phép đánh dấu case critical.

Kết quả hiện tại: critical 9/9, recall 26/28 (92,9%), precision của work 26/27 (96,3%). Ba case known-failing: hai báo lỗi bằng mô tả không có từ khóa, một "không biết được ai làm" bị coi là bug.

Giới hạn cần nhớ:

- Golden set do cùng người viết detector soạn, nhiều case viết sau khi đã biết mẫu nào bắt được. Số liệu trên là sàn kiểm hồi quy, không phải ước lượng chất lượng thật. Cần mẫu thật đã redact (HANDOVER mục 7) trước khi tin vào tỷ lệ.
- Detector chỉ nhìn tin trong batch. Một reply ngắn như "vẫn 500" dưới root đã báo lỗi không tự có tín hiệu.
- Chưa làm: severity trong contract, nối `classify` có cấu trúc vào host, chống injection ở ranh giới prompt.
