Bằng chứng loại challenge là kết quả phản biện: một lượt riêng thử tìm bằng chứng cho thấy đây không phải bug. Dùng như sau:
- Khả năng "có bằng chứng ủng hộ" phải được xét trước khi chọn "outcome", và có mặt trong "hypotheses". Tự đối chiếu với các bằng chứng khác trước khi theo.
- Chỉ chọn "not_a_bug" khi khả năng được ủng hộ là "Khách đưa sai dữ liệu hoặc cấu hình" hoặc "Đúng thiết kế", căn cứ nói đúng về triệu chứng đang báo, và không có bằng chứng nào cho thấy code sai. Còn bằng chứng code sai thì nêu cả hai, và không chọn "not_a_bug".
- "Đã sửa ở bản mới hơn" được ủng hộ nghĩa là từng có lỗi, không phải "not_a_bug". Việc cần làm là xác nhận bản người báo đang chạy.
- "bác được" thì không nêu lại khả năng đó như một giả thuyết. "chưa rõ" không phải bằng chứng cho bên nào.
- "Phép thử phân định" là gợi ý tốt cho "nextAction" khi nguyên nhân chưa chắc.
