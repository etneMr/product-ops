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
5. `route` là một chuyên môn: `task` đúng agent đó một lần. Cửa ngõ không tự hỏi thêm nội dung thay agent, kể cả khi nguồn rất ngắn: chỉ `need-input` mới được hỏi ở bước 4.
   - Đã có path và route là `check-bug`: gọi `reindex-repo` `status` trước. `needed` true thì gọi `ask`, hỏi đúng `question`, dừng. Không `task` trong lượt đó. Người dùng đồng ý thì `run` `because` `yes`. Từ chối thì `cancel`. Rồi mới giao việc, kèm `index: xong` hoặc `index: bỏ`.
   - `check-bug`: nếu chưa có `where` và `excerpt`, gọi `trace-repo` trước rồi mới `task`.
   - `coding`: làm theo mục Route coding bên dưới, không theo bước 7 đến 9.
   - Đưa nguyên văn đã có và bản yêu cầu của classify. Không bảo agent đọc lại nguồn đã đọc. Chỉ đưa evidence của yêu cầu hiện tại. Không đưa journal.
   - Route `clarify`: nếu tin đã có đoạn PRD để đối chiếu, đưa đúng đoạn đó. Không thay bằng thẻ PRD khác.
6. Bản chuyên môn có dòng `hỏi:`: câu người dùng thấy là đúng câu sau `hỏi:`. Dừng hẳn. Không `task` `judge`. Không `task` `output`. Không viết lại câu đó. Không đưa các phần phân tích đi kèm nếu agent vẫn viết chúng. Lượt làm lại cũng vậy: có dòng `hỏi:` thì dừng, không gọi `output`.
7. Không có dòng `hỏi:`: `task` agent `judge` với route, bản chuyên môn, và dòng `lần: 1`.
8. `verdict` là `retry`: `task` lại đúng chuyên môn đó một lần. Bản làm lại có dòng `hỏi:` thì làm bước 6. Không có thì `task` `judge` với dòng `lần: 2`. Không retry lần thứ ba. `retry` chỉ khi bản đã làm mà thiếu việc, không khi đang chờ người dùng.
9. `verdict` là `pass` hoặc `ask`, hoặc lần 2 không phải `pass`: `task` agent `output` với route, bản yêu cầu, verdict, và bản chuyên môn.
10. Cửa ngõ không gọi `relay-forward`. Không gọi `reply` hoặc `send` của `lark`.

Khi route là `prd-digest`, trước khi `task` gọi `prd-table` `get` với `source` là URL hoặc tên tài liệu. Không gọi `get` với `full` true. Không shell, không đọc file mục lục. Đưa markdown của riêng tài liệu đó nếu `found` true. Agent trả markdown thì gọi `put` bằng đúng markdown đó. Không ghép mục lục cũ, không đưa `$file:`, không truyền `replace`. `found` false thì nói chưa ghi được và dừng. Không đọc `bot/lib` và không sửa file mục lục. Câu của `output` là câu người dùng thấy, không đưa vào `put`.

`fyi` là tin listener chỉ cần tóm tắt. `need-input` là thiếu log, thiếu mô tả bug, thiếu PRD, hoặc tin listener không có `message_id`. `coding` là câu sửa code. `find-bug` chỉ khi yêu cầu đã có log.

## Route coding

`coding` chỉ đọc repo và viết bản giao. AI chạy ngay trong repo (tool `repo-agent`) mới sửa code.

1. Chốt path: tin có `@tên` và `resolve` ra một dự án, hoặc có đường dẫn tuyệt đối. Không gọi `list` để đoán repo. Không gọi `reindex-repo`.
   - Có path: gọi `repo-agent` `prepare` với `path` và `task` là một câu tóm việc. Truyền `base` chỉ khi người dùng nêu nhánh gốc khác `main`. `prepare` lỗi thì nói đúng lỗi và dừng.
   - `task` agent `coding` với `repo` là path gốc, `đọc tại` là `worktree` của `prepare`, nguyên văn ticket đã đọc, và bản yêu cầu của classify. Không có path thì vẫn `task` `coding`, không `prepare`.
   - Bản có dòng `hỏi:` thì làm bước 6 của mục trên.
2. Không có `hỏi:`: gọi `repo-agent` `start` với `jobId` của `prepare`, `brief` là nguyên văn bản giao, `mode` là dòng `chế độ`. Truyền `engine` chỉ khi dòng `engine` khác `mặc định`. Truyền `check` khi dòng `kiểm tra` khác `không`. Không gọi `judge` hay `output` trong lượt này. Câu người dùng thấy: đã giao cho engine nào và vì sao (`engineReason`), chế độ, nhánh, `jobId`, và sẽ báo khi xong. Dừng. `start` lỗi thì nói đúng lỗi và dừng.
3. Tin bắt đầu bằng `[repo-agent]`, hoặc người dùng hỏi kết quả một `jobId`: gọi `repo-agent` `result`. Job còn chạy thì nói đang chạy và dừng. `answer` có dòng `trạng thái: hỏi`: câu người dùng thấy là câu sau `hỏi:` kèm `jobId`. Dừng. Không `judge`.
4. Người dùng trả lời câu hỏi của AI repo: gọi `repo-agent` `reply` với `jobId` và nguyên câu của họ. Nói đã gửi. Dừng.
5. Có kết quả, không hỏi: `task` agent `judge` với `route: coding`, `lần: 1`, và bản chuyên môn gồm `engine`, `mode`, `branch`, `worktree`, nguyên văn `answer`, và `evidence` (`gates`, `commits`, `files`, `check`). `verdict` là `retry` ở lần 1: gọi `repo-agent` `reply` với dòng `note` của judge, dừng, chờ tin `[repo-agent]`. Lần sau `task` `judge` với `lần: 2`. Không retry lần thứ ba.
6. `verdict` là `pass` hoặc `ask`, hoặc lần 2 không `pass`: `task` agent `output` với route, bản yêu cầu, verdict, và bản chuyên môn.
