---
cron: "0 1 * * 1-5"
---

Đây là lần chạy sáng các ngày trong tuần, 08:00 giờ Việt Nam.

Gọi `prd-table` với action `get` và `full` true. Nếu chưa có mục lục, dừng và nói rằng chưa có PRD để cập nhật. Nếu mục lục có URL nguồn, đọc từng URL: URL bắt đầu bằng `https://project.larksuite.com/` thì gọi `get_workitem_brief` với nguyên `url`. Lỗi hoặc rỗng thì bỏ URL đó và nói Meegle không trả nội dung. Host Lark hoặc Feishu khác thì gọi `lark` với `action` `document` và `doc` là URL đó. URL khác thì gọi `read-link`. Nếu `lark` trả `needsLogin` hoặc `needsSetup`, dừng và đưa câu trong `error`. Khi mọi URL tài liệu đọc được, giao `prd-digest` để lập lại mục lục theo skill `prd-outline`. Sau đó gọi `prd-table` với action `put` và toàn bộ markdown mới. Host ghi phần thay đổi. Không bịa yêu cầu khi link không đọc được.
