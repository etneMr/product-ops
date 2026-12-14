# Phase 0 — Web Acceptance Test

> Ngày kiểm tra: 2026-12-13  
> Môi trường: local Mac, web `http://localhost:5173`, agent API port `3000`  
> Phạm vi: kiểm tra contract và control flow của `clarify` qua gateway/room thật

## 1. Kết luận

**Phase 0 chưa nên đóng.**

Flow chính của `clarify` hoạt động, nhưng kiểm thử web phát hiện contract violation mà bộ eval hiện tại chưa bắt được:

- Analysis mode có thể trả đủ ba phần và đi qua `judge → output`.
- Gateway dừng đúng khi specialist trả `hỏi:`.
- Tuy nhiên specialist có thể trả đồng thời `hỏi:` và ba phần phân tích.
- Độ trễ, model calls và chi phí quá cao cho một tác vụ làm rõ đơn giản.
- Retrieval lấy thêm context không cần thiết từ PRD và journal.

## 2. Kết quả tổng hợp

| Hành vi | Kết quả |
| --- | --- |
| Route tới `clarify` | Pass |
| Analysis mode trả ba phần | Pass |
| Analysis mode đi qua `judge → output` | Pass |
| `judge` trả `pass` | Pass |
| Gateway dừng khi thấy `hỏi:` | Pass |
| Không gọi `judge/output` sau `hỏi:` | Pass |
| Blocking và analysis mode loại trừ nhau | **Fail** |
| Latency/model-call/cost phù hợp | **Fail** |
| Context chỉ chứa evidence liên quan | **Fail/Needs improvement** |
| Stop/session fallback | Chưa kiểm tra |
| Meegle optional | Chưa kiểm tra |

## 3. Case 1 — Blocking question

### Input

```text
Hãy làm rõ yêu cầu này: thêm nút xóa nhãn.
PRD hiện ghi mục Nhãn chỉ có nút tạo và không có nút xóa.
```

Session:

```text
ses_a7383b9a61a3df6c21812e14
```

### Quan sát

- Gateway đọc PRD index và phát hiện tài liệu đã lưu có nhiều loại thao tác xóa.
- `classify` chọn route `clarify`.
- `clarify` xác định cần người dùng chọn loại thao tác xóa.
- Gateway hiển thị câu hỏi và dừng trước `judge/output`.

### Output nội bộ của `clarify`

Specialist trả cả hai mode trong cùng output:

```text
hỏi: Bạn đang muốn làm rõ nút xóa một nhãn trên danh sách,
xóa hàng loạt, xóa phân loại, hay gỡ nhãn khỏi hội thoại?

Yêu cầu đang nói.
...

Câu còn mở.
...

Chỗ lệch với PRD đã lưu.
...
```

### Output người dùng thấy

```text
Bạn đang muốn làm rõ nút xóa một nhãn trên danh sách,
xóa hàng loạt, xóa phân loại, hay gỡ nhãn khỏi hội thoại?
```

### Đánh giá

- Gateway early-stop: **Pass**.
- Không gọi `judge/output`: **Pass**.
- Contract mutual exclusivity: **Fail**.
- Ba phần được tạo nhưng bị gateway bỏ, gây lãng phí token/model time.

Thông số quan sát:

- Khoảng 63 giây.
- 7 model calls.
- Chi phí hiển thị khoảng `$0.40`.

## 4. Case 2 — Three-part analysis

### Input

```text
Hãy làm rõ nhưng không thực hiện thay đổi: yêu cầu cụ thể là thêm nút Xóa
một nhãn tại màn hình danh sách Nhãn. PRD dùng để đối chiếu trong yêu cầu
này nói màn hình đó chỉ có Tạo và Sửa, không có Xóa. Hãy nêu yêu cầu,
câu còn mở và chỗ lệch; hiện chưa cần tôi quyết định.
```

Session:

```text
ses_aed5df2e60199111d7e7c843
```

### Flow quan sát được

```text
gateway
  -> prd-table/retrieval
  -> classify: clarify
  -> clarify: three-part analysis
  -> judge: pass
  -> output: three-part response
```

### Kết quả

`clarify` trả đủ:

1. `Yêu cầu đang nói`.
2. `Câu còn mở`.
3. `Chỗ lệch với PRD đã lưu`.

Không có dòng `hỏi:`. `judge` trả:

```text
verdict: pass
note: Bản clarify đã nhắc lại yêu cầu, nêu câu còn mở và chỗ lệch
với PRD đã lưu, không viết giải pháp.
```

### Đánh giá

- Analysis contract: **Pass**.
- `judge → output`: **Pass**.
- Dẫn chứng PRD: **Pass**, nhưng quá rộng.
- Relevance: **Needs improvement**.

Thông số quan sát:

- Khoảng 125 giây.
- 15 model calls.
- Khoảng 595 nghìn input token cộng dồn theo UI.
- Chi phí hiển thị khoảng `$0.92`.

## 5. Defect phát hiện

### P0-1 — Hai output mode không loại trừ nhau

Contract mong muốn:

```text
Analysis mode:
  Yêu cầu đang nói
  Câu còn mở
  Chỗ lệch với PRD

Blocking mode:
  hỏi: <đúng một câu>
```

Hai mode không được xuất hiện cùng lúc.

Eval cần assert:

```text
Nếu output bắt đầu bằng hỏi:
  -> không được có ba heading analysis

Nếu output có ba heading analysis:
  -> không được có dòng hỏi:
```

### P0-2 — Eval hiện tại cho false confidence

Targeted eval `clarify` 4/4 pass nhưng web runtime vẫn vi phạm mutual exclusivity.

Cần ít nhất một non-bench room eval kiểm tra toàn flow:

- Specialist trả `hỏi:`.
- Gateway chỉ trả câu hỏi.
- Không gọi `judge`.
- Không gọi `output`.
- Specialist output không chứa analysis sections sau `hỏi:`.

### P0-3 — Retrieval và orchestration quá tốn kém

Một yêu cầu làm rõ đơn giản tạo 15 model calls và gần `$1`.

Behavior mong muốn:

```text
prd-table.find tối đa một lần khi thực sự cần
  -> classify
  -> clarify
  -> judge
  -> output
```

Không đọc journal khi người dùng không nhắc việc cũ. Không lặp lại nhiều lần cùng một PRD lookup.

### P0-4 — Context contamination

Output đưa thêm:

- Tài liệu khác không có trong mục lục hiện tại.
- Nội dung từ hội thoại cũ.
- Nhiều thao tác không trực tiếp thuộc yêu cầu xóa một nhãn.

Evidence có thể là thật nhưng không cần thiết cho yêu cầu hiện tại, làm output dài và khó dùng.

## 6. Acceptance criteria cho lần retest

### Blocking case

- `clarify` trả đúng một dòng `hỏi:`.
- Không có heading analysis phía sau.
- Gateway không gọi `judge`, `output`, `relay-forward`.
- Người dùng thấy đúng câu hỏi.

### Analysis case

- Có đủ ba phần.
- Không có dòng `hỏi:`.
- `judge` pass.
- `output` giữ đúng nghĩa và chỉ dùng evidence liên quan.

### Retrieval/performance

- Không đọc journal nếu không nhắc việc cũ.
- Không lặp cùng một PRD lookup.
- Ghi lại latency, model-call count, input/output token và cost để so với lần này.
- Chỉ chốt budget chính thức sau khi có ít nhất ba web runs ổn định.

## 7. Phần chưa kiểm tra

Các mục sau chưa được kiểm tra trong lượt web này:

1. Stop một normal running session.
2. Stop một orphan session và runner release.
3. Stop idempotency và không đóng nhầm turn mới.
4. Route không dùng Meegle khi `MEEGLE_MCP_TOKEN` không được nạp.
5. Route cần Meegle trả lỗi setup/auth rõ ràng khi token thiếu.
6. Private Lark delivery thực tế.

Private Lark delivery là external side effect, chỉ test sau khi owner xác nhận rõ message test và destination.

## 8. Quyết định đề xuất

Không đóng Phase 0 sau lượt kiểm thử này.

Thứ tự tiếp theo:

1. Sửa mutual exclusivity của `clarify`.
2. Thêm negative assertions và non-bench room eval.
3. Giới hạn PRD/journal retrieval.
4. Retest hai web cases trên.
5. Test Stop/session.
6. Test Meegle optional trong runtime không nạp token.
7. Chạy lại full baseline và cập nhật `HANDOVER.md`.
