---
description: Đọc tin nhắn Lark, trả lời một tin, hoặc đọc tài liệu Lark hay Feishu bằng lark-cli. Cửa ngõ gọi document. chats, messages, reply và send chỉ khi agent prd-digest đang chạy.
---

# Lark CLI

Gọi tool `lark`. Mọi lệnh chạy với danh tính user đã `lark-cli auth login`. Tool không tự nhận tin mới. Muốn xem tin vừa tới thì gọi `messages`.

## Đăng nhập

Gọi `status` trước khi đọc hoặc gửi, nếu chưa biết máy đã đăng nhập chưa. `needsSetup` hoặc `needsLogin` thì dừng và đưa đúng câu trong `error`. Không tự chạy lệnh cài hay đăng nhập.

## Đọc tin

1. Biết tên nhóm thì gọi `chats` với `query`, lấy `chatId` dạng `oc_`.
2. Muốn 20 tin mới nhất của một cuộc chat thì gọi `messages` với `chatId` hoặc `userId`, không truyền `query`.
3. Muốn tìm theo từ khóa thì gọi `messages` với `query`. Có khoảng thời gian thì thêm `start` và `end` dạng `YYYY-MM-DD` hoặc ISO 8601 có offset.
4. Trả lời người dùng bằng nội dung tin, người gửi, và thời điểm. Giữ `messageId` khi họ muốn trả lời.

## Trả lời và gửi

Chỉ gọi `reply` hoặc `send` khi người dùng bảo trả lời hoặc gửi. `reply` cần `messageId` và `text`. `thread` true khi họ muốn trả lời trong thread. `send` cần một `chatId` hoặc một `userId`, cộng `text`. Host hỏi duyệt trước khi gửi. Không gửi lại nếu kết quả đã `ok`.

## Đọc tài liệu

Gọi `document` với URL `https` của `larksuite.com` hoặc `feishu.cn`, hoặc token tài liệu. Có từ khóa thì truyền `keyword`. URL `https://project.larksuite.com/` là Meegle: không gọi tool này. Tin đã kèm nguyên văn thì không gọi `document`.
