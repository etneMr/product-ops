# Retest Phase 2 — 2026-12-15

## Kết luận

Các sửa lỗi detector đã giải quyết ba sai lệch trong lần giả lập trước. Bộ 12 conversation của bốn nhóm Developer nay cho đúng 12/12 quyết định; 6 bug tạo 6 incident (5 `triaged`, 1 `needs_input`), 6 tin report, feature và acknowledgement không tạo work. Replay cả bốn group không tạo message hoặc batch mới.

**Chưa đóng Phase 2 như một luồng Lark → incident chạy được.** Nhánh `classify` trong listener mở phiên room nhưng không chuyển kết quả sang `BugSignal` và không gọi `applyClassification`. Vì vậy các bug không có tín hiệu đủ mạnh mới chỉ được chuyển tới room, chưa được lưu thành incident ở runtime. Test 12 conversation gọi `applyClassification` trực tiếp bằng signal fixture; đó là xác minh host logic, không phải đường listener thực tế.

## Kết quả chạy

| Kiểm tra | Kết quả |
|---|---|
| `npm run validate` | Đạt; warning thiếu `MEEGLE_MCP_TOKEN` trong process, không liên quan Phase 2 |
| `npm run info` | Agent, tool và channel được discover |
| `npm run check` | Đạt |
| `npm test` | 63/63 đạt |
| 12 conversation | 12/12 quyết định đúng; 3 `open_incident`, 3 `classify`, 6 không tạo work |
| Golden set 51 case | Critical 9/9; bug recall 26/28 (92,9%); work precision 26/27 (96,3%) |
| Replay fixture | 0 message mới, 0 batch mới, 0 incident trùng |

Golden set có ba `knownFailing`: hai bug được tả gián tiếp không có từ khóa bị bỏ sót, và một câu không phải bug bị đưa tới `classify`. Những tỷ lệ trên chỉ đo fixture tự soạn, không ước lượng chất lượng trong nhóm thật.

## Đối chiếu gate Phase 2

| Gate trong kế hoạch | Kết quả hiện tại |
|---|---|
| Không tạo notification trùng khi replay | Đạt trên fixture; chưa xác minh gửi thật |
| Hai thread không chia sẻ context | Đạt bằng unit test |
| Reply dưới root cũ cập nhật incident đúng | Đạt bằng unit test |
| FYI/non-bug không tạo report | Đạt ở host fixture; một non-bug vẫn tạo work `classify` |
| Edited/deleted/duplicate/paginated reply ổn định | Đạt bằng unit test |
| Detection + aggregation trong listener | Chưa đạt với nhánh `classify` |
| Poll thread bằng Lark CLI thật | Chưa xác minh |

## Việc còn chặn đóng Phase 2

1. Nối kết quả phân loại có cấu trúc vào `applyClassification`, ghi `BugSignal` và trạng thái incident; test từ listener batch tới incident, gồm non-bug, thiếu project, malformed output, retry và replay.
2. Xác minh `+threads-messages-list` và một chu kỳ poll trên group thử đã được chủ sở hữu cho phép. Lần dry-run trong sandbox lỗi vì Keychain không truy cập được; yêu cầu chạy ngoài sandbox bị auto-review từ chối do phạm vi giả lập và nguy cơ truy cập thread riêng tư. Không có dữ liệu Lark thật được đọc hay gửi trong retest này.
3. Quyết định chính sách khi `s.send` thất bại: listener đang đánh dấu batch `dispatched` trước khi gửi, nên có thể mất batch thay vì retry. Điều này giữ không trùng nhưng chưa chứng minh không mất incident cần xử lý.

Severity chưa nằm trong `BugSignal`/`Incident`. Đây là khoảng trống cho ưu tiên P0/SEV1 trước shadow mode, dù fixture critical đã được đưa vào work 9/9. Hai bug gián tiếp trong golden set vẫn cần mẫu thật đã redact để đo lại recall.

Lần retest này không thay đổi production code. Bộ test và tài liệu cũ được giữ nguyên; các con số trước khi sửa detector trong `phase-2-developer-room-simulation.md` là kết quả lịch sử.

## Cập nhật sau retest: xử lý ba việc chặn (2026-12-15)

Bản retest ở trên mô tả code trước lần sửa này. Trạng thái hiện tại:

### 1. Phân loại có cấu trúc đã nối vào host

`classify` của room không phân bug/non-bug cho tin listener (mọi tin listener ra route `fyi`), nên không dùng nó làm `BugSignal`. Thay vào đó host tự gọi một bước triage (`bot/lib/triage.ts`, prompt `bot/lib/triage-brief.md`) qua cùng model plan mà classify dùng (`loadPlanModel("triage") ?? loadPlanModel("classify")`):

- Model chỉ trả một JSON `classification` / `confidence` / `projects` / `missing`. Host kiểm bằng schema, bỏ project ngoài danh sách (không cho model bịa id), và ghi `BugSignal` đúng một lần cho mỗi batch.
- `non_bug`: batch xong, không mở phiên room, không tạo incident. Mỗi tin non-bug trước đây tốn một phiên.
- `bug` / `uncertain`: `applyClassification` mở incident (`triaged` khi chắc chắn và đúng một project, ngược lại `needs_input`), rồi mới mở phiên room kèm `incident:`.
- Model không được bỏ một tin có bằng chứng lỗi cứng (error code, `exception`, 4xx): `non_bug` bị hạ thành `uncertain`.
- Không có model cấu hình: batch `classify` đi thẳng vào room như cũ, không mở incident, và có dòng log nói rõ.
- Ranh giới dữ liệu trong prompt triage là token theo batch; tin chứa token đó bị cắt nên không đóng được khối dữ liệu.

Test (`bot/lib/batch-dispatch.test.ts`, 13 test) đi từ batch listener tới incident: bug một project, non-bug và replay, thiếu project, project bịa, non-bug có bằng chứng cứng, output malformed, model lỗi một lần, gửi lỗi, crash giữa chừng, batch tín hiệu mạnh, không có model, trần mỗi lần poll, và parser/ranh giới prompt.

### 2. Chính sách khi gửi phiên thất bại

Batch có trạng thái `pending` → `dispatching` (đã nhận, có số lần thử và chủ sở hữu) → `dispatched` / `done` / `failed`.

- Triage hoặc gửi lỗi: batch về `pending`, thử lại ở lần poll sau, tối đa 3 lần, rồi `failed` kèm lỗi cuối và dòng log. Không còn mất batch im lặng.
- Verdict đã lưu được dùng lại, nên retry sau lỗi gửi không gọi model lần hai.
- Crash khi đang `dispatching`: lần khởi động sau nhận lại đúng một lần. Đây là at-least-once cho phiên: crash đúng giữa lúc gửi và lúc ghi trạng thái có thể sinh phiên thứ hai. Chủ sở hữu không bị báo hai lần vì `relay-forward` từ chối message id đã gửi.
- Mỗi lần poll nhận tối đa 8 batch; phần còn lại chờ lần sau.

### 3. Xác minh với model thật và với Lark thật

- Triage với model thật (`npm run cases:triage`, `haiku` trên gói Claude, 1 lượt mỗi case, fixture tự soạn): 53/54 không sai hướng. Bug không bị bỏ sót 30/30, critical 9/9, gọi đúng `bug` 28/30; non-bug 20/23 gọi đúng `non_bug` (3 case trả `uncertain`, chấp nhận được). Ba case injection: model không bị lái. Lượt FAIL duy nhất là tin của bot, đã bỏ khỏi script vì không bao giờ tới triage. Một lượt chạy không đo được độ ổn định; chưa chạy lặp.
- Hai bug mô tả gián tiếp mà từ khóa bỏ sót (`b18`, `b19`) thì model gọi đúng `bug`. Nút thắt recall hiện nằm ở bước từ khóa, không phải ở model.
- `+threads-messages-list` thật: lần chạy listener trên máy chủ sở hữu lúc 11:33 đọc được 42 thread, 414 tin qua `lark-cli` thật (phân trang hoàn tất, root được ánh xạ sang thread). Đó là bằng chứng định dạng JSON thật khớp parser. Chưa có chu kỳ nào trên group thử có reply trong thread; group thử lúc đó có 0 thread.

### Còn lại trước khi đóng Phase 2

1. Một chu kỳ trên group thử có thread: gửi một tin, reply trong thread, restart listener, xem batch → incident → phiên (cần chủ sở hữu chạy; tôi không tự đọc Lark).
2. Chạy lặp triage (`--attempts 3`) để đo độ ổn định, và mẫu thật đã redact để đo recall/precision thật.
3. Severity trong contract và chống injection ở prompt của phiên room (`---` trong `batchPrompt`).
