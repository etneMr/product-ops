---
description: Đọc tin nhắn Lark, hoặc đọc tài liệu Lark hay Feishu bằng lark-cli. Cửa ngõ gọi document. chats và messages chỉ khi agent prd-digest đang chạy.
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

Không gọi `reply` hoặc `send`: host từ chối gửi cho người khác qua tool này. Bản giao bảo gửi tin thì trả lời rằng cửa ngõ phải gọi `send-message`.

## Đọc tài liệu

Gọi `document` với URL `https` của `larksuite.com` hoặc `feishu.cn`, hoặc token tài liệu. Có từ khóa thì truyền `keyword`. URL `https://project.larksuite.com/` là Meegle: không gọi tool này. Tin đã kèm nguyên văn thì không gọi `document`.
