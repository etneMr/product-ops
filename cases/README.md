# Hồ sơ case

Thư mục này là bản để đọc lại. Lệnh `agent-sdk eval` không chạy các file ở đây.

Bộ chạy nằm ở `evals/<agent>.eval.ts`. Quy ước đầy đủ nằm ở `.cursor/skills/agent-cases/SKILL.md`.

- `cases/<agent>/<ngày>-<6 ký tự phiên>-t<lượt>.md` — một agent, ghi từ tab Trace log. Tab Ghi chú của agent đó liệt kê các file này.
- `cases/session/<ngày>-<6 ký tự phiên>-t<lượt>.md` — cả phiên. Không hiện trên tab Ghi chú của một agent.
- `cases/plans/<agent>.md` — plan của agent tối ưu. `status: done` và dòng `settled:` trên case làm chúng ẩn khỏi danh sách mặc định. Người tự sửa prompt.
