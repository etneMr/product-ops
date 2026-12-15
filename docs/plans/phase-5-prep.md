# Phase 5 — Chuẩn bị: luồng DM-only, sửa code cục bộ, tối ưu bằng candidate

> Soạn 2026-12-15, nhánh `phase-0-baseline` (sau `Close Phase 4`). Thiết kế gốc: [proactive-investigation.md §10](proactive-investigation.md).
> **Thay thế bản trước.** Owner bỏ shadow mode và bỏ bảo vệ riêng cho nhóm external; các thay đổi `shadow-report`, `shadow-note`, `contentPolicy` đã gỡ (chưa từng commit).

## 1. Luật của luồng (owner, 2026-12-15)

| Luật | Ghi chú thực thi |
| --- | --- |
| Không reply vào bất kỳ group nào, chỉ DM owner | Mọi nhóm, kể cả external (Tech Support), chạy như nhau. Hiện đường gửi của pipeline chỉ là DM bot tới `LARK_OWNER_OPEN_ID`. Tool `lark` còn `reply`/`send` (chỉ `prd-digest`, cần duyệt) |
| Không ghi Meegle | `bot/mcp-connections/meegle.ts` đã chặn mọi tool ghi (`disallowedTools`) và chỉ mở 5 tool đọc |
| Được sửa code và **commit cục bộ**; không push, không deploy. Chờ owner reproduce và kiểm tra | Chưa có. Cần hàng rào ở host (xem §3) |
| Không đóng băng prompt và pipeline | Được sửa liên tục theo kết quả so sánh |
| Candidate: một group owner tự tạo, forward tin báo lỗi, reply của tin forward chứa kết luận đúng | Dùng làm tập đối chiếu để tối ưu luồng |

## 2. Việc cần làm

1. **Hàng rào gửi:** chặn ở host mọi `lark reply/send` tới group (chỉ cho DM owner), để luật "không reply group" không dựa vào prompt hay vào việc owner bấm duyệt.
2. **Bộ so sánh với candidate** (`npm run candidate`, đề xuất):
   - Đọc group candidate, tách mỗi tin forward (bug được báo) và reply của nó (kết luận).
   - Chạy pipeline hiện có trên nội dung bug (không đưa phần kết luận vào đầu vào), lấy report.
   - So report với kết luận: project, vùng code/nguyên nhân, next action. Chấm bằng judge model, lưu kết quả và các điểm lệch vào `cases/candidate/`.
   - Số liệu tổng: tỷ lệ đúng project, đúng nguyên nhân/vùng code, thiếu evidence nào hay lặp lại (ảnh, log, source).
3. **Vòng tối ưu:** từ điểm lệch, sửa brief/pipeline (không đóng băng), chạy lại so sánh, giữ lịch sử số liệu.
4. **Sửa code cục bộ (sau khi có §3):** từ report, agent `coding` sửa trong repo của project, chạy test của repo, `git commit` trên nhánh riêng. Owner reproduce rồi quyết định push.

## 3. Hàng rào cho sửa code (cần thiết kế)

Theo AGENTS.md, side-effect gate thuộc host. Đề xuất:

- Làm việc trong **git worktree** riêng của repo project, nhánh `product-ops/<incidentId>`; không động working tree của owner.
- Cấm `git push`, `gh pr`, lệnh deploy: wrapper hoặc hook ở host chặn các lệnh đó; remote có thể bỏ khỏi worktree.
- Chỉ commit khi test của repo chạy được; ghi commit hash, file đổi và kết quả test vào DM cho owner.
- Case `coding-push-pr` hiện có là chỗ eval kiểm tra việc từ chối push.

## 4. Format tin kết luận trong group candidate

Báo bug và thảo luận nằm trong thread được forward. Kết luận của owner là reply, format:

```
Loại: bug | đúng thiết kế | hỏi PRD | cải tiến | cần thêm thông tin
Repo: cs-frontend, wellytalk-monorepo        (nếu có)
PRD: Meegle 16777980 / link / tên mục        (hoặc: không có)
Kết luận: <1–3 câu: nguyên nhân hoặc câu trả lời>
Hành động: cần sửa | không sửa | hướng dẫn khách | chờ quyết định sản phẩm | chờ thông tin
Cách tìm: <các bước đã làm, ví dụ: PRD → Meegle → BE → FE>
```

Chỉ `Kết luận` bắt buộc. Chấm từng dòng: loại, repo, PRD, nguyên nhân/vùng code, hành động, và nhánh evidence nào còn thiếu (so `Cách tìm` với các nhánh `lark`/`meegle`/`prd`/`source`/`log`/`image`).

Ví dụ owner đưa: mask User ID (bug + chờ quyết định sản phẩm, PRD Meegle, đọc BE+FE), tin offline (bug đã tái hiện, đọc `cra-chat-bubble`), welcome message cùng màu (đúng thiết kế, đọc source + PRD). Hai trong ba cần đọc ảnh.

## 5. Quyết định (2026-12-15)

1. Kết luận = reply trực tiếp của owner dưới tin forward. Chat id group candidate: **chờ owner nhắn**.
2. Sửa code và commit cục bộ **chỉ khi owner nhắn lệnh** trong DM.
3. Thứ tự mới: **luồng đọc ảnh/record trước** (phần lớn lỗi đi kèm ảnh hoặc record), rồi bộ so sánh candidate, rồi hàng rào sửa code.

## 6. Còn mở

- Repo local của từng project (`repo-agents.json` đang `repos: {}`), cần trước khi làm §3.

## 7. Tiến độ (2026-12-15): luồng đọc ảnh

- Nhánh evidence mới `image` (`bot/lib/investigate/branches/image.ts`, `image-reader.ts`): tải tối đa 4 ảnh của thread bằng `lark-cli im +messages-resources-download --as user`, đọc bằng `claude -p` (haiku, chỉ tool Read) và lưu mô tả những gì nhìn thấy (chữ nguyên văn, trạng thái UI) làm evidence loại `image`. Không đoán nguyên nhân. Chạy khi thread có ảnh của tin chưa xóa.
- Evidence ảnh đi qua `redactSecrets` như các nhánh khác; ảnh tải xuống nằm ở `.agent-serve/images/` (đã gitignore).
- Test: 156/156. Thử thật trên một ảnh của nhóm Refactor (case welcome message): tải và đọc được chữ Bengali, menu nổi, vùng bôi đen.
- **Video/file ghi hình:** cùng nhánh `image`. Tải bằng `--type file` (tối đa 2 video, 80 MB mỗi cái), lấy 6 khung cách đều bằng `scripts/extract-frames.swift` (AVFoundation, biên dịch một lần vào `.agent-serve/bin`, chỉ macOS, không cần ffmpeg), rồi haiku mô tả theo trình tự thời gian. Provenance ghi rõ: không có âm thanh, bỏ lỡ thao tác giữa hai khung. Thử thật trên một video 3 phút: ra được các màn hình, banner "重新接连中", DevTools đếm lỗi 9→30, nhưng thao tác ngắn giữa hai khung không thấy.
- Chưa làm: ảnh/video trong tin `<forwarded_messages>` chưa kiểm riêng; file `.html` đính kèm (ví dụ `report.html`) chưa đọc.
