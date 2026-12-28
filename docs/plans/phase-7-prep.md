# Phase 7 — Chuẩn bị: tái hiện giả thuyết và sửa code cục bộ theo lệnh DM

> Soạn 2026-12-21, nhánh `phase-0-baseline` (sau `Close Phase 6`). Nối tiếp [phase-5-prep.md §3](phase-5-prep.md) (hàng rào sửa code) và [proactive-investigation.md §11](proactive-investigation.md) (human-approved actions). Owner chốt §6 ngày 2026-12-21.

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

## 6. Đã chốt với owner (2026-12-21)

| Câu | Quyết định |
| --- | --- |
| Tái hiện bằng gì | BE không có server local, nên **chỉ tái hiện ở FE với BE giả**: unit/integration test bắn sự kiện realtime và response giả vào store/query (kiểu `apps/workbench/src/features/chat/store/__tests__/realtime-events.test.ts`). E2e trên UAT để sau, cần owner cấp môi trường và tài khoản test. Lỗi chỉ tái hiện được khi có BE thật thì kết quả là `cannot_reproduce_here` |
| Base để sửa | Ref report đã đọc (`main@sha` đã ghim). Từ 22/12: mặc định là nhánh gốc mới nhất trên remote; muốn đúng bản report đã đọc thì nêu `ref@sha` |
| Repo được sửa | Chỉ `wellytalk-monorepo` |
| Lệnh DM | Hai lệnh tách riêng: "tái hiện" trước, owner xem kết quả rồi mới "sửa". Nhánh `product-ops/<incidentId>`; từ 22/12 đổi sang `hango/<kind>/…` |

## 7. Ngoài phạm vi (giữ lại từ các phase trước)

Đã làm cùng Phase 7 (2026-12-25):

- PRD/Meegle theo triệu chứng trong CLI candidate.
- Lần theo `visitor_uid` → `conv_id` → `conversation closed` trong nhánh `grafana`, chung một ngân sách truy vấn.
- Chạy candidate nhiều lần mỗi case (`--repeat N`), summary liệt kê điểm nào đổi giữa các lần.
- Bản deploy suy từ tag `release-vX.Y.Z` mới nhất trước lúc báo lỗi, luôn ghi là chưa chứng minh prod chạy bản đó.

Còn ngoài phạm vi:

- GitLab API (MR, deployments): cần owner cấp token chỉ đọc. Có nó mới biết chắc prod chạy commit nào.
- E2e trên UAT: cần owner cấp môi trường và tài khoản test.

## 8. Tiến độ (cập nhật 2026-12-25)

| Bước | Trạng thái | Ghi chú |
| --- | --- | --- |
| 1 | Xong | Mọi lệnh git của host đi qua `runGit`. Đổi so với bản đầu (theo cách dùng thật từ 22/12): `prepare` **có** `fetch` đúng nhánh gốc để dựng từ code mới nhất, fetch lỗi thì dừng; nhánh theo mẫu của owner `hango/<kind>/<ticket>-<việc>`; mặc định `place: repo` (chuyển chính checkout của owner, chỉ khi cây sạch), hoặc `worktree`. Base dạng `ref@sha` dựng đúng commit đó, không fetch. |
| 2 | Xong | Lệnh vào qua DM (§9). "Tái hiện" và "sửa" là hai lệnh riêng: `repo-agent` `start` với `mode: reproduce`, rồi `fix` trên đúng job đó. Trả lời vào tin báo cáo thì nội dung báo cáo được đưa kèm dưới dạng dữ liệu, nên không cần nhắc lại incident. Repo ngoài `onlyRepos` (`repo-agents.json`, hiện chỉ `wellytalk-monorepo`) chỉ được đánh giá. |
| 3 | Xong | `bot/lib/repro.ts`. Engine trả lệnh test + dấu hiệu fail; host tự chạy hai lần và ra `reproduced`, `not_reproduced`, `cannot_reproduce_here`, hoặc bác lời engine. Bác khi: test pass, lần có lần không, hết giờ, lỗi môi trường, thiếu dấu hiệu, hoặc có file sản phẩm bị đổi. Lệnh không qua shell, chỉ nhận lệnh test, chạy với môi trường đã bỏ token. |
| 4 | Xong | Action `fix`: từ chối khi chưa `reproduced`, trừ khi owner nói rõ là cứ sửa. Sau khi sửa host chạy lại đúng test đó; test bị sửa đi thì không đạt. |
| 5 | Xong | `judge` và `output` nhận verdict, lệnh và dấu hiệu do host đưa; lời engine mà host bác thì không được viết là đã tái hiện. |
| 6 | Xong | `reproduce` nằm trong `missingBranches` khi đáp án của owner có bước tái hiện. |
| 7 | Xong | `classify` (`coding-reproduce`, `coding-reproduce-reply`), `coding-reproduce`, `judge` (3 case), `output` (2 case), `intake/coding-reproduce-then-fix`. Luật ở host (không phải owner, tin group, trùng tin, tin lỡ) có unit test với `lark-cli` giả; chặn push có test trên tham số engine. |

### 8.1. Chạy thật trên `wellytalk-monorepo` (2026-12-25)

Case `om_local_assign_blank`, engine Claude Opus, worktree riêng tại `main@07c55f4`. Nhánh trên máy: `hango/fix/tai-hien-bang-test-workbench-mat-chi-tie`, chưa push.

- **Tái hiện: được.** Test bắn sự kiện gán thật vào store; host chạy hai lần, cả hai fail với `expected undefined to be '9101'`. Test chứng minh: khi `clearDetail` chạy lúc query đã có data thì `useContactDetail` không tải lại, màn hình trống. Test **chưa** chứng minh việc "chat đang chọn" bị lệch xảy ra thật; phần đó được giả lập.
- **Sửa: được.** Commit `df9578d51` trên cùng nhánh: hook tự tải lại khi chi tiết của chat đang mở bị xóa. Host chạy lại đúng test đó: fail 5/5 trước, pass 5/5 sau; cả 6 cổng đạt. `judge` vẫn yêu cầu engine chạy lại format, kiểu, và lint trên code cuối. Chưa thử trên trình duyệt thật.
- **Lỗi của host lộ ra:** pnpm luôn in `ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL` khi lệnh con thoát khác 0, và host hiểu nhầm là test không chạy được. Đã sửa, có test với đúng output đó.
- **Bị ngắt rồi làm tiếp: được.** Máy 16 GB đang swap 14 GB, ổ đĩa còn dưới 600 MB nên job bị dừng giữa chừng; "làm tiếp" nối đúng phiên cũ. Bản giao giờ dặn engine chỉ chạy test liên quan.
- **Lời hứa "sẽ báo khi xong" không đúng ở web và terminal:** SDK không cho tool nối tiếp phiên ở đó, và lỗi bị nuốt mất. Giờ chỉ DM hứa báo (`willReport`); phiên khác thì bot nói người dùng hỏi lại.
- **Không fetch được remote** (ngoài mạng công ty): `prepare` dừng, và giờ nói luôn bản có sẵn trên máy là commit nào, ngày nào để owner chọn.

## 9. Đổi hướng (2026-12-21): người dùng nhắn DM cho bot để giao việc

Owner muốn thêm một **cửa vào thứ hai**: thay vì chỉ có "nghe group → report → owner bảo sửa", người dùng nhắn thẳng cho bot trong DM Lark để giao việc ("điều tra lỗi này", "tái hiện", "sửa"). Bot chạy như một server local có port, luôn sẵn sàng trả lời.

### 9.1. Đã kiểm trên máy (2026-12-21)

- `lark-cli` 1.0.100 có event bus: `lark-cli event consume im.message.receive_v1 --as bot` stream NDJSON mỗi tin người dùng gửi **cho bot** (`chat_type` `p2p`/`group`, `chat_id`, `message_id`, `sender_id`, `content` đã render sẵn, `create_time`). `--dry-run` báo cả ba điều kiện đều `ok`: credential bot, event đã bật trên console, scope `im:message.p2p_msg:readonly` đã cấp.
- Khác với luồng hiện tại: `relay-runner.ts` **poll bằng user identity** mỗi 30 phút vì `im.message.receive_v1` chỉ dành cho bot. Ở luồng DM thì đúng là bot nhận, nên dùng được event realtime, không cần poll.
- Gửi trả lời: `report/deliver.ts` đã gửi DM bằng `lark-cli im +messages-send --as bot --user-id <open_id> --idempotency-key …`.
- SDK: channel `onStart` có `send(text, { continuationToken, deliveryId })` và `waitForCompletion()` trả `result`. Như vậy mỗi DM chat là một session, các tin sau nối tiếp cùng session.

### 9.2. Thiết kế đề xuất

```text
lark-cli event consume im.message.receive_v1 --as bot   (process con, NDJSON)
  -> channel `lark-dm` (bot/channels/lark-dm.ts, onStart)
       host: chỉ nhận chat_type=p2p; sender nằm trong allowlist; dedupe theo message_id (kv)
       -> send(prompt, { continuationToken: `dm:<chat_id>`, deliveryId: message_id, admission: "coalesce" })
       -> waitForCompletion() -> result
       -> lark-cli im +messages-send --as bot --chat-id <chat_id>   (trả lời đúng DM đó)
server: `agent-sdk dev --port 3000` (đã có `npm run dev:agent`), bật bằng LARK_DM_LISTEN=1
```

| Phần | Ở đâu | Ghi chú |
| --- | --- | --- |
| Nhận tin | Host (`bot/lib/dm-listener.ts`) | Spawn `lark-cli event consume`, tự khởi động lại khi process con chết (backoff như `RETRY_DELAYS_MS`) |
| Ai được giao việc | Host | Allowlist open_id (mặc định chỉ `LARK_OWNER_OPEN_ID`). Người khác nhận một câu từ chối cố định, không mở session |
| Tin trong group | Host | Bỏ qua (`chat_type=group`). Luật Phase 5 "không reply group" giữ nguyên |
| Idempotency | Host | `dm/seen/<message_id>` trong kv; event bus có thể giao lại |
| Hiểu yêu cầu | Prompt | Cửa ngõ chạy phòng như tin web (`classify` → specialist). Lệnh "tái hiện"/"sửa" là route của prompt, không phân loại bằng TS (AGENTS.md) |
| Gửi trả lời | Host | Chỉ gửi vào đúng `chat_id` p2p vừa nhận. `outbound-guard.ts` mở thêm đúng trường hợp này |
| Ảnh/file trong DM | Sau | Lần đầu chỉ text; ảnh dùng lại `larkImageDownloader` ở bước sau |
| Status | Channel route | `GET /lark-dm/status`: tiến trình con, tin gần nhất, lỗi |

### 9.3. Ảnh hưởng tới các bước §4

- Bước 2 ("lệnh DM gắn incident") đổi thành: **channel `lark-dm` + allowlist + dedupe + trả lời**. Lệnh không bắt buộc gắn incident: người dùng có thể giao việc mới hoàn toàn trong DM.
- Bước 3–5 (tái hiện, sửa, báo kết quả) giữ nguyên, nhưng được gọi từ session DM qua `repo-agent`. Job chạy lâu thì bot trả "đã nhận, đang chạy" rồi DM kết quả khi xong.
- Luồng nghe group cũ vẫn giữ, không đổi.

### 9.4. Rủi ro

- Server chạy trên máy owner: máy tắt hoặc ngủ thì bot im lặng. Event bus của lark-cli không giữ tin cũ quá lâu, nên khi khởi động lại phải đọc bù DM bằng `+chat-messages-list` theo `chat_id`.
- Ai DM được bot là quyết định an ninh: bot có quyền sửa code cục bộ. Mặc định chỉ owner.
- Nhiều tin liên tiếp trong lúc một lượt đang chạy: dùng `admission: "coalesce"`, không cắt ngang lượt đang chạy.

### 9.5. Đã chốt với owner (2026-12-21)

| Câu | Quyết định |
| --- | --- |
| Ai được giao việc | Chỉ owner (`LARK_OWNER_OPEN_ID`, không có thì user đang đăng nhập lark-cli). Người khác và tin group bị bỏ qua, **không trả lời**: bot vẫn chỉ DM owner |
| Port | Port riêng `4310`, đổi bằng `PRODUCT_OPS_PORT`; không dùng `3000` vì dự án khác cũng dùng. Script báo lỗi nếu port bận. Nhận tin không cần port: lark-cli tự kết nối ra Lark qua websocket |
| Phạm vi | Mở cả `repo-agent` ngay: session DM là phòng đầy đủ như tin trên web, gồm route `coding` |

### 9.6. Đã làm (2026-12-21)

- `bot/lib/dm-listener.ts`: spawn `lark-cli event consume im.message.receive_v1 --as bot`, tự chạy lại khi tiến trình con dừng (5s, 15s, 60s); chỉ nhận DM owner; dedupe `dm/seen/<message_id>`; mỗi chat DM là một session (`continuationToken` `dm:<chat_id>`, `admission` `coalesce`); trả lời bằng `larkDmSender` tới owner, cắt thành nhiều tin khi dài.
- `bot/channels/lark-dm.ts`: bật khi `LARK_DM_LISTEN=1`; status ở `GET /product-ops/v1/channels/lark-dm/status`.
- `npm run dm`: server ở port 4310 với `LARK_DM_LISTEN=1`.
- Đã chạy thật: listener `ready`, `feishu-websocket: connected`, đã biết owner. Chưa nhận DM thật nào lúc ghi.

- `/start` (hoặc `/new`): host tăng số phiên của chat (`dm/epoch/<chat_id>`), token session thành `dm:<chat_id>:<phiên>`; không gọi model. Không tự reset theo ngày: owner chủ động mở phiên mới.
- Tin tiến độ: khi lượt có bước thật (tool hoặc agent con), bot gửi một tin "Đang làm:" rồi **sửa tại chỗ** (`im +messages-edit`, tối đa mỗi 3s, tối đa 15 lần), dòng cuối "Xong sau Ns · N bước · token vào/cache/ra". Chuyện phiếm không có tin tiến độ. Agent con chỉ hiện ở mức "giao <tên>"; bước bên trong agent con chưa hiện.

Làm thêm sau đó:

- Ảnh và file trong DM (`42cf65b`).
- Đọc bù (2026-12-25): khi khởi động và mỗi lần tiến trình nghe chạy lại, bot đọc các tin DM từ mốc `dm/last`, lùi tối đa 24 giờ, qua cùng luật owner và dedupe. Lần đầu chưa có mốc thì chỉ ghi mốc.
- Trả lời vào một tin (2026-12-25): nội dung tin được trả lời đi kèm dưới dạng dữ liệu.
- Giới hạn repo (2026-12-25): `onlyRepos` trong `repo-agents.json`, áp cho mọi cửa vào, không chỉ DM.
