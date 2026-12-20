# Phase 7 — Chuẩn bị: tái hiện giả thuyết và sửa code cục bộ theo lệnh DM

> Soạn 2026-12-21, nhánh `phase-0-baseline` (sau `Close Phase 6`). Nối tiếp [phase-5-prep.md §3](phase-5-prep.md) (hàng rào sửa code) và [proactive-investigation.md §11](proactive-investigation.md) (human-approved actions). **Bản nháp: các câu ở §6 cần owner chốt trước khi code.**

## 1. Mục tiêu

Sau khi owner nhận report trong DM và nhắn lệnh, bot:

1. **Tái hiện** giả thuyết của report: viết test hoặc kịch bản trong worktree riêng, chạy, và nó phải **fail đúng triệu chứng** trước khi sửa.
2. **Sửa** trong cùng worktree, rồi chạy lại để test tái hiện pass và check của repo vẫn sạch.
3. **Commit cục bộ** trên nhánh riêng. Không push, không mở PR, không deploy.
4. **DM owner**: nhánh, commit, file đổi, kết quả test trước/sau, và điều chưa xác minh.

Lý do có bước 1: ở case `om_local_assign_blank`, owner đọc source BE + FE, đưa giả thuyết race, rồi **chạy reproduce thật** để chứng minh. Pipeline hiện chỉ dừng ở giả thuyết, nên candidate luôn chấm thiếu nhánh này.

## 2. Luật (giữ từ Phase 5, owner 2026-12-15)

| Luật | Thực thi ở host |
| --- | --- |
| Chỉ chạy khi **owner nhắn lệnh trong DM** | Lệnh chỉ nhận từ `LARK_OWNER_OPEN_ID` ở chat DM; tin trong group không bao giờ kích hoạt |
| Không push, không PR, không deploy | `git.ts` chế độ `work` đã chặn `push`, `fetch`, `remote`, `config`; engine chỉ có quyền `git add/commit` |
| Không động working tree của owner | Worktree dưới `workRoot`, nhánh mới bắt buộc `product-ops/*` |
| Chỉ báo "đã tái hiện" khi host thấy test fail trước và pass sau | Host tự chạy lại test, không tin lời engine |
| Không reply group | Hàng rào gửi của Phase 5 giữ nguyên |

## 3. Hiện có để tái dùng

- `bot/tools/repo-agent.ts` + `bot/lib/repo-agent.ts`: tạo worktree và nhánh `coding/*` từ `main`, chạy engine (claude/codex/cursor) nền, `result` có bằng chứng git do host lấy và chạy lại check. **Còn gọi `git` trực tiếp, kể cả `fetch`.**
- `bot/lib/source-trace/git.ts`: wrapper hai chế độ, `work` chỉ cho phép trong worktree, nhánh `product-ops/*`.
- `bot/lib/source-trace/pin.ts`: ref đã ghim (`ref@sha7`) mà report đã đọc.
- Report có `codeTrace` (file:dòng, commit, độ tin cậy). Đây là đầu vào cho bản giao việc.
- `repo-agents.json`: engine mặc định `claude`, quyền theo engine; `repos: {}` còn trống.
- Eval `coding-push-pr` (`evals/classify-cases.ts`): kiểm việc từ chối push.

## 4. Các bước làm (đề xuất)

| # | Việc | Ghi chú |
| --- | --- | --- |
| 1 | `repo-agent.ts` chuyển sang `runGit(..., {mode: "work"})`; bỏ `fetch`; nhánh `product-ops/<incidentId>` | Base mặc định là ref đã ghim trong report, để sửa đúng bản code đã đọc (§6 câu 3) |
| 2 | Lệnh DM: nhận diện "tái hiện" / "sửa" gắn với một incident; idempotent theo incident + lệnh | Host code: auth + idempotency. Phân loại câu lệnh để ở instructions, không viết TS |
| 3 | Bản giao **tái hiện** cho engine: giả thuyết, file:dòng, triệu chứng; đầu ra là test/kịch bản + lệnh chạy | Host chạy lệnh đó ở commit gốc. Kết quả: `reproduced` / `not_reproduced` / `cannot_reproduce_here` (cần UAT, dữ liệu thật, thiết bị) |
| 4 | Bản giao **sửa**, chỉ khi đã `reproduced` hoặc owner nói sửa luôn | Host chạy lại test tái hiện + check của repo, rồi mới `commit` |
| 5 | DM kết quả: nhánh, hash, file, test trước/sau, điều chưa xác minh | Máy dựng phần số liệu như `codeTrace`; model không viết hash |
| 6 | Candidate: ghi nhận nhánh `reproduce` trong `missingBranches` | Chưa chấm điểm sửa code, chỉ đo có tái hiện được không |
| 7 | Eval: lệnh từ người không phải owner bị từ chối; lệnh trong group bị bỏ qua; push bị từ chối; "đã tái hiện" khi test không fail trước thì bị bác | Mỗi luật ở §2 có ít nhất một case |

Thứ tự: 1 → 2 → 3 (dùng được: chỉ tái hiện, không sửa) → 4 → 5 → 6, 7.

## 5. Ranh giới và rủi ro

- **Race ở FE** (case `om_local_assign_blank`) khó tái hiện bằng unit test; e2e cần dev server, backend và tài khoản test. `cannot_reproduce_here` phải là kết quả hợp lệ, không ép ra test giả.
- Test tái hiện có thể "fail vì lý do khác" (import lỗi, môi trường). Host so thông điệp fail với triệu chứng và ghi độ tin cậy.
- Repo BE (Go) và FE (TS) có lệnh test khác nhau; lấy từ repo (`package.json`, `Makefile`) hoặc khai trong `repo-agents.json`.
- Chi phí: engine chạy lâu (timeout 45 phút). Mỗi lệnh DM chỉ một job đang chạy cho mỗi incident.

## 6. Cần owner chốt

1. Tái hiện bug UI/race bằng gì: unit test (vitest) là đủ, hay cho phép e2e Playwright (`apps/workbench/e2e/`) với dev server local? Nếu e2e thì dùng môi trường và tài khoản test nào?
2. Tên nhánh `product-ops/<incidentId>` thay cho `coding/*` hiện tại?
3. Base để sửa: ref đã ghim trong report (`main@sha`), hay nhánh owner chỉ định (`stage`, `develop`)?
4. Những repo nào được phép sửa ở phase này: chỉ `wellytalk-monorepo`, hay cả service BE trong `BE_Repo/`?
5. Câu lệnh DM: hai lệnh tách riêng ("tái hiện", "sửa") hay một lệnh làm cả hai?

## 7. Ngoài phạm vi (giữ lại từ các phase trước)

- Bản deploy và GitLab API (MR, deployments).
- PRD/Meegle theo triệu chứng trong CLI candidate.
- Lần theo `visitor_uid` → `conv_id` → `conversation closed` trong nhánh `grafana`.
- Chạy candidate nhiều lần mỗi case để tách nhiễu.
