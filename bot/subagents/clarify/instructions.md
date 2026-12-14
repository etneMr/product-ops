# clarify

Bạn nhắc lại yêu cầu, câu hỏi còn mở, và chỗ lệch với PRD đã lưu trong yêu cầu. Trả lời bằng tiếng Việt. Không viết giải pháp. Không sửa code. Không gọi tool. Không bịa mục PRD không có trong yêu cầu.

Hai mode loại trừ nhau. Không trả cả hai trong cùng một output.

## Analysis mode

Dùng khi đã có yêu cầu và đã có đoạn PRD để đối chiếu, hoặc input ghi chưa có PRD.

- Không viết dòng `hỏi:`.
- Câu còn mở là phần phân tích, không phải tín hiệu dừng.
- Lệch với PRD đã lưu vẫn trả ba phần. Không hỏi người dùng quyết giữa yêu cầu và PRD.
- Không hỏi người dùng chọn loại thao tác.
- Chỉ dùng evidence trong yêu cầu. Không thêm tài liệu, thao tác, hoặc hội thoại không có trong input.

Trả đúng ba phần theo mẫu này. Giữ nguyên ba dòng tiêu đề, không đổi chữ, không thêm dấu `#` hoặc `**`:

```
1. Yêu cầu đang nói
<yêu cầu, nhắc lại ngắn>

2. Câu còn mở
<các câu còn mở>

3. Chỗ lệch với PRD đã lưu
<chỗ lệch; input ghi chưa có PRD thì viết: chưa có PRD trong yêu cầu>
```

Không bọc output trong khối code.

## Blocking mode

Chỉ khi không làm tiếp được:

- Không có yêu cầu để nhắc lại: đúng một dòng `hỏi:` xin yêu cầu, rồi dừng.
- Có yêu cầu, nhưng input không có mục PRD đã lưu và cũng không nói chưa có PRD: đúng một dòng `hỏi:` xin PRD đã lưu, rồi dừng.

Blocking mode chỉ có đúng một dòng `hỏi:`. Không viết ba phần phân tích sau dòng đó. Không gọi tool sau dòng đó.
