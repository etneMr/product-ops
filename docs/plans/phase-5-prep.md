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

## 8. Tiến độ (2026-12-15): luồng so sánh candidate

Đã implement (chưa commit):

- **`npm run candidate -- --chat oc_xxx [--list] [--only om_..] [--limit n] [--no-compare] [--all-forwards]`** (`bot/lib/candidate/`):
  1. `read.ts` đọc group bằng lark-cli (user), `parse.ts` ghép tin forward với reply có `Kết luận:` (trong thread hoặc theo `root_id`), parse 6 dòng, chịu thiếu dấu và dấu `：`.
  2. `run.ts` **chạy mù**: chỉ tin forward (đã bỏ mọi reply) đi vào pipeline thật (ingest → triage → điều tra → báo cáo) với store tạm; `assertBlind` chặn nếu forward đã chứa kết luận; test khẳng định kết luận không lọt vào đầu vào model nào. Cổng tất định (`decide`) bỏ qua tin không có dấu hiệu lỗi; chạy candidate thì ép đi qua triage và ghi rõ `mode: forced` kèm lý do production sẽ dừng.
  3. Kết quả ghi ra file **trước** khi đọc kết luận để so. `compare.ts`: repo và mã PRD so tất định; loại, nguyên nhân, hành động do judge chấm 0/1/2; nhánh evidence thiếu so với `Cách tìm`. Lưu ở `.agent-serve/candidate/<stamp>/` (gitignore, có nội dung khách) cộng `history.jsonl`.
- **Tìm source theo triệu chứng** (`branches/source-search.ts`): khi thread không có stack/đường dẫn, sonnet đọc repo read-only (Read/Grep/Glob) và trả vùng code, hành vi, mức khớp, điều chưa xác minh; host kiểm mọi đường dẫn có thật, cái bịa bị đánh dấu. Repo bổ sung (backend) khai trong `source-repos.json`.
- **Chọn project từ bằng chứng** (`resolve-project.ts`): thread chỉ có ảnh thì triage không biết project. Sau khi `lark` và `image` chạy, nếu chưa có project, haiku chọn trong danh mục (kèm hint) rồi coordinator chạy tiếp `prd`/`source`. Nhánh `image` và `prd` chạy trước `source`; nhánh nhận evidence đã thu.
- **Hàng rào gửi** (`bot/lib/outbound-guard.ts`): tool `lark` từ chối mọi `reply` và mọi `send` vào group; `send` chỉ cho DM tới open_id của owner.
- Test 170/170.

Chạy thật trên forward của Group test (case ngôn ngữ chat Bengali hiện tiếng Anh): triage `bug` 0.90, đọc 4 ảnh, tự chọn `cs-frontend`, source search tìm ra các file cài đặt ngôn ngữ, báo cáo nêu đúng điều còn thiếu: logic phát hiện ngôn ngữ nằm ở backend, chưa có code BE.

Giới hạn đã biết: PRD digest (`host.files`) và tìm Meegle theo triệu chứng chưa chạy trong CLI; (đã sửa 2026-12-26: listener dùng cùng bộ chọn project với candidate); `cs-frontend` là Flutter dashboard nên việc chọn repo cho tin về visitor widget cần hint tốt hơn.

## 9. Trạng thái (2026-12-17): ĐÃ ĐÓNG

Hai nhánh owner thêm trong lúc Phase 5 tạm dừng đã nằm trong luồng điều tra, `npm run check` sạch, test 199/199:

- **Đọc BE:** `repo-map.json` khai 19 repo (17 có checkout local, gồm 11 service BE trong `BE_Repo/`); `pick-repos.ts` chọn repo theo bằng chứng, nên nhánh `source` đọc được cả BE. `source-repos.json` (`extra`) chỉ là đường lùi khi không chọn được, để trống là đúng. `old-backend` và `ai-agent` chưa có source trên máy.
- **Đọc log Grafana:** nhánh `grafana` + tool `check-log` ([grafana-log-connector.md](grafana-log-connector.md)).

Còn lại của Phase 5, theo thứ tự đề xuất:

1. Chạy `npm run candidate` khi owner đưa chat id group candidate (chờ owner).
2. PRD/Meegle theo triệu chứng trong CLI candidate (hiện chỉ chạy ở listener).
3. Hàng rào + luồng sửa code theo lệnh DM (§3).
4. Chưa commit: toàn bộ thay đổi Phase 5, Grafana và Phase 6 nằm chung trong working tree.

## 10. Candidate 3 case của owner (2026-12-17)

Đáp án ở [cases/candidate/phase5-expected.md](../../cases/candidate/phase5-expected.md), tin forward là 3 tin mới nhất của Group test. Chạy: `npm run candidate -- --chat oc_49e1caa66324d8c6409364da78a3110c --expect-file cases/candidate/phase5-expected.md`.

| Lần chạy | type đúng/1 phần/sai | repo | cause | action |
| --- | --- | --- | --- | --- |
| Chưa nối Grafana | 2/1/0 | 2/0/1 | 2/1/0 | 0/3/0 |
| Nối Grafana | 2/0/1 | 2/0/1 | 1/2/0 | 0/2/1 |
| Sau sửa brief + Grafana | 2/1/0 | 2/0/1 | 2/1/0 | 0/3/0 |
| Sau sửa thêm dịch vụ dự phòng + dòng nhiễu | 1/1/1 | 2/0/1 | 1/2/0 | 0/2/1 |

Số liệu dao động giữa các lần chạy (3 case, 1 lần mỗi case), chưa đủ để nói brief tốt hơn hay kém đi. Lỗi thật tìm ra:

- Nhánh `grafana` lấy giờ trong dòng đầu `[ts] Tên:` của tin forward làm giờ sự kiện, nên tra sai ngày. Đã sửa (`eventTime`, đọc cả "12-14 16:51 (GMT+8)").
- Picker repo là model, có lần không chọn service nào nên Grafana bị bỏ. Đã thêm dự phòng `cs-chat-rpc`, `cs-agent-rpc` khi picker không chọn gì và thread có id cụ thể.
- Dòng "hydrate message read state" bị coi là nhiễu nhưng chứa `current_agent_uid=1980`. Giờ giữ vài dòng khi không có gì khác khớp.
- Id owner gọi "conversation ID" ở case 1 là `visitor_uid` trong log, không phải `conv_id`; lần theo `conv_id` sang dòng `conversation closed` chưa làm.
- Brief báo cáo thêm: "Đúng thiết kế", log là fact, môi trường chỉ gắn đúng bằng chứng, caveat working tree, ảnh một phần.

Chưa đạt: case 1 chưa kết luận "đúng thiết kế" ổn định; case 3 chưa ra đúng nguyên nhân bàn phím/`isAtBottom`.

### 10.1. Chạy lại một case (2026-12-25)

`om_local_widget_access_denied`, máy không tới được Grafana. Chỉ là một case, chưa nói được pipeline tốt hơn hay kém đi.

- Repo đúng 3/3 lần. Loại, nguyên nhân, việc cần làm sai 3/3: pipeline tìm lỗi trong code mà không xét khả năng khách dán nguyên đoạn mẫu vào link. `check-bug` (đường DM) có bước soi dữ liệu khách đưa nên bắt được; brief báo cáo của pipeline chưa có bước đó.
- Lần đầu báo cáo bị chặn vì judge coi "chưa rõ project" là "sai project". Đã nới đúng chỗ đó; hai lần sau đều ra báo cáo.
- Năm case còn lại chưa có điểm: lượt chạy cả bộ bị hết hạn mức gói Claude giữa chừng nên đã bỏ. Giờ gặp hết hạn mức thì candidate dừng và không ghi vào `history.jsonl`.

### 10.2. Bốn case sau khi vá (2026-12-26)

Lượt `2026-12-26T10-44-07.814Z`: 4 case × 2 lần, cùng luồng với listener. Hai case cần log (HL8, Nguyệt Cầm) không chạy vì Cloudflare chặn máy này khi không có VPN.

| Mục | Đúng | Một phần | Sai |
| --- | --- | --- | --- |
| Loại | 4 | 0 | 4 |
| Repo | 8 | 0 | 0 |
| Nguyên nhân | 0 | 5 | 3 |
| Việc cần làm | 3 | 2 | 3 |

- **Widget Access denied:** thấy được link bất thường nhưng chỉ khá lên ở một trong hai lần (nguyên nhân một phần, việc cần làm đúng). Lần kia nói link giải mã đúng dạng. Loại vẫn sai cả hai.
- **Judge chặn 3/8 báo cáo:** widget một lần, mũi tên cuộn cả hai lần.
- **Mất nháp:** project bị chọn thành `cs-frontend` cả hai lần, nên không có nhánh PRD. Báo cáo nói `main@5e46f75` có giữ nháp theo hội thoại, trái với đáp án: cần owner xem lại đáp án.

### 10.3. So với câu trả lời thật trong nhóm (2026-12-29)

Incident `inc_0fb979c4fbb265afea09` (chat đã kết thúc không thấy trong All records). Bot báo riêng cho owner lúc 12:12, Giáp trả lời trong nhóm lúc 12:24. Chuẩn chấm là câu của Giáp; case đã thêm vào `expected.md` là `om_local_search_by_name`.

Bằng chứng code đã có đủ câu trả lời (ô tìm không tìm theo tên, dán mã thì ra), nhưng báo cáo ghi "chưa trả lời được" và xin thêm mã hội thoại. Ba nguyên nhân: brief không bắt trả lời ca cụ thể trước; ảnh chụp trước tin báo 15 phút bị coi là trạng thái hiện tại; judge bác "đúng thiết kế" vì các ca khác không có id. Đã sửa `report-brief.md` và `judge-brief.md`.

Đo bằng cách phát lại bằng chứng đã lưu, chỉ chạy lại bước viết và judge (không điều tra lại):

| | Loại | Repo | Nguyên nhân | Việc cần làm |
| --- | --- | --- | --- | --- |
| Brief cũ (1 lượt chấm được) | một phần | đúng | một phần | sai |
| Brief mới (1 lượt chấm được) | đúng | đúng | đúng | đúng |

Đối chứng, mỗi case một lượt viết và judge, không chấm điểm: `om_local_assign_blank` và `om_local_widget_access_denied` vẫn là "chưa đủ dữ kiện", `om_x100b7d0219d454b0fe79193c9f8b020` vẫn là "đã thấy nguyên nhân". Không case nào bị đổi thành "không phải lỗi". Widget vẫn chưa ra đúng nguyên nhân. Mẫu còn nhỏ, và brief được chỉnh trên chính ca này; cần đo cả bộ candidate.

Công cụ chấm từng bỏ cả lượt khi ghi chú dài quá 300 ký tự. Giờ cắt ngắn thay vì báo lỗi.

## 11. Đóng Phase 5 (2026-12-17)

Đóng theo quyết định của owner dù điểm candidate chưa ổn định (§10). Chuyển sang giai đoạn sau; cả bốn việc đã làm ở Phase 6 và Phase 7 (2026-12-25):

- Hàng rào và luồng sửa code theo lệnh DM (§3) và Phase 6 ([phase-6-source-trace.md](phase-6-source-trace.md)).
- PRD/Meegle theo triệu chứng trong CLI candidate.
- Lần theo `visitor_uid` → `conv_id` → dòng `conversation closed` trong nhánh `grafana`.
- Chạy candidate nhiều lần mỗi case để tách nhiễu khỏi tác động của brief.
