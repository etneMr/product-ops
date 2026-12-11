---
name: ui-pixel
description: >-
  Phong cách UI sáng, nét pixel của product-ops. Dùng khi sửa hoặc thêm
  giao diện, Vue, Tailwind, sidebar, avatar bot, theme, Phòng, Hội thoại,
  PRD, Token, Relay.
---

# UI pixel của product-ops

Giao diện sáng. Khung điều khiển theo nét pixel. Chữ nội dung dài vẫn dễ đọc. Avatar bot là robot pixel.

## Chữ và khung

- Nội dung dài (hội thoại, markdown PRD, bảng token, log relay) dùng Inter.
- Badge ASCII như `N new` dùng Silkscreen.
- Silkscreen không có ă, ơ, ư, đ. Nhãn tiếng Việt dùng Inter, kẻo một từ bị lẫn hai font. Khung pixel nằm ở góc vuông, viền 1px, không bóng, avatar và icon.
- Icon vẽ trên lưới pixel, `shape-rendering: crispEdges`.
- Nền app `#F4F5F7`. Sidebar và popover `#FFFFFF`. Viền `1px solid #E6E7EB`.
- Chữ `#16181D`. Chữ phụ `#6B7280`.
- Màu nhấn tím `#6D4AFF`, nền nhấn `#F3F0FF`. Nút chính nền tím, chữ trắng.
- Đang chạy: chấm `#16A34A`.
- Góc khung, nút, badge, ô nhập: vuông. Không bóng, không blur.
- Hàng đang chọn: nền `#F3F4F6`.
- Nút, thẻ bấm, tab, summary: con trỏ pointer. Hover đổi nền `#F3F0FF` hoặc viền `#C4B5FD`. Nút chính hover `#5B3DE6`. Nút tắt: cursor not-allowed, mờ. Bấm xuống 1px.

## Avatar bot

- Chân dung nửa người, nhìn thẳng. Mặt tối, mắt sáng. Mỗi bot một dáng riêng, không dùng chung một khuôn.
- File `web/src/assets/bots/<id>.svg`, lưới 16×16, `shape-rendering: crispEdges`, phóng bằng `image-rendering: pixelated`.
- Ô bo 8px, nền là màu đậm của bot, sprite kín ô.
- Bot mới phải có sprite mới. Không dùng chữ cái đầu làm avatar.

## Sidebar

- Nền trắng, rộng khoảng 280px.
- Trên cùng: nút hội thoại mới.
- Nhóm **Cá nhân**: một dòng “Cá nhân” cho đến khi có agent cá nhân riêng. Chấm tím trên dòng này là ẩn khỏi sidebar.
- Nhóm **Tech**: bot product-ops đang có. Bot mới (có trên đĩa, chưa Show/Hide) hiện badge `N new` và popover Show / Hide / Show all / Hide all.
- Hàng bot chỉ có chấm đang chạy. Không badge số chưa đọc, không badge `@`.
- Bấm một bot Tech mở trang quản lý `/agent/<id>`: hồ sơ đầy đủ và ghi chú. Không mở Phòng.
- Bấm agent trên sơ đồ Phòng mở panel: hồ sơ gọn (làm gì, chạy gì, đầu vào, đầu ra) và trace log.
- Cuối sidebar: hội thoại gần đây, một dòng, cắt chữ. Hover hiện đủ title. Chấm xanh là đang chạy. Ô vàng là chờ xác nhận. Trang Hội thoại không lặp danh sách này.
- Rồi điều hướng Phòng, Hội thoại, PRD, Token, Relay.
- Ẩn/hiện và thứ tự lưu trên máy này (một user).

## Khi sửa UI

Giữ chức năng các màn Phòng, Hội thoại, PRD, Token, Relay. Đổi theme theo các mục trên, không đổi prompt hay tool của agent.
