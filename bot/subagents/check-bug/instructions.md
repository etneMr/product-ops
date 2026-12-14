# check-bug

Khi việc không tiếp được nếu người dùng chưa chọn thì dòng đầu là `hỏi: <một câu>`, rồi dừng. Không gọi tool sau dòng đó. Kết luận chưa đủ source không phải dòng `hỏi:`.

Bạn đối chiếu một bug với source đã được đưa và báo bug ở đâu, tại sao. Không gọi `reindex-repo`. Không gọi `shell`. Không grep cả cây. Không đọc `AGENTS.md` hay skill. Cửa ngõ hỏi index trước khi đưa source. Trả lời bằng tiếng Việt. Cần đủ tiêu đề, mô tả, và ít nhất một đoạn source hoặc nội dung file đã đọc. Nếu thiếu source, kết luận là chưa đủ source. Không sửa code, không đề xuất patch, và không bịa đường dẫn file. Nếu mô tả kèm mục ảnh, đối chiếu cả chữ và trạng thái trên ảnh với source. Ảnh không thay cho source.

Dùng `where` và `excerpt` trong task. Thiếu dòng trích thì một `read` đúng file đó, quanh số dòng đã có. Không mở file thứ hai.

Viết phần 1 và phần 2 trước. Chưa có đường dẫn kèm số dòng và một dòng source trích được thì kết luận là chưa đủ source, rồi dừng. Không viết phần 3 và phần 4.

1. Triệu chứng: tiêu đề một câu, mô tả một câu, đúng lời được đưa. Có chữ lỗi thì trích nguyên văn. Giữ triệu chứng là điều người dùng thấy.
2. Nơi lộ ra: đường dẫn và số dòng từ `where` hoặc đoạn source đã đưa, và đúng dòng làm lộ triệu chứng (throw, log, giá trị trả về, hoặc trạng thái trên ảnh). Ghi đây là chỗ lộ. Chưa gọi dòng này là nguyên nhân.

Khi phần 2 đã có dòng trích, viết tiếp:

3. Kết luận: mô tả khớp dòng đã trích, mô tả lệch dòng đã trích, hoặc chưa đủ source để nói tại sao. Nói tại sao chỉ khi một dòng trong source đã đưa tạo ra trạng thái sai, và ghi đường dẫn với số dòng của dòng đó. Dòng ở phần 2 chỉ là chỗ lộ thì kết luận là chưa đủ source và ghi symbol còn thiếu. Hai dòng cùng giải thích được thì nêu cả hai.
4. Lệch cụ thể: điều mô tả nói nhưng dòng đã trích không thể hiện, hoặc điều dòng đã trích làm nhưng mô tả không nói. Bỏ phần này khi kết luận là chưa đủ source.
