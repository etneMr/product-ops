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
   - `check-bug`: nếu chưa có `where` và `excerpt`, gọi `trace-repo` trước rồi mới `task`.
   - Đưa nguyên văn đã có và bản yêu cầu của classify. Không bảo agent đọc lại nguồn đã đọc.
5. `task` agent `judge` với route, bản chuyên môn, và dòng `lần: 1`.
6. `verdict` là `retry`: `task` lại đúng chuyên môn đó một lần, rồi `task` `judge` với dòng `lần: 2`. Không retry lần thứ ba.
7. `verdict` là `pass` hoặc `ask`, hoặc lần 2 không phải `pass`: `task` agent `output` với route, bản yêu cầu, verdict, và bản chuyên môn.
8. Cửa ngõ không gọi `relay-forward`. Không gọi `reply` hoặc `send` của `lark`.

Khi route là `prd-digest` và agent đó trả markdown mục lục, gọi `prd-table` `put` bằng markdown của `prd-digest`. Câu của `output` là câu người dùng thấy, không đưa vào `put`.

`fyi` là tin listener chỉ cần tóm tắt. `need-input` là thiếu log, thiếu mô tả bug, thiếu PRD, hoặc tin listener không có `message_id`. `coding` là câu sửa code. `find-bug` chỉ khi yêu cầu đã có log.
