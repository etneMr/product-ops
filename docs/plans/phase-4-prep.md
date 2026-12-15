# Phase 4 — Chuẩn bị: Evidence synthesis, judge và private report

> **Phase 4 đã đóng 2026-12-15.** File này giữ lại như lịch sử thiết kế; kết quả nằm ở `HANDOVER.md` mục 6e.

> Soạn 2026-12-15, nhánh `phase-0-baseline` (sau commit `a2d27dc Close Phase 3`).
> Thiết kế gốc: [proactive-investigation.md §9](proactive-investigation.md). File này ghi quyết định owner, điều kiện vào, thiết kế đề xuất và thứ tự làm.

## 1. Quyết định owner (2026-12-15)

| Chủ đề | Quyết định |
| --- | --- |
| Phạm vi | Tới **gửi thật**: synthesis + judge + DM riêng cho owner, idempotent theo report version |
| Người viết | 1 lượt `claude -p` haiku viết report từ evidence; **host kiểm cứng** mọi claim trỏ tới evidence id; judge là bước model thứ hai (tái dùng agent `judge`/`summarize-report`) |
| Nợ Phase 3 kèm theo | Chỉ **ánh xạ PRD theo project** (thay keyword). Không làm: đối chiếu evidence liên quan, `claimDelivery` cho `relay-forward`, data policy §7.6 |
| Kênh gửi | DM qua `lark-cli`, `open_id` owner lấy từ env (`LARK_OWNER_OPEN_ID`). Thiếu/sai cấu hình thì **không gửi** |

Hệ quả cần ghi nhận: data policy vẫn mở trong khi report bắt đầu rời máy. Chỉ có `redactSecrets` theo dòng làm lớp an toàn (xem §5, rủi ro 1).

## 2. Điều kiện vào (đã có)

- Store: `saveReport` (version theo `contentHash`, không tạo bản trùng), `claimDelivery` / `finishDelivery` / `getDelivery` (retry được khi `failed`), `transition`.
- Contract: `PersonalReport` (summary, facts, missing, hypotheses, codeAreas, nextAction, approvalActions, refs, contentHash), `EvidenceItem`, `InvestigationResult`.
- Coordinator kết thúc `reported` hoặc `needs_input`, evidence bất biến, chưa gửi gì.
- Agent `judge`, `summarize-report`, `output` và eval riêng đã có; đường Claude chạy qua `bot/lib/open-subagent.ts`.
- Baseline cuối Phase 3: `npm run check` pass, `npm test` 133/133, eval Claude 28/28.

## 3. Phạm vi

Trong phạm vi:

1. Report builder: `InvestigationResult` + evidence → bản nháp `PersonalReport` (8 mục theo plan §9).
2. Claim gate (code host): mỗi `fact` phải có evidence id tồn tại và `status` `success`/`conflict`; không có thì loại hoặc chuyển thành `missing`.
3. Judge: completeness, provenance, unsupported claim, project mismatch, side-effect request. Judge không lấy thêm dữ liệu.
4. Delivery: gửi DM tới owner, gate bằng `claimDelivery(incidentId, reportVersion, owner)`, ghi `finishDelivery`.
5. Ánh xạ PRD theo project cho nhánh `prd`.

Ngoài phạm vi: shadow mode và chấm điểm của owner (Phase 5), reply vào group, mọi action ghi ra ngoài (Phase 6), approval flow.

## 4. Thiết kế đề xuất

Theo AGENTS.md: host giữ idempotency, gate side-effect, seeding evidence; không sinh prose bằng TypeScript. Prose do model viết, host chỉ kiểm cấu trúc và provenance.

| File | Vai trò |
| --- | --- |
| `bot/lib/report/draft.ts` | Gọi 1 lượt haiku với brief + evidence đã redact; parse ra `ReportDraft` bằng contract (sai dạng thì thử lại 1 lần rồi `needs_input`) |
| `bot/lib/report/claim-gate.ts` | Hàm thuần: mọi fact có evidence id hợp lệ; item không `success`/`conflict` không thành fact; project mismatch bị chặn |
| `bot/lib/report/judge.ts` | Gọi agent `judge` trên report + evidence; kết quả `pass` / `revise` / `block`, tối đa 1 vòng sửa |
| `bot/lib/report/render.ts` | Đổi `PersonalReport` thành văn bản Lark (8 mục), áp `redactSecrets` lần cuối |
| `bot/lib/report/deliver.ts` | `claimDelivery` → `lark-cli im +messages-send` tới `LARK_OWNER_OPEN_ID` → `finishDelivery`. Chỉ chạy khi `REPORT_DELIVER=1` |
| `bot/lib/report/*.test.ts` + fixture golden | Gate bằng fixture và failure injection |
| `bot/lib/report/report-brief.md` | Brief cho bước viết (ngắn, tiếng Việt theo quy ước repo) |

Luồng: coordinator `reported` → draft → claim gate → judge → `saveReport` → deliver. Bất kỳ bước nào lỗi thì incident ở `reported` nhưng chưa có delivery, resume được; không bao giờ gửi bản chưa qua judge.

Cờ: `REPORT_DELIVER=1` bật gửi; mặc định tắt, khi tắt vẫn lưu report (`saveReport`) để xem bằng file.

Nhánh `prd` theo project: đọc project đã resolve của incident, lấy digest PRD gắn với project đó trong `host.files`; keyword chỉ còn chọn dòng trong digest của project đúng. Project chưa resolve thì nhánh `prd` `missing`, không đoán.

## 5. Rủi ro và điểm cần để mắt

1. **Rò dữ liệu**: report gồm excerpt source/log/Meegle gửi tới Lark. Meegle từng chứa mật khẩu test. Mitigation tối thiểu: `redactSecrets` ở cả evidence lẫn bước render, và gate chặn report nếu còn dòng giống credential. Chưa phải data policy.
2. **Danh tính gửi**: `lark-cli ... --as user` gửi từ chính tài khoản owner. DM cho chính mình qua `--as user` có thể không tạo tin mới hoặc không báo thông báo. Cần thử 1 lần trước khi tin vào đường này (xem câu hỏi mở 1).
3. **Gửi trùng**: `claimDelivery` chỉ chặn trùng theo `(incident, reportVersion, recipient)`. Crash giữa lúc gửi và `finishDelivery` có thể gửi lại. Chấp nhận cho PoC, ghi rõ.
4. **Model bịa**: claim gate chỉ kiểm provenance (id tồn tại, trạng thái), không kiểm ý nghĩa; phần ý nghĩa dựa vào judge. Cần golden case "claim không có evidence" và "evidence missing bị viết thành fact".
5. **Chi phí/quota**: thêm 2 lượt haiku mỗi incident (draft + judge). Đo ở Phase 4 và ghi vào handover.

## 6. Gate đề xuất

- Unsupported factual claim = 0 trên critical set (fixture), gồm case model cố tình bịa fact.
- Evidence `missing`/`error` không bao giờ thành fact hay hypothesis có confidence cao.
- Project mismatch (report nhắc project khác incident) bị judge/claim gate chặn.
- Delivery: cùng `reportVersion` gửi tối đa 1 lần dù gọi lại; gửi thất bại cho phép retry; thiếu `LARK_OWNER_OPEN_ID` thì không gọi lark-cli.
- Report chứa credential-like line bị chặn trước khi gửi.
- Resume sau crash ở từng bước (sau draft, sau judge, sau claim) không gửi trùng và không mất report.
- `npm run check`, `npm test`, `agent-sdk validate`, `npm run claude-eval` đều pass.

## 7. Thứ tự làm đề xuất

1. Tách commit/cây sạch (`.DS_Store` đang modified, bỏ ra).
2. Contract phụ nếu cần (`ReportDraft`, kết quả judge) + `claim-gate.ts` + test (thuần, không model).
3. `render.ts` + redact gate + test.
4. `draft.ts` + brief + golden bằng model giả (stub), rồi 1 lần chạy haiku thật trên incident đã lưu.
5. `judge.ts` + case critical.
6. `deliver.ts` với kênh giả trong test; thử 1 lần thật tới owner (cần owner xác nhận, xem câu hỏi mở 1).
7. Ánh xạ PRD theo project + test.
8. Nối vào listener sau cờ, cập nhật HANDOVER mục 6e.

## 8. Quyết định chốt (2026-12-15)

1. Gửi bằng danh tính bot (tenant token), DM cho người dùng `lark-cli` đang đăng nhập. `open_id` lấy từ `LARK_OWNER_OPEN_ID`, nếu không có thì từ `lark-cli auth status`.
2. Một tin cho mỗi report, mỗi mục có trần độ dài riêng để mục sau (duyệt, nguồn) không bị cắt mất.
3. Incident `needs_input` được gửi một tin ngắn hỏi lại (lý do lấy từ transition). Gửi một lần cho mỗi incident.
4. Tiếng Việt, giữ nguyên định danh kỹ thuật.
5. Chống dồn tin sau thời gian tắt máy, cấu hình bằng env:
   - `REPORT_MAX_AGE_HOURS` (72): incident có tin cuối cũ hơn chỉ được nêu trong digest, không điều tra gửi riêng.
   - `REPORT_MAX_PER_CYCLE` (3): số report đầy đủ mỗi chu kỳ poll; mới nhất trước, P0 (từ evidence Meegle) trước hết. Phần còn lại ở lại hàng đợi.
   - Khi có nhiều hơn số đó, gửi thêm 1 digest liệt kê tất cả.
   - `REPORT_MAX_PER_DAY` (10): trần tin mỗi ngày (digest cũng tính); chạm trần thì gửi đúng một tin báo.

Ngoại lệ có chủ ý với AGENTS.md ("không thêm TypeScript để format"): `render.ts` chỉ xếp các trường đã qua gate vào 8 mục cố định và áp lần cuối `redactSecrets`/`stripRich`. Văn xuôi do model viết.
