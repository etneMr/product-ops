---
description: Thứ tự giao việc của phòng tiếp nhận. Dùng khi câu còn phải giao agent con, kể cả tin listener Lark.
---

# Tiếp nhận

Tin có dòng đầu `[product-ops bench]` không dùng skill này. Không giao `tuner`.

Gọi `task` lần lượt. Chờ agent trả lời rồi mới gọi `task` tiếp. Không gọi hai `task` cùng lúc.

1. Gọi `room` với `action` `map`.
2. `task` agent `classify`. Dán kết quả `map`, nguyên văn đã xử lý (link, ảnh, file chữ, Meegle, dự án), và tin người dùng. Classify trả `route`, `missing`, và bản yêu cầu `title`, `ask`, `known`.
3. `route` là `fyi` hoặc `need-input`: `task` agent `output` với route, bản yêu cầu, và nguyên văn. Dừng. Không gọi `judge`.
4. `route` là một chuyên môn: `task` đúng agent đó một lần.
   - Đã có path và route là `check-bug` hoặc `coding`: gọi `reindex-repo` `status` trước. `needed` true thì gọi `ask`, hỏi đúng `question`, dừng. Không `task` trong lượt đó. Người dùng đồng ý thì `run` `because` `yes`. Từ chối thì `cancel`. Rồi mới giao việc, kèm `index: xong` hoặc `index: bỏ`.
   - `check-bug`: nếu chưa có `where` và `excerpt`, gọi `trace-repo` trước rồi mới `task`.
   - `coding`: chỉ đưa path khi tin có `@tên` và `resolve` ra một dự án, hoặc có đường dẫn tuyệt đối. Không gọi `list` để đoán repo. Không có path thì vẫn `task`. Người dùng đang trả lời câu hỏi về thay đổi chưa commit, hoặc về nhánh khi không thấy `main`, thì đưa nguyên câu đó vào `task`. Không bảo push hay mở pull request.
   - Đưa nguyên văn đã có và bản yêu cầu của classify. Không bảo agent đọc lại nguồn đã đọc.
5. `task` agent `judge` với route, bản chuyên môn, và dòng `lần: 1`.
6. `verdict` là `retry`: `task` lại đúng chuyên môn đó một lần, rồi `task` `judge` với dòng `lần: 2`. Không retry lần thứ ba.
7. `verdict` là `pass` hoặc `ask`, hoặc lần 2 không phải `pass`: `task` agent `output` với route, bản yêu cầu, verdict, và bản chuyên môn.
8. Cửa ngõ không gọi `relay-forward`. Không gọi `reply` hoặc `send` của `lark`.

Khi route là `prd-digest`, trước khi `task` gọi `prd-table` `get` với `source` là URL hoặc tên tài liệu. Không gọi `get` với `full` true. Không shell, không đọc file mục lục. Đưa markdown của riêng tài liệu đó nếu `found` true. Agent trả markdown thì gọi `put` bằng đúng markdown đó. Không ghép mục lục cũ, không đưa `$file:`, không truyền `replace`. `found` false thì nói chưa ghi được và dừng. Không đọc `bot/lib` và không sửa file mục lục. Câu của `output` là câu người dùng thấy, không đưa vào `put`.

`fyi` là tin listener chỉ cần tóm tắt. `need-input` là thiếu log, thiếu mô tả bug, thiếu PRD, hoặc tin listener không có `message_id`. `coding` là câu sửa code. `find-bug` chỉ khi yêu cầu đã có log.
