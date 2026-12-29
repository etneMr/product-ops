# Candidate: kết luận của owner (đáp án)

Nhóm candidate: `oc_49e1caa66324d8c6409364da78a3110c`. Chạy:

    npm run candidate -- --chat oc_49e1caa66324d8c6409364da78a3110c --expect-file cases/candidate/expected.md

Mỗi case là một heading `## om_xxx — mô tả ngắn`, gắn đúng tin forward đó trong nhóm (không phụ thuộc thứ tự).
Case không forward vào nhóm dùng `## om_local_<tên>` và có dòng `Tin gốc:`. Pipeline chỉ thấy đúng đoạn text đó
(không ảnh, không file, không thread). Ngoài `Tin gốc`, pipeline không bao giờ thấy phần nào của file này.
Các dòng: `Loại`, `Repo`, `PRD`, `Kết luận` (bắt buộc), `Hành động`, `Cách tìm`.

## om_x100b7d021ebae8a0fe9d3d435ea4db2 — HL8 cid 3036 "ranswin" đóng chat · log Grafana, đúng thiết kế
Loại: đúng thiết kế
Repo: không có
PRD: không có
Kết luận: Chat cid 3036 do agent ID 1980, người đang được gán chat, đóng lúc 16:51 ngày 12-14 (GMT+8). Dòng thông báo đóng chat hiện tên hiển thị của tài khoản đó trên website này, nên "ranswin" chính là tên đang đặt cho agent 1980.
Hành động: hướng dẫn khách (hỏi khách lúc đó agent nào đang xử lý chat này, tài khoản đó mang tên ranswin)
Cách tìm: Soi log Grafana → Kết luận

## om_x100b7d021f9440a8fe5ed1846f12ce2 — Nguyệt Cầm đóng 2 chat cùng lúc · log + source FE workbench, bug
Loại: bug
Repo: wellytalk-monorepo
PRD: không có
Kết luận: Log ghi 2 request đóng chat riêng biệt, cách nhau 0.35s: nguyenth89 trước, bonyeu sau. Khi đóng chat bằng nút X ở trên cùng, workbench nhảy sang chat kế tiếp trong lúc popup xác nhận còn đang mờ dần, nên chỉ cần click hoặc Enter thêm một lần là chat kế tiếp cũng bị đóng.
Hành động: cần sửa
Cách tìm: Đọc Grafana → Xác định đúng lỗi → Kiểm tra source FE → Tìm điểm gây bug → Kết luận

## om_x100b7d0219d454b0fe79193c9f8b020 — mũi tên cuộn xuống không ẩn khi mở bàn phím · video + source FE visitor, bug
Loại: bug
Repo: wellytalk-monorepo
PRD: không có
Kết luận: Khi bàn phím đang mở và danh sách tin nhắn đã cuộn xuống cuối, nút mũi tên cuộn xuống vẫn không tự ẩn. Vì đã ở cuối rồi nên bấm vào nó không có tác dụng gì.
Hành động: cần sửa
Cách tìm: Xem video, đoán là bug FE → Lọc repo có khả năng liên quan → In-app embed thuộc trang visitor → Đọc source visitor → Tìm hook gây bug → Kết luận

## om_local_draft_switch — mất text đang soạn khi chuyển hội thoại · đúng thiết kế theo PRD
Tin gốc: In the new version, if you type a message but don't send it, the text will disappear when you switch to another chat window and come back. This needs to be fixed.
Loại: đúng thiết kế
Repo: wellytalk-monorepo
PRD: PRD tái cấu trúc (chỉ yêu cầu giữ nháp khi chuyển giữa Note và Message)
Kết luận: Text chưa gửi bị xóa khi chuyển sang hội thoại khác rồi quay lại; chỉ chuyển tab trình duyệt thì không mất. Bản mới hiện không lưu nháp theo hội thoại, đúng thiết kế: PRD tái cấu trúc chỉ quy định giữ nháp khi chuyển giữa Note và Message. Bản cũ 2.10.9 có tự lưu nháp khi chuyển hội thoại.
Hành động: (suy ra) báo PM: muốn giữ nháp như 2.10.9 thì phải bổ sung yêu cầu vào PRD
Cách tìm: Đọc tin: hành vi composer, không có cid/log → Không cần Grafana → Đọc PRD tái cấu trúc phần giữ nháp: chỉ có chuyển Note ↔ Message → Kiểm tra source FE workbench: composer mount theo hội thoại (`ConversationPanel.tsx` key `composer-${conversationId}`), nháp chỉ được stash khi đổi Note/Message (`ChatComposer.tsx` quanh dòng 303), không lưu theo hội thoại → Đối chiếu bản cũ 2.10.9 có tự lưu nháp → Kết luận đúng thiết kế, khác bản cũ

## om_local_assign_blank — sau khi hệ thống gán chat, agent không thấy tin khách và ô trả lời · cid 2130816563169955840 · bug FE
Tin gốc: The customer reported that sometimes, after the system assigns a chat to an agent, the visitor's messages and the reply box don't show up. The agent has to refresh the page before they can reply. This can delay replies. please look into it and fix the issue? 会话ID：2130816563169955840
Loại: bug
Repo: wellytalk-monorepo
PRD: không có
Kết luận: Nguyên nhân là race, không phải lỗi mạng: sự kiện assign hoặc tin chào đến đúng lúc agent đang mở chat, handler của nó bỏ detail đã lưu thay vì merge/refresh (route mirror bị trễ). Query detail đã ở trạng thái "loaded" (staleTime: Infinity) nên không bao giờ refetch: header trống, ô trả lời bị khóa cho tới khi reload. Retry trong MR hiện tại không xử lý được ca này.
Hành động: cần sửa (retry trong MR hiện tại chưa đủ)
Cách tìm: Đọc tin, lấy cid 2130816563169955840 → Kiểm tra source BE (sự kiện assign, tin chào) và source FE workbench (handler realtime nhóm reassign gọi `clearDetail` khi route mirror chưa kịp cập nhật; query detail `staleTime: Infinity` không refetch) → Đưa ra giả thuyết race → Chạy reproduce thật để chứng minh giả thuyết → Kết luận

## om_local_widget_access_denied — widget báo Access denied, getAuth 401 · cid 3446 · lỗi cấu hình link phía khách
Tin gốc: Could you please check what’s causing this issue? [ảnh: trang widget "Access denied", debug Operation getAuth, Endpoint https://apisix-gateway.wellytalk.com/cs/v1/visitor/get-site-token, HTTP status 401, 2026-12-19 15:31:04 UTC+08:00] cid=3446 https://widget.wellytalk.com/MDFhMjViNzEtYTgwOC03NmI0LTk1NmUtYmNiMmI5MzNkOWY0fGNiNzFhZDcyMDIzZTNkMmM0NzE0MmU2ZmM1ZDBiZDA3OTBlMDhmMmY0ZWIyODVjMGJmNWYxZTBiOGRiYjQ2Nzg= user_id= ' ' & user_name = ' '
Loại: lỗi cấu hình phía khách
Repo: wellytalk-monorepo
PRD: không có
Kết luận: Khách dán nguyên đoạn mẫu `user_id= ' ' & user_name = ' '` ngay sau link, rồi site của họ nối thêm `?user_id=...&user_name=...` thật phía sau, nên hệ thống không đọc được link (hash trên đường dẫn hỏng) và trả Access denied. Dạng đúng: https://widget.wellytalk.com/<hash>?user_id=USERID&user_name=USERNAME. Visitor còn gặp lại hôm nay 14:28–14:30 (GMT+8), các lần mở sau đó đã đúng dạng. Bản mới chưa dùng user_id / user_name trên link: link đúng chỉ hết Access denied, form trước chat không tự điền và agent vẫn thấy visitor #xxxx. Chỉ thành viên TCG (authKey + merchantCode) được điền tên.
Hành động: nhờ khách bỏ đoạn mẫu, dùng đúng dạng link; không sửa code
Cách tìm: Soi link khách đưa, thấy đoạn mẫu `user_id= ' ' & user_name = ' '` dán ngay sau hash → giải mã hash ra mã site 01a25b71-a808-76b4-956e-bcb2b933d9f4 → Kiểm tra source FE widget (`UrlParameterParser` lấy hash từ đường dẫn, user_id/user_name từ query; tên chỉ lấy từ `tcgInfo`) và BE get-site-token (401 khi hash sai) → Giả thuyết link hỏng → Tra log cs-visitor-rpc theo mã site để thấy các lần lỗi và lần mở đúng dạng → Kết luận

## om_local_search_by_name — không thấy chat đã kết thúc trong All records · đúng thiết kế (Giáp trả lời trong nhóm 2026-12-29)
Tin gốc: from tim: 请检查一下，为什么某些已结束的对话或已离开玩家的对话，在“所有记录”中无法显示或搜索 用户名：Raymond 对话ID：2137772952452812800 [ảnh 1: workbench, All active, chat của Raymond, trạng thái Open, Conversation ID 2137772952452812800, giờ trên ảnh 12:51 PM UTC+08:00 ngày 2026-12-29] [ảnh 2: workbench, All records, ô tìm gõ "Raymond", danh sách "No data"]
Loại: đúng thiết kế
Repo: wellytalk-monorepo
PRD: không có
Kết luận: Hội thoại này không mất. Ô tìm của All records không tìm theo tên khách nên gõ "Raymond" ra No data; dán thẳng mã hội thoại vào ô tìm rồi Enter là thấy. Tìm theo tên khách đang được làm, còn đang test.
Hành động: hướng dẫn người báo dán mã hội thoại vào ô tìm; không sửa code
Cách tìm: Xem ảnh, thấy người báo gõ tên khách vào ô tìm → Kiểm tra source FE và BE của ô tìm All records: chỉ tìm nội dung tin nhắn hoặc mã hội thoại → Kết luận
