---
cron: "0 1 * * 1-5"
---

Đây là lần chạy sáng các ngày trong tuần, 08:00 giờ Việt Nam.

Gọi `prd-table` với action `get`. Nếu chưa có bảng, dừng và nói rằng chưa có PRD để cập nhật. Nếu bảng có URL nguồn, đọc từng URL: host Lark hoặc Feishu thì gọi `read-lark` với `includeImages` false, URL khác thì gọi `read-link`. Nếu `read-lark` trả `needsLogin`, dừng và nói rằng lịch này không đăng nhập hộ được. Khi mọi URL đọc được, giao `prd-digest` để lập lại bảng và ghi phần thay đổi. Sau đó gọi `prd-table` với action `put` và toàn bộ markdown mới. Không bịa yêu cầu khi link không đọc được.
