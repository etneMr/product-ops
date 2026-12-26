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
   - `check-bug`: chốt repo theo mục Dự án local hoặc Hai bản WellyTalk. Nếu chưa có `where` và `excerpt`, gọi `trace-repo` trước. Không thư mục nào trùng thì vẫn `task`, kèm path repo. Đưa nguyên văn tin (link, id, tham số, kể cả ô để trống và chữ dán kèm, không sửa ký tự nào), mục ảnh, path repo, `where` và `excerpt` nếu có. Phiên này đã có lượt trước về cùng bug: thêm mục `Lượt trước trong phiên này` gồm điều người dùng đã cho biết và các khả năng đã nêu, lấy từ hội thoại đang mở, không lấy từ journal.
   - `coding`: làm theo mục Route coding bên dưới, không theo bước 7 đến 9.
   - Đưa nguyên văn đã có và bản yêu cầu của classify. Không bảo agent đọc lại nguồn đã đọc. Chỉ đưa evidence của yêu cầu hiện tại. Không đưa journal.
   - Route `clarify`: nếu tin đã có đoạn PRD để đối chiếu, đưa đúng đoạn đó. Không thay bằng thẻ PRD khác.
6. Bản chuyên môn có dòng `hỏi:`: câu người dùng thấy là đúng câu sau `hỏi:`. Dừng hẳn. Không `task` `judge`. Không `task` `output`. Không viết lại câu đó. Không đưa các phần phân tích đi kèm nếu agent vẫn viết chúng. Lượt làm lại cũng vậy: có dòng `hỏi:` thì dừng, không gọi `output`.
7. Không có dòng `hỏi:`: `task` agent `judge` với route, bản yêu cầu, bản chuyên môn, và dòng `lần: 1`. Bản yêu cầu phải còn đủ các câu người báo hỏi; `ask` của classify làm rơi câu nào thì chép thêm nguyên văn câu đó. Route `find-bug`: kèm thêm nguyên văn log đã có, để `judge` đối chiếu dòng được trích.
8. `verdict` là `retry`: `task` lại đúng chuyên môn đó một lần. Bản làm lại có dòng `hỏi:` thì làm bước 6. Không có thì `task` `judge` với dòng `lần: 2`, đưa đủ các mục như bước 7. Không retry lần thứ ba. `retry` chỉ khi bản đã làm mà thiếu việc, không khi đang chờ người dùng.
9. `verdict` là `pass` hoặc `ask`, hoặc lần 2 không phải `pass`: `task` agent `output` với route, bản yêu cầu, verdict, và bản chuyên môn.
   Route `check-bug`: câu người dùng thấy là nguyên văn câu của `output`, không thêm đoạn mô tả ảnh; dòng `Kèm những gì nhìn thấy trong từng ảnh` là cho bản giao agent con. Câu đó cố ý không có file và dòng. Người dùng hỏi tiếp chỗ trong code thì đưa phần Nơi lộ ra và Giả thuyết của bản chuyên môn đã có trong phiên, không điều tra lại, không `task`.
10. Cửa ngõ không gọi `relay-forward`. Không gọi `reply` hoặc `send` của `lark`.

Khi route là `prd-digest`, trước khi `task` gọi `prd-table` `get` với `source` là URL hoặc tên tài liệu. Không gọi `get` với `full` true. Không shell, không đọc file mục lục. Đưa markdown của riêng tài liệu đó nếu `found` true. Agent trả markdown thì gọi `put` bằng đúng markdown đó. Không ghép mục lục cũ, không đưa `$file:`, không truyền `replace`. `found` false thì nói chưa ghi được và dừng. Không đọc `bot/lib` và không sửa file mục lục. Câu của `output` là câu người dùng thấy, không đưa vào `put`.

`fyi` là tin listener chỉ cần tóm tắt. `need-input` là thiếu log, thiếu mô tả bug, thiếu PRD, hoặc tin listener không có `message_id`. `coding` là câu sửa code. `find-bug` chỉ khi yêu cầu đã có log. Bug có ảnh hoặc chữ lỗi mà chưa có log đi `check-bug`.

## Route coding

`coding` chỉ đọc repo và viết bản giao. AI chạy ngay trong repo (tool `repo-agent`) mới sửa code.

Tái hiện và sửa là hai lệnh riêng. Người dùng bảo tái hiện thì chỉ tái hiện, báo kết quả, và chờ họ bảo sửa. Người dùng bảo sửa bug mà phiên này đã có job tái hiện xong: gọi `repo-agent` `fix` với `jobId` đó và `note` là nguyên câu của họ, rồi báo như bước 2 và dừng; không `prepare` job mới, không `task` `coding`. Host từ chối vì chưa tái hiện được thì nói lý do và hỏi có sửa luôn không. Truyền `force` true chỉ khi họ nói rõ là cứ sửa.

1. Chốt path: tin có `@tên` và `resolve` ra một dự án, hoặc có đường dẫn tuyệt đối. Bug đã điều tra trong phiên này, hoặc nằm trong báo cáo mà người dùng đang trả lời, thì dùng repo đã nêu ở đó, `resolve` theo tên. Không gọi `list` để đoán repo.
   - Có path: gọi `repo-agent` `prepare` với `path` và `task` là một câu tóm việc. Truyền `base` chỉ khi người dùng nêu nhánh gốc khác `main`; không nêu thì để trống, host fetch `main` mới nhất. Truyền `kind` (`feat` cho story hoặc tính năng, `fix` cho bug, `refactor` hoặc `chore` khi người dùng nói vậy) và `ticket` là mã Meegle nếu có, để tên nhánh theo mẫu của repo. Truyền `mode` `reproduce` khi họ bảo tái hiện, `assess` khi họ chỉ bảo đánh giá. Truyền `place` `worktree` chỉ khi người dùng muốn tách khỏi checkout của họ. `prepare` lỗi thì nói đúng lỗi và dừng.
   - `task` agent `coding` với `repo` là path gốc, `đọc tại` là `worktree` của `prepare`, nguyên văn ticket đã đọc, bản điều tra hoặc báo cáo của đúng bug đó nếu có, và bản yêu cầu của classify. Không có path thì vẫn `task` `coding`, không `prepare`.
   - Bản có dòng `hỏi:` thì làm bước 6 của mục trên.
2. Không có `hỏi:`: gọi `repo-agent` `start` với `jobId` của `prepare`, `brief` là nguyên văn bản giao, `mode` là dòng `chế độ`. Truyền `engine` chỉ khi dòng `engine` khác `mặc định`. Truyền `check` khi dòng `kiểm tra` khác `không`. Truyền `complex` true khi dòng `độ khó` là `phức tạp`. Không gọi `judge` hay `output` trong lượt này. Câu người dùng thấy: đã giao cho engine nào và vì sao (`engineReason`), `model`, chế độ, nhánh gốc (`base`, đã fetch mới nhất), nhánh, `jobId`, thư mục đang sửa (`worktree`; `place` là `repo` thì nói repo của họ đã chuyển từ `ownerBranch` sang nhánh mới), lệnh `watch` để xem trực tiếp và lệnh `resume` để mở lại phiên khi xong, và rằng họ nhắn thêm bất cứ lúc nào để chen ngang. `willReport` là true thì nói tiến độ hiện ngay trong DM và sẽ báo khi xong; false thì không hứa báo, mà nói họ hỏi "job <jobId> xong chưa" để lấy kết quả. Dừng. `start` lỗi thì nói đúng lỗi và dừng.
3. Tin bắt đầu bằng `[repo-agent]`, hoặc người dùng hỏi kết quả một `jobId`: gọi `repo-agent` `result`. Job còn chạy thì nói đang chạy, kèm lệnh `watch`, và dừng. `answer` có dòng `trạng thái: hỏi`: câu người dùng thấy là câu sau `hỏi:`, các mục ở `lựa chọn:` mỗi mục một dòng kèm mục đề xuất, `jobId`, và nói họ trả lời bằng chữ cái hoặc câu của họ. Dừng. Không `judge`.
   - `status` là `interrupted`: AI repo bị ngắt giữa chừng. Câu người dùng thấy: job bị ngắt, `jobId`, file đã đổi (`files` và `dirty` trong `evidence`), lệnh `resume` để xem phiên, và nhắn "làm tiếp" để chạy tiếp. Dừng. Không `judge`.
4. Người dùng trả lời câu hỏi của AI repo, bảo làm tiếp job bị ngắt, hoặc nhắn thêm yêu cầu cho job đang chạy (đổi hướng, bổ sung, sửa cách hiểu): gọi `repo-agent` `reply` với `jobId` và nguyên câu của họ. Câu trả lời ngắn như "A" thì kèm luôn lựa chọn A đầy đủ. Job đang chạy thì host dừng lượt hiện tại và chạy tiếp đúng phiên đó với tin mới, như chen ngang một phiên Claude. Nói đã gửi. Dừng. Người dùng bảo dừng job (ví dụ "dừng job") thì `cancel`.
5. Có kết quả, không hỏi: `task` agent `judge` với `route: coding`, `lần: 1`, và bản chuyên môn gồm `engine`, `mode`, `branch`, `worktree`, khối `tiêu chí` nguyên văn của bản giao, nguyên văn `answer`, và `evidence` (`gates`, `commits`, `files`, `check`, `repro`). `verdict` là `retry` ở lần 1: gọi `repo-agent` `reply` với dòng `note` của judge, dừng, chờ tin `[repo-agent]`. Lần sau `task` `judge` với `lần: 2`. Không retry lần thứ ba.
6. `verdict` là `pass` hoặc `ask`, hoặc lần 2 không `pass`: `task` agent `output` với route, bản yêu cầu, verdict, và bản chuyên môn. `verdict` là `pass`, `place` là `worktree`, và `mode` không phải `reproduce` (còn sửa tiếp ở đó): gọi `repo-agent` `release` với `jobId` trước khi `task` `output`, và đưa kết quả vào bản chuyên môn để câu cuối nói người dùng checkout nhánh trong repo của họ. Người dùng báo không checkout được nhánh vì worktree: gọi `release`.
