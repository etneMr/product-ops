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
- Nút, nhãn, badge, tiêu đề sidebar dùng font pixel Silkscreen.
- Icon vẽ trên lưới pixel, `shape-rendering: crispEdges`.
- Nền app `#F4F5F7`. Sidebar và popover `#FFFFFF`. Viền `1px solid #E6E7EB`.
- Chữ `#16181D`. Chữ phụ `#6B7280`.
- Màu nhấn tím `#6D4AFF`, nền nhấn `#F3F0FF`. Nút chính nền tím, chữ trắng.
- Đang chạy: chấm `#16A34A`.
- Góc khung, nút, badge, ô nhập: vuông. Không bóng, không blur.
- Hàng đang chọn: nền `#F3F4F6`.

## Avatar bot

- Mỗi bot một sprite robot pixel, nhìn thẳng, mắt đơn giản, cùng kiểu robot trong bản ghi sidebar agent.
- File `web/src/assets/bots/<id>.svg`, lưới 24×24, phóng to bằng `image-rendering: pixelated`.
- Đặt trong ô vuông bo 4px. Mỗi bot một màu nền riêng.
- Bot mới phải có sprite mới. Không dùng chữ cái đầu làm avatar.

## Sidebar

- Nền trắng, rộng khoảng 280px.
- Trên cùng: nút hội thoại mới.
- Nhóm **Cá nhân**: một dòng “Cá nhân” cho đến khi có agent cá nhân riêng. Chấm tím trên dòng này là ẩn khỏi sidebar.
- Nhóm **Tech**: bot product-ops đang có. Bot mới (có trên đĩa, chưa Show/Hide) hiện badge `N new` và popover Show / Hide / Show all / Hide all.
- Hàng bot chỉ có chấm đang chạy. Không badge số chưa đọc, không badge `@`.
- Cuối sidebar: hội thoại gần đây, rồi điều hướng Phòng, Hội thoại, PRD, Token, Relay.
- Ẩn/hiện và thứ tự lưu trên máy này (một user).

## Khi sửa UI

Giữ chức năng các màn Phòng, Hội thoại, PRD, Token, Relay. Đổi theme theo các mục trên, không đổi prompt hay tool của agent.
