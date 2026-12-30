# Phase 6 — Đọc source BE + lịch sử commit để truy ra "lỗi nằm ở code nào"

> Soạn 2026-12-15, nhánh `phase-0-baseline`. Nối tiếp [phase-5-prep.md §8](phase-5-prep.md) (nhánh `source` + `source-search`).

## 0. Quyết định 2026-12-17 (thay thế các phần cũ bên dưới nếu mâu thuẫn)

- **Nguồn đọc:** clone sẵn ở `~/StackTechProjects` theo `repo-map.json` (BE đã đọc được qua `pick-repos.ts`; mục 1 "chưa khai repo BE" và "`extra: []` nên chưa đọc được BE" là lỗi thời). **Không** làm clone riêng `~/.product-ops/repos`, **không** token GitLab, **không** `fetch` ở phase này. Bước 0 và 1 cũ bỏ; bước 5 (GitLab API) hoãn.
- **Ref mặc định:** `origin/main` vừa fetch (không có thì `main` trên máy) cho mọi repo, kể cả `cs-helpcenter-rpc` (đang checkout `develop` nhưng có `origin/main`) và `wellytalk-monorepo` (đang checkout `stage`, có local `main`). Đọc bằng `git show`/`git grep <ref>`, không đọc working tree, không `checkout`. Provenance ghi `ref@sha7 + ngày commit`; fetch lỗi thì đọc bản có sẵn và ghi rõ là có thể cũ.
- **Bản deploy:** chưa có mapping thật; `in_deploy_ref` = `unknown` (hoặc suy từ tag, ghi rõ là suy ra).
- **FE bản mới chỉ là `wellytalk-monorepo`.** `wellytalk-frontend` không phải git repo, không nằm trong `repo-map.json`, bỏ.
- **Bản cũ:** không cần BE cũ; `old-backend` và `ai-agent` ghi "thiếu source". Mục 7 đã chốt: câu 3 = không.
- **Phạm vi lần này:** bước 2 (đọc theo ref), 3 (fingerprint + `git grep`), 4 (history) cùng `gitReadOnly` allowlist; sau đó 6, 8, 9. Hoãn: 5 (GitLab), 7 (FE↔BE) tới khi cần.

## 1. Mục tiêu và hiện trạng

**Mục tiêu:** từ một báo lỗi (thread, ảnh, log, stack) trả ra: (a) file:dòng và điều kiện trong code sinh ra triệu chứng, ở **BE lẫn FE**; (b) **commit** đã đưa dòng/điều kiện đó vào (hoặc đổi nó gần nhất) và PR/tác giả/ngày; (c) code đó **đã ở bản deploy chưa**; (d) điều chưa xác minh. Tất cả read-only, mọi file/commit nêu ra đều được host kiểm có thật.

**Đã có** (`bot/lib/investigate/branches/source.ts`, `source-search.ts`, `bot/lib/source-repos.ts`):

- `extractAnchors`: lấy `file:line` từ stack/đường dẫn trong thread, `gitLocator` đọc ±10 dòng bằng `git ls-files` + đọc file.
- Không có anchor thì model (sonnet, Read/Grep/Glob) tìm theo triệu chứng; `verifyPaths` đánh dấu đường dẫn bịa.
- `source-repos.json` có chỗ khai repo BE nhưng **`extra: []`**, nên chưa đọc được BE thật.

**Thiếu** (chính là phạm vi của plan này):

| Thiếu | Hậu quả |
| --- | --- |
| Chưa khai repo BE | Báo cáo chỉ nói được "logic nằm ở backend, chưa có code BE" |
| Chỉ đọc **working tree** (provenance tự ghi "không phải bản deploy") | Có thể đọc nhầm code chưa merge hoặc đã sửa sau khi lỗi xảy ra |
| Không có lịch sử git (blame, log, pickaxe) | Không biết lỗi do commit nào, không khoanh được "regression window" |
| Chỉ lấy anchor từ stack; không lấy chuỗi lỗi, mã lỗi, route, i18n key làm mốc tìm | Thread kiểu "hiện lỗi X" không có stack thì phải nhờ model đoán |
| `MAX_SEARCH_REPOS = 3`, một model/repo, không nối FE ↔ BE | Lỗi đi qua nhiều tầng (FE gọi API → BE trả mã) không được lần theo |

## 2. Thiết kế

### Nguồn đọc: clone riêng của bot + GitLab API

Công ty đẩy repo FE/BE lên GitLab. **Code và lịch sử đọc từ clone local riêng của bot; GitLab API chỉ lấy thứ git không lưu.** Không dùng thư mục làm việc của owner, không đọc code qua API.

| Cần gì | Nguồn |
| --- | --- |
| Tìm/đọc code, blame, `log -S`, `log -L` | Clone local |
| Commit thuộc MR nào, mô tả/thảo luận MR | `GET /projects/:id/repository/commits/:sha/merge_requests` |
| Bản đang deploy, pipeline | `environments`, `deployments`, `pipelines` (chỉ khi deploy qua GitLab CI) |

- Clone đặt ở `~/.product-ops/repos/<tên>`. Đọc ở worktree detached tại ref deploy.
- Kiểm tra bug: `fetch`, đọc đúng commit đang deploy. Fix bug: worktree + nhánh mới từ ref deploy, sửa, test, commit local. Tính năng mới: worktree từ nhánh phát triển chính.
- Token **chỉ đọc** (`read_repository`, `read_api`) do owner tự tạo và cấu hình, không dán vào chat, không ghi vào repo. Với token này bot không push được; owner xem lại rồi tự push và mở MR.
- Bắt đầu với 1–2 repo BE hay có lỗi và repo FE tương ứng.
- API lỗi hoặc thiếu quyền thì phần MR/deploy ghi `unknown`, phần đọc code vẫn chạy.

Nguyên tắc theo AGENTS.md: host lo **an toàn, kiểm chứng, truy vấn git tất định**; model chỉ đọc code và diễn giải. Không thêm dep.

```
thread/ảnh/log ──► (A) fingerprint ──► (B) định vị ──► (C) đọc hiểu ──► (D) lịch sử ──► (E) kiểm chứng ──► evidence `source`
                   needles tất định    git grep @ref     model Read/Grep   git blame/log    path+commit có thật
                                        + model fallback  (đã có)           (host chạy)      + đánh dấu bịa
```

### Hiểu hệ thống để tự chọn repo

Owner làm FE, không chỉ repo được, nên **bot không hỏi "repo nào"**. Căn cứ là [service-map.md](../service-map.md): hai hệ (WellyTalk mới / CS legacy), liên kết gRPC/Kafka giữa các service, bảng dấu hiệu → repo.

- Repo ở `/Users/hango/StackTechProjects` (BE trong `BE_Repo/`, FE ở ngoài). Đường dẫn này dùng để **phát hiện repo và lấy URL remote** (GitLab `git.stacktech.org`); code vẫn đọc ở clone riêng của bot.
- Chọn theo thứ tự: (1) hệ mới hay cũ, (2) URL → service và RPC qua `google.api.http` trong `proto-repo` (đúng phiên bản ở `go.mod`), (3) không có URL thì dùng bảng dấu hiệu hoặc `domain` của lỗi, (4) theo lời gọi trong code sang service kế, tối đa 3 nhảy.
- Báo cáo ghi đường đã đi (`workbench → cs-agent-rpc → cs-chat-rpc`) và lý do. Không chắc thì nêu 2 ứng viên, không hỏi lại. Thiếu source (BE legacy, AI agent) thì ghi rõ.
- Phần máy rút được của bản đồ (import proto client, URL theo service, Kafka topic) sinh lại bằng script để không cũ dần; phần diễn giải giữ tay.

### (A) Fingerprint — `bot/lib/source-trace/fingerprint.ts` (thuần, có test)

Rút "mốc tìm" có xếp hạng từ thread + evidence `image`/`log`: chuỗi thông báo lỗi nguyên văn (trong dấu ngoặc/ảnh), mã lỗi (`ERR_…`, `40012`), HTTP method + route + status, request/trace id, i18n key, tên field/enum, stack frame BE (Java/Go/Python/Node), thời điểm lần báo đầu (từ timestamp tin). Mốc quá chung (`error`, `failed`) bị loại; mỗi loại có trần số lượng. Mở rộng `extractAnchors` thay vì viết song song.

### (B) Định vị — `locate.ts`

1. **Tất định trước:** `git grep -n -F -e <needle>` trên **ref cố định** (xem (F)) cho từng repo, kể cả i18n JSON (chuỗi hiển thị) → ra key → grep tiếp key đó trong code. Route → handler: grep pattern theo framework (`@Get('/x')`, `router.get("/x"`, `@RequestMapping`…), cấu hình theo repo trong `source-repos.json`.
2. **Lần theo tầng:** URL FE → service → `internal/logic/**/<hàm>_logic.go` → client gRPC sang service kế (tối đa 3 nhảy), theo service map.
3. **Model fallback** (đã có) chỉ chạy khi grep tất định không ra hoặc quá mơ hồ (> N hit); nhận danh sách hit làm điểm xuất phát thay vì đọc từ số 0. Bỏ giới hạn 3 repo cứng bằng ngân sách thời gian/token.

### (C) Đọc hiểu

Giữ cách hiện tại (Read/Grep/Glob, read-only, output `Vùng code / Hành vi / Khớp triệu chứng / Chưa xác minh`). Thêm: yêu cầu nêu **hàm/class bao quanh** và **một bước caller**, vì lịch sử theo hàm (`git log -L :hàm:file`) hữu ích hơn theo file.

### (D) Lịch sử — `history.ts` (host chạy, không phải model)

Cho mỗi vùng code đã được model chỉ ra **và đã qua kiểm chứng**:

| Câu hỏi | Lệnh git (read-only) |
| --- | --- |
| Dòng này do commit nào | `git blame -L a,b --porcelain <ref> -- file` |
| Hàm này đổi những lần nào | `git log -L :<hàm>:file -n 5 --no-patch` hoặc `-L a,b:file` |
| Chuỗi/điều kiện này **xuất hiện từ khi nào** (kể cả bị dời file) | `git log -S'<needle>' --format=… -- <repo>` (pickaxe), `-G` cho regex |
| Có gì đổi trong cửa sổ trước lúc lỗi | `git log --since=<t0-14d> --until=<t0> -- <files>` |
| Commit thuộc PR nào | số `(#123)` trong subject / merge commit `git log --merges --ancestry-path` |
| Đã vào bản deploy chưa | `git merge-base --is-ancestor <sha> <deployRef>`; `git describe --contains`; `git tag --contains` |
| Xem nội dung commit nghi vấn | `git show --stat --format=… <sha>` + diff giới hạn dòng quanh vùng code |

Kết quả cô đọng mỗi vùng: `introduced_by` (sha7, ngày, subject, PR, tác giả — **bỏ email**), `last_changed_by`, `touched_in_window[]`, `in_deploy_ref: yes | no | unknown`. Diff chỉ lấy hunk chạm vùng code, cắt cứng độ dài, qua `redactSecrets`.

Hai chế độ kết luận, ghi rõ độ tin cậy: **"commit đưa vào"** (pickaxe/blame cho đúng một commit rõ) vs **"nghi vấn hồi quy"** (chỉ có commit đổi trong cửa sổ, chưa chứng minh nhân quả). Không bao giờ viết "do commit X gây lỗi" khi chỉ có tương quan thời gian.

### (E) Kiểm chứng — mở rộng `verifyPaths`

- `file:dòng` phải tồn tại **tại ref** (`git cat-file -e <ref>:<file>`, dòng ≤ số dòng), không chỉ ở working tree.
- Mọi hash trong câu trả lời model phải qua `git cat-file -e <sha>^{commit}`; hash không có bị thay bằng `[không thấy commit: …]`.
- Số liệu lịch sử trong evidence **do host sinh**; model không được tự điền phần này.

### (F) Ref và bản deploy

- Mỗi repo khai `remote`, `gitlabProject`, `deployRef`, `devRef` trong `source-repos.json`; đọc code bằng `git show <ref>:file` / `git grep <ref>`.
- Host **tự `git fetch`** trước mỗi lần điều tra vì clone là của riêng bot. Fetch lỗi thì dùng ref đang có và ghi rõ thời điểm fetch cuối.
- Bản deploy: ưu tiên sha từ GitLab `deployments` của environment production (đúng tại thời điểm báo lỗi, không chỉ bản mới nhất); không có thì dùng `deployRef`/tag và ghi là suy ra từ ref.
- Provenance ghi `ref@sha7 + ngày commit`; không khớp được bản nào thì ghi `không rõ bản deploy`.

### (G) An toàn

- Một wrapper `gitReadOnly(repo, args)` với **allowlist** subcommand (`grep, log, blame, show, cat-file, rev-parse, merge-base, describe, tag --contains, branch -r --contains, ls-files, diff`) và cờ bị cấm (`--output`, `-c`, `--exec`, `--ext-diff`, `--textconv` tắt qua `-c`… cố định ở wrapper). `execFile` (không shell), timeout, `maxBuffer`, `core.pager=cat`, bỏ hook/fsmonitor. Model **không** có Bash; không có quyền tự chạy git.
- `clone`, `fetch`, `worktree add` là việc của host ở module quản lý clone, chỉ tác động trong `~/.product-ops/repos`, không nằm trong wrapper đọc và model không gọi được. GitLab client chỉ dùng `GET`.
- Path phải nằm trong repo (đã có `realpath` guard); repo chỉ lấy từ `source-repos.json`.
- Nội dung code/commit/diff là **dữ liệu**; đã đi qua `redactSecrets` (thêm kiểm `.env`, key trong diff) và ghi chú rõ trong brief.
- Chỉ đưa vào DM owner như các evidence khác (luật Phase 5), không group.

## 3. Evidence trả về

Mở rộng `Finding` của nhánh `source` (excerpt vẫn text ngắn cho báo cáo, thêm phần có cấu trúc để judge/so candidate chấm):

```ts
{ repo, ref: "origin/main@a1b2c3d", file, line, symbol,
  behavior: "điều kiện/biểu thức quyết định",
  matchSymptom: "có|một phần|không rõ",
  history: { introducedBy?: Commit, lastChangedBy?: Commit, windowCommits: Commit[], inDeployRef: "yes"|"no"|"unknown" },
  needlesUsed: string[], verified: { paths: boolean, commits: boolean } }
```

Báo cáo (Phase 4) thêm một mục "Truy vết code": vùng code → commit/PR → đã deploy? → điều chưa chắc. Mục `Cách tìm` của candidate (PRD → Meegle → BE → FE) so được với `needlesUsed` và thứ tự repo đã lần.

## 4. Đánh giá — có đáp án mà không cần owner

1. **Benchmark từ lịch sử git của chính BE/FE:** lấy các commit `fix` (`git log --grep='^fix'`), dựng "báo lỗi" từ message/issue/PR, chạy truy vết trên **cha của commit fix** và kiểm: file tìm ra có nằm trong diff của commit fix không (hit@file), có nêu đúng hàm không, `introducedBy` có trùng commit mà `git log -S` trên diff fix chỉ ra không. Đây là số liệu lặp lại được, không cần dữ liệu khách.
2. **Candidate group** (§8 Phase 5): thêm hai dòng chấm — vùng code khớp `Kết luận`, và "đã tìm ở repo nào" khớp `Repo:`.
3. Test thuần cho fingerprint, wrapper allowlist, parser blame/log (fixture là repo git tạm tạo trong test), `verifyCommits`.

## 5. Các bước làm

| # | Việc | File chính | Xong khi |
| --- | --- | --- | --- |
| 0 | Bản đồ service (đã có; `proto-repo`, `go-common-tools` đã clone); owner tạo token chỉ đọc | `docs/service-map.md`, `source-repos.json` | cấu hình liệt kê repo kèm hệ, `deployRef`, `devRef`; không chứa token |
| 0b | Bộ chọn repo theo service map + script sinh lại phần máy rút được | `source-trace/route.ts`, `scripts/service-map.mjs` | bộ ca mẫu (URL, triệu chứng) ra đúng repo; bỏ trần `MAX_SEARCH_REPOS = 3` |
| 1 | Quản lý clone (`clone`, `fetch`, worktree đọc) + `gitReadOnly` allowlist | `bot/lib/source-trace/clones.ts`, `git.ts` | clone/fetch chạy với token chỉ đọc; test chặn `push`, `checkout`, `-c`, path `..` |
| 2 | Đọc theo ref thay vì working tree + ghi `ref@sha` vào provenance | `branches/source.ts` | evidence nêu ref/sha; thư mục làm việc của owner không ảnh hưởng kết quả |
| 3 | Fingerprint + `git grep` tất định + i18n key + route → handler | `source-trace/fingerprint.ts`, `locate.ts` | benchmark §4.1 đạt hit@file mục tiêu ở bước tất định |
| 4 | History: blame, `-L`, pickaxe, cửa sổ thời gian, `in_deploy_ref` | `source-trace/history.ts` | fixture repo: ra đúng commit đưa vào / đổi gần nhất |
| 5 | GitLab client chỉ `GET`: commit → MR, deployments | `source-trace/gitlab.ts` | test với phản hồi giả; API lỗi ra `unknown` |
| 6 | Kiểm chứng commit + gộp vào `sanitizeSearchAnswer`; model brief nhận hit làm điểm xuất phát | `source-search.ts` | hash bịa bị đánh dấu (test) |
| 7 | Lần theo FE ↔ BE (URL → service → RPC kế, tối đa 3 nhảy) | `locate.ts` | ca "visitor widget gọi API, BE trả mã" ra cả hai đầu |
| 8 | Mục "Truy vết code" trong báo cáo + judge chấm vùng code/commit | báo cáo Phase 4, `candidate/compare.ts` | `npm run candidate` có điểm cho mục này |
| 9 | Benchmark §4.1 chạy được bằng `npm run bench -- trace` và lưu lịch sử số liệu | `scripts/`, `cases/` | có bảng hit@file / introducedBy qua các lần chỉnh |

Fix bug và tính năng mới dùng chung clone này nhưng ghi code, nên đi theo hàng rào ở [phase-5-prep.md §3](phase-5-prep.md), chỉ chạy khi owner nhắn lệnh, không nằm trong pipeline điều tra.

Thứ tự: 0 → 0b → 1 → 2 → 3 → 4 (đã dùng được), rồi 5–9. Bước 0 chặn mọi thứ phía sau.

## 6. Ranh giới và rủi ro

- **Code đọc ≠ code đang chạy.** Không có mapping deploy thật thì luôn ghi `không rõ`; không suy ra từ "mới nhất trên main".
- `git blame` chỉ ra commit sửa dòng **gần nhất** (có thể chỉ là format/rename); dùng `-w -M -C` và ưu tiên pickaxe để tìm commit thật sự đưa điều kiện vào, vẫn ghi mức tin cậy.
- Lỗi do **dữ liệu/config/phiên bản dependency** không nằm trong code; "Khớp triệu chứng: không rõ" phải là kết quả hợp lệ, không ép ra file.
- Monorepo lớn: grep/blame có thể chậm → timeout + trần kết quả, báo "bị cắt" thay vì im lặng.
- Chi phí model: bước tất định chạy trước để giảm số lần gọi sonnet.

## 7. Còn mở (cần owner hoặc DevOps)

1. `proto-repo` và `go-common-tools` đã clone (2026-12-16); clone của bot cần gồm cả hai.
2. Production chạy tag `release-v*` mới nhất, hay xem theo GitLab environments? (hiện mới suy đoán)
3. Hệ CS cũ có cần truy lỗi phía BE không? Nếu có thì clone BE đó.
4. Log lấy qua [grafana-log-connector.md](grafana-log-connector.md); cần biết label Loki ứng với từng service để nối log → repo.

## 8. Tiến độ (2026-12-17)

Đã làm (trừ bước 5, hoãn vì cần token GitLab). Mã ở `bot/lib/source-trace/`, mỗi module có test.

| Bước | Trạng thái | Ghi chú |
| --- | --- | --- |
| 0b | Xong | Bộ chọn không còn cắt cứng ở 3 repo. Nhánh source grep tất định theo mọi repo có căn cứ trong ngân sách 90 giây; model fallback có ngân sách riêng tối đa 3 lượt. |
| 1 | Làm lại | `git.ts`: wrapper hai chế độ. `read` chỉ đọc; `work` thêm worktree/checkout/add/commit nhưng chỉ trong worktree dưới `workRoot`, nhánh mới phải là `product-ops/*`. `push`, `fetch`, `remote`, `config`, `--ext-diff` và `--textconv` bị chặn. `repo-agent.ts` chưa chuyển sang wrapper này. |
| 2 | Xong | `pin.ts`: worktree detached tại `origin/main` (không có thì `main`) dưới `~/.product-ops/read-trees`; fetch trước khi đọc, tối đa một lần mỗi 5 phút cho một repo (từ 30/12/2026); provenance ghi `ref@sha7 (ngày)`, fetch lỗi thì đọc bản có sẵn và ghi rõ. Pin lỗi làm evidence lỗi, không âm thầm đọc working tree. |
| 3 | Xong | `fingerprint.ts`, `locate.ts`: git grep tất định, lần khóa i18n sang code; có kết quả thì không gọi model. File và số dòng đều được host kiểm ở cây đã ghim. |
| 4 | Xong | `history.ts`: blame -w -M -C, pickaxe, cửa sổ 14 ngày, PR/MR từ subject, `in_deploy_ref` (unknown nếu không có deployRef), bỏ email, `verifyCommits`. |
| 5 | Hoãn | GitLab API (commit → MR, deployments). |
| 6 | Xong | `verifyCommits` nối vào câu trả lời của model trong nhánh `source`; mọi hash 7–40 ký tự hex đều được kiểm. Anchor từ stack/file cũng sinh lịch sử để đi vào mục truy vết của report. |
| 7 | Xong | `route.ts`: URL → `proto-repo` (`google.api.http`) → `internal/logic/**/<rpc>_logic.go` → lời gọi `svcCtx.<X>Client.<Rpc>` sang service kế, tối đa 3 nhảy. Thử trên BE thật: `/cs/v1/agent/12` → `cs-agent-rpc.UpdateAgent` → `passport.*`. Phía FE dựa vào grep route literal. |
| 8 | Xong | Báo cáo có mục `5b. Truy vết code` do máy dựng từ evidence (`PersonalReport.codeTrace`), model không viết số liệu git. Judge candidate thêm điểm `code` (vùng code khớp Kết luận, trừ một bậc nếu khẳng định "do commit X" mà chỉ nghi vấn). Chưa chạy `npm run candidate` để lấy số mới. |
| 9 | Xong | `npm run bench -- trace <repo-id...> [--limit N]`; số liệu nối vào `cases/trace-bench/history.ndjson`. |

Retest hardening 2026-12-17: `npm run validate` pass (chỉ warning credential local như trước), `npm run check` pass, `npm test` 224/224. Benchmark smoke 5 commit/repo: `cs-chat-rpc` ở chế độ `message+literal` đạt hit@file 4/4, top1 4/4, introducedBy 2/3; mẫu FE `wellytalk-monorepo` không có hit (0/2 mốc), được giữ trong lịch sử để không che điểm yếu của fingerprint trên mẫu nhỏ.

### Số liệu benchmark đầu tiên (15 commit `fix` gần nhất mỗi repo, tại `main`)

| repo | mốc từ | có mốc | hit@file | introducedBy khớp |
| --- | --- | --- | --- | --- |
| cs-chat-rpc | message | 0/15 | - | - |
| cs-chat-rpc | message+literal | 8/15 | 8/8 | 3/7 |
| cs-agent-rpc | message | 0/15 | - | - |
| cs-agent-rpc | message+literal | 5/15 | 5/5 | 4/5 |

Đọc đúng các số này:

- Message của commit fix là văn xuôi, không có chuỗi lỗi, mã lỗi hay route, nên fingerprint không rút được mốc nào (0/15). Điểm yếu thật hay chỉ do nguồn thử? Chưa biết: lời báo của người dùng khác message của dev.
- Lượt `message+literal` thêm chuỗi nằm trong dòng bị fix xóa. Nó lấy từ chính diff nên `hit@file` gần như tất yếu đúng; chỉ dùng để kiểm cơ chế (grep, blame, pickaxe chạy đúng), không phải đo chất lượng. Con số đáng nhìn là tỉ lệ có mốc (33–53%) và `introducedBy` khớp.
- Mẫu nhỏ (15 ca, 2 repo). `introducedBy` lệch ở những ca dòng bị fix xóa đã đổi nhiều lần: pickaxe cho commit cũ nhất chạm chuỗi, mà "dòng bị xóa" lấy đến commit cũ nhất, hai bên có thể lệch.

### Còn mở

- Mốc tìm cho báo lỗi thật (có ảnh, log): chạy `npm run candidate` và xem `code` có tăng không.
- Bản deploy: từ 2026-12-25 suy từ tag `release-vX.Y.Z` mới nhất trước lúc báo lỗi (`latestRelease` trong `history.ts`), ghi rõ là suy từ tag trên máy. Biết chắc thì vẫn cần GitLab API (bước 5).
- `repo-agent.ts` đã chuyển sang `runGit` (Phase 7, bước 1).

## 9. Đóng Phase 6 (2026-12-21)

Commit `a900f79` (source trace) và `155e4d0` (candidate gắn đáp án theo message id, 5 case owner ở [cases/candidate/expected.md](../../cases/candidate/expected.md): 3 case forward, 2 case `om_local_`). `npm run check` sạch, test 225/225.

Chưa chạy `npm run candidate` để lấy điểm `code`: owner sẽ chấm khi có thêm case. Chuyển sang sau:

- Bản deploy: đã có theo quy ước tag (2026-12-25); GitLab API vẫn chờ token.
- `repo-agent.ts` chuyển sang `runGit(..., {mode: "work"})`: thành bước 1 của [phase-7-prep.md](phase-7-prep.md).
- Pipeline không có nhánh **reproduce**. Case `om_local_assign_blank` cho thấy owner chứng minh giả thuyết bằng cách tái hiện thật, nên Phase 7 đưa bước này vào.
