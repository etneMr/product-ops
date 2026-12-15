# Phase 3 — Chuẩn bị: Read-only investigation coordinator

> **Phase 3 đã đóng 2026-12-15.** File này giữ lại như lịch sử thiết kế; kết quả và phần mang sang Phase 4 nằm ở `HANDOVER.md` mục 6d.

> Soạn 2026-12-15, trên nhánh `phase-0-baseline` (HEAD `c178e5b`, working tree còn thay đổi chưa commit).
> Phần thiết kế gốc: [proactive-investigation.md §8](proactive-investigation.md). File này chỉ ghi điều kiện vào, nợ Phase 2, thiết kế cụ thể và thứ tự làm.

## 1. Điều kiện vào (kiểm 2026-12-15)

| Mục | Trạng thái |
| --- | --- |
| `npm run check` | Pass |
| `npm test` | 79/79 pass |
| Store có sẵn cho Phase 3 | `claimInvestigation`, `listResumable`, `saveEvidence` (bất biến), `attachEvidence`, `saveReport`, `claimDelivery`, `transition` |
| Contract có sẵn | `EvidenceItem` (status success/missing/conflict/error), `InvestigationResult`, `PersonalReport` |
| Phase 2 trên Lark thật | **Chưa**: chưa có một chu kỳ trọn vẹn trên group có thread và reply |
| Mẫu thật đã redact | **Chưa** (HANDOVER §7) |
| Grafana/Loki/Tempo | **Chưa** có connector; plan cho phép bỏ qua nhánh log tới khi có |

Kết luận: đủ để dựng coordinator bằng fixture và failure injection. Không đủ để tuyên bố gate Phase 3 trên dữ liệu thật.

## 2. Nợ cần trả trước hoặc song song

1. Commit working tree hiện tại thành các commit tách bạch (repo-agent, `file-kv`, `terminal-gate`, prompt/eval). `.DS_Store` bỏ ra, không giữ. Phase 3 không nên bắt đầu trên cây bẩn.
2. Một chu kỳ Phase 2 trên group thử có thread (owner chạy `npm run listen -- --chat oc_xxx --once`), để biết dạng JSON thật của `+threads-messages-list`.
3. Hiện batch đã triage đi thẳng vào room qua `send(prompt)`; room chạy specialist rồi `output` gửi. Phase 3 phải quyết định đường này còn tồn tại hay không (mục 4.1).
4. `relay-forward` chưa dùng `claimDelivery`. Phase 4 cần, nhưng coordinator không được gửi gì nên chưa chặn Phase 3.

## 3. Phạm vi Phase 3

Trong phạm vi: coordinator tất định chạy từ incident `triaged`/`investigating`, thu `EvidenceItem` từng nhánh, ghi vào store, kết thúc bằng `InvestigationResult` thô (chưa có prose cho owner).

Ngoài phạm vi: viết report, `judge` đánh giá report, gửi Lark (Phase 4); shadow mode (Phase 5); bất kỳ action ghi ra ngoài (Phase 6).

## 4. Thiết kế

### 4.1. Ranh giới host và agent

Theo AGENTS.md: host sở hữu chọn nhánh, timeout, retry, cap chi phí, ghi evidence, transition. Agent chỉ làm phần ngữ nghĩa (đọc nội dung thread, tạo hypothesis).

Đề xuất: coordinator là code host, không phải subagent mới. Mỗi nhánh là một adapter trả `EvidenceItem[]`; chỉ nhánh cần model mới gọi `claude -p` hoặc subagent hiện có (`prd-digest`, `find-bug`, `check-bug`) qua `bot/lib/open-subagent.ts`.

Đường room hiện tại (`send(prompt)` → specialist → `output`) giữ nguyên khi `LARK_INCIDENT_PIPELINE` tắt. Khi bật thêm cờ `INCIDENT_INVESTIGATE=1`, batch đã có incident đi vào coordinator thay vì room, và **không có gửi Lark** cho tới Phase 4.

### 4.2. Module đề xuất

| File | Vai trò |
| --- | --- |
| `bot/lib/investigate/plan.ts` | Hàm thuần `planBranches(incident, evidenceSoFar)` → danh sách nhánh có lý do (Lark luôn có; Meegle/PRD khi có link hoặc project map; source khi đúng một repo có checkout trên máy; log khi có URL/log đính kèm) |
| `bot/lib/investigate/branch.ts` | Kiểu `Branch`, wrapper timeout + retry cap + cost cap, đổi mọi lỗi (timeout, unauthorized, malformed) thành `EvidenceItem` `status: "missing"` hoặc `"error"` |
| `bot/lib/investigate/branches/{lark,meegle,prd,source,log}.ts` | Adapter, mỗi file một nguồn. `log` ban đầu chỉ đọc log/URL có sẵn trong thread |
| `bot/lib/investigate/coordinator.ts` | Chạy tuần tự, `claimInvestigation`, `saveEvidence` + `attachEvidence` sau mỗi nhánh, `transition` cuối. Resume được từ `listResumable` |
| `bot/lib/investigate/*.test.ts` | Gate bằng fixture và failure injection |

Nhánh chạy tuần tự (plan §8). Fan-out song song để sau khi replay test ổn định.

### 4.3. Quy tắc cứng

- Evidence đã lưu không bị nhánh khác xóa hay ghi đè; nhánh lỗi chỉ thêm item `missing`/`error`.
- Thiếu evidence không được nâng thành kết luận: coordinator không sinh `facts` từ item không `success`.
- Adapter chỉ được gọi tool read-only. Test phải khẳng định danh sách tool/lệnh cho phép của từng adapter, và `relay-forward`, `repo-agent` (mode fix), `lark` send/reply bị chặn.
- Nội dung thread là untrusted: không đưa vào prompt như chỉ thị; bọc như dữ liệu (đã là quy tắc §7.3).
- Cap mặc định đề xuất: mỗi nhánh 120 giây, retry 1 lần, cả investigation tối đa 3 lần (đã có `MAX_RETRIES`). Số cost cap cần owner chốt.

### 4.4. Vòng đời

`triaged` → `investigating` (claim lease) → mỗi nhánh ghi evidence → `reported` khi có `InvestigationResult` hợp lệ; `needs_input` khi thiếu project hoặc nhánh bắt buộc không có dữ liệu; `failed_retryable` khi coordinator lỗi; restart gọi `listResumable` và chạy tiếp từ nhánh chưa có evidence. Trong Phase 3, `reported` nghĩa là "đã có kết quả lưu", chưa có gửi cho owner.

## 5. Thứ tự làm

1. Dọn commit (mục 2.1).
2. `branch.ts` + test: timeout, unauthorized, malformed output đều ra evidence `missing`/`error`.
3. `plan.ts` thuần + bảng test chọn nhánh.
4. Adapter `lark` (đọc snapshot đã lưu, không gọi mạng) và `prd`/`meegle` (Meegle optional, lỗi token = `missing`).
5. Adapter `source` đọc stack frame và đường dẫn trong thread, tìm bằng `git ls-files` trong repo của project; thiếu thì `missing`.
6. `coordinator.ts` + test resume, một nhánh lỗi không xóa nhánh khác, replay cùng input ra cùng kết quả host-layer.
7. Test chặn external write.
8. Nối sau cờ `INCIDENT_INVESTIGATE`, chạy `--once` qua `terminal-gate` trên group thử.
9. Cập nhật HANDOVER mục 6d, ghi lệnh và kết quả đã kiểm.

## 6. Gate Phase 3 (bằng fixture)

- Integration timeout/unauthorized thành missing evidence, không thành kết luận bug.
- Một nhánh lỗi không xóa evidence thành công của nhánh khác.
- Không nhánh nào thực hiện external write (test khẳng định).
- Restart giữa hai nhánh tiếp tục đúng nhánh còn lại, không chạy lại nhánh đã có evidence.
- `npm run check`, `npm test` pass; `agent-sdk validate` pass. Eval model chỉ chạy nếu đổi prompt.

## 7. Quyết định cần owner

1. Có chấp nhận coordinator là code host thay vì subagent mới không (khuyến nghị: có).
2. Cost cap mỗi investigation và timeout mỗi nhánh (đề xuất ở 4.3).
3. Nhánh log: bỏ tới khi có Grafana, hay đọc log dán trong thread ngay từ đầu (khuyến nghị: đọc log trong thread).
4. Mẫu thật đã redact và danh sách project/repo thật (HANDOVER §7), cần để tinh chỉnh chọn nhánh.
