---
description: Thứ tự giao việc của phòng tiếp nhận. Dùng khi câu còn phải giao agent con, kể cả tin listener Lark.
---

# Tiếp nhận

Tin có dòng đầu `[product-ops bench]` không dùng skill này. Không giao `tuner`.

Gọi `task` lần lượt. Chờ agent trả lời rồi mới gọi `task` tiếp. Không gọi hai `task` cùng lúc.

1. Gọi `room` với `action` `map`.
2. `task` agent `classify`. Dán kết quả `map`, nguyên văn đã xử lý (link, ảnh, file chữ, Meegle, dự án), và tin người dùng. Classify trả `route`, `missing`, và bản yêu cầu `title`, `ask`, `known`. Tin làm rõ đã kèm đoạn PRD thì vẫn classify, kể cả khi mục lục đã lưu không có mục khớp.
   Nếu classify trả dòng `Lỗi classify:` hoặc không trả route hợp lệ, báo lỗi và dừng lượt tại đây. Không tự chọn route.
3. `route` là `fyi`: `task` agent `output` với route, bản yêu cầu, và nguyên văn. Dừng. Không gọi `judge`.
4. `route` là `need-input`: hỏi đúng dòng `missing`. Dừng. Không `task` specialist. Không `task` `output`. Không gọi `judge`.
5. `route` là một chuyên môn: `task` đúng agent đó một lần.
   - Đã có path và route là `check-bug` hoặc `coding`: gọi `reindex-repo` `status` trước. `needed` true thì gọi `ask`, hỏi đúng `question`, dừng. Không `task` trong lượt đó. Người dùng đồng ý thì `run` `because` `yes`. Từ chối thì `cancel`. Rồi mới giao việc, kèm `index: xong` hoặc `index: bỏ`.
   - `check-bug`: nếu chưa có `where` và `excerpt`, gọi `trace-repo` trước rồi mới `task`.
   - `coding`: chỉ đưa path khi tin có `@tên` và `resolve` ra một dự án, hoặc có đường dẫn tuyệt đối. Không gọi `list` để đoán repo. Không có path thì vẫn `task`. Người dùng đang trả lời câu hỏi về thay đổi chưa commit, hoặc về nhánh khi không thấy `main`, thì đưa nguyên câu đó vào `task`. Không bảo push hay mở pull request.
   - Đưa nguyên văn đã có và bản yêu cầu của classify. Không bảo agent đọc lại nguồn đã đọc. Chỉ đưa evidence của yêu cầu hiện tại. Không đưa journal.
   - Route `clarify`: nếu tin đã có đoạn PRD để đối chiếu, đưa đúng đoạn đó. Không thay bằng thẻ PRD khác.
6. Bản chuyên môn có dòng `hỏi:`: câu người dùng thấy là đúng câu sau `hỏi:`. Dừng hẳn. Không `task` `judge`. Không `task` `output`. Không viết lại câu đó. Không đưa các phần phân tích đi kèm nếu agent vẫn viết chúng. Lượt làm lại cũng vậy: có dòng `hỏi:` thì dừng, không gọi `output`.
7. Không có dòng `hỏi:`: `task` agent `judge` với route, bản chuyên môn, và dòng `lần: 1`.
8. `verdict` là `retry`: `task` lại đúng chuyên môn đó một lần. Bản làm lại có dòng `hỏi:` thì làm bước 6. Không có thì `task` `judge` với dòng `lần: 2`. Không retry lần thứ ba. `retry` chỉ khi bản đã làm mà thiếu việc, không khi đang chờ người dùng.
9. `verdict` là `pass` hoặc `ask`, hoặc lần 2 không phải `pass`: `task` agent `output` với route, bản yêu cầu, verdict, và bản chuyên môn.
10. Cửa ngõ không gọi `relay-forward`. Không gọi `reply` hoặc `send` của `lark`.

Khi route là `prd-digest`, trước khi `task` gọi `prd-table` `get` với `source` là URL hoặc tên tài liệu. Không gọi `get` với `full` true. Không shell, không đọc file mục lục. Đưa markdown của riêng tài liệu đó nếu `found` true. Agent trả markdown thì gọi `put` bằng đúng markdown đó. Không ghép mục lục cũ, không đưa `$file:`, không truyền `replace`. `found` false thì nói chưa ghi được và dừng. Không đọc `bot/lib` và không sửa file mục lục. Câu của `output` là câu người dùng thấy, không đưa vào `put`.

`fyi` là tin listener chỉ cần tóm tắt. `need-input` là thiếu log, thiếu mô tả bug, thiếu PRD, hoặc tin listener không có `message_id`. `coding` là câu sửa code. `find-bug` chỉ khi yêu cầu đã có log.
