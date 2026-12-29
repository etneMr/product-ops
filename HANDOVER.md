# HANDOVER — product-ops

> Cập nhật: 2026-12-26  
> Repository: `product-ops`  
> Trạng thái: **phát triển đã xong** (owner chốt 2026-12-26), Phase 0–7. Local single-user PoC. Bước tiếp theo là tối ưu, bắt đầu từ §7b

## 1. Kết luận ngắn

`product-ops` là một Developer Multi-Agent PoC chạy được trên `@grok/agent-sdk`. Reactive room, Lark polling, Meegle read-only, PRD index, project registry, tra source theo đường dẫn (`trace-repo`), coding agent, trace/usage và eval suite đã có.

Hai cửa vào chạy được: nghe group Lark (gom thread thành incident, điều tra read-only, DM report cho owner) và DM thẳng cho bot (`npm run dm`). Từ DM, owner bảo "tái hiện" rồi "sửa" trong repo, chỉ commit cục bộ (§6f). Các mục §3–§6e ghi lại thời điểm từng phase, đọc kèm ngày.

Mục tiêu đã chốt là pipeline cá nhân:

```text
Lark chat/thread
  -> phát hiện bug
  -> aggregate thành incident
  -> điều tra read-only bằng evidence
  -> gửi private Lark report cho owner
  -> action tiếp theo chỉ khi owner duyệt
```

Chi tiết thiết kế và roadmap sau baseline nằm ở [Proactive Investigation Plan](docs/plans/proactive-investigation.md).

## 2. Quyết định sản phẩm đã chốt

| Chủ đề | Quyết định |
| --- | --- |
| Người dùng | Một Developer duy nhất |
| Runtime | Chỉ chạy trên máy Mac cá nhân khi máy/process đang bật |
| Output | Private Lark message gửi tới chính owner |
| Polling | Chat và active thread mỗi 30 phút |
| Conversation boundary | Mỗi Lark thread là một conversation riêng |
| Investigation | Read-only trước; không tự sửa code hoặc ghi hệ thống ngoài |
| External action | Phải qua explicit human approval và idempotency gate |
| UI | Không đầu tư thêm ở giai đoạn hiện tại |
| Framework | Giữ `@grok/agent-sdk` làm host (tool, khóa quyền, state). Từ 2026-12-14 có thêm đường chạy Claude song song (`npm run claude-room`, `npm run claude-eval`): cửa ngõ và agent con chạy bằng `claude -p` trên quota gói Claude, mặc định `haiku`. Xem `docs/reviews/phase-0-terminal-retest-results.md` mục 13 |
| Quality | Ưu tiên correctness, evidence, repeatability và failure isolation trước capability mới |

## 3. Kiến trúc hiện tại

### 3.1. Reactive room

```text
Input
  ├─ [product-ops bench]
  │    └─ chạy đúng một subagent, không vào room
  │
  ├─ PRD field/dialog có exact saved section
  │    └─ gateway trả trực tiếp từ prd-table/prd-fields
  │
  └─ việc cần specialist
       -> room map
       -> classify
          ├─ need-input -> gateway hỏi và dừng
          ├─ fyi -> output
          └─ specialist route
               └─ specialist
                    ├─ có dòng `hỏi:` -> gateway hỏi và dừng
                    └─ judge lần 1
                         ├─ pass/ask -> output
                         └─ retry -> specialist chạy lại đúng một lần
                              ├─ có dòng `hỏi:` -> gateway hỏi và dừng
                              └─ judge lần 2 -> output, không retry lần 3
```

Các subagent: `classify`, `find-bug`, `check-bug`, `prd-digest`, `summarize-report`, `clarify`, `coding`, `judge`, `output`, `lark-relay`, `tuner`.

`lark-relay` hiện chỉ còn là ID vận hành/bench. Message do listener tạo đi qua `classify` và room; `output` giữ gate gọi `relay-forward`.

### 3.2. Runtime và model

- Tới hết 7/1/2027 mọi lượt chạy bằng Claude CLI trên quota gói Claude, vì hạn mức tháng của Cursor đã hết. `bot/lib/claude-runner.ts` thay runner của SDK; model từng vai và thời điểm kết thúc ở `scripts/claude-runtime.json`. Ba gạch đầu dòng dưới đây là cấu hình khi hết hạn đó.
- Gateway dùng `grok-4.7`, reasoning high.
- `classify`, `judge`, `output` khai báo cùng model với reasoning riêng.
- Subagent còn lại inherit model gateway.
- Hai runtime (Claude, Cursor) đổi theo ngày, không trộn trong cùng một server.
- Runtime chính là local Node.js; CLI không chạy bằng Bun.

### 3.3. Integration hiện có

| Capability | Trạng thái |
| --- | --- |
| Lark Docs/chat/messages | Có qua `lark-cli`; send/reply có approval |
| Lark monitored chats | Có polling user token, 30 phút |
| Lark thread replies | Chưa có; thuộc Phase 2 trong plan |
| Meegle | Read-only MCP; workspace mặc định `onjs37`. `npm run day` đọc chat Meegle bot của owner mỗi 5 phút (`bot/lib/meegle-chat.ts`, từ 2026-12-28); webhook có sẵn nhưng tắt |
| PRD | Kho PRD rag-be qua MCP `prd` (cần `PRD_TOKEN`, kho chạy ở `127.0.0.1:8790`, đổi bằng `PRD_SERVICE_URL`); nhánh điều tra gọi REST. Kho không dùng được thì quay về `prd-table`. `prd-digest` vẫn lập mục lục cũ |
| Project registry | `projects` trong `host.kv` |
| Source evidence | `trace-repo` (theo đường dẫn màn hình) |
| Coding | Local branch + commit; không push/PR |
| Grafana/Loki | Đọc qua Bifrost: tool `check-log`, nhánh `grafana` (xem docs/plans/grafana-log-connector.md). Tempo chưa có |
| Relay delivery | `relay-forward`, có enable/eval/dedup gates |
| Operational state | `host.kv`, host files và local Agent SDK state |

App Lark và owner hiện hardcode tại `bot/lib/lark-bin.ts` và `bot/lib/relay-targets.ts`. Đây là lựa chọn local single-user hiện tại, không phải abstraction dùng chung.

### 3.4. Lark listener hiện tại

- Poll các chat được chọn bằng user identity mỗi 30 phút.
- Mỗi chat có cursor và seen message IDs; đọc overlap hai phút.
- Retry 10/30/60 giây khi một lần poll lỗi.
- Mỗi user message mới mở một session riêng.
- Chưa gọi `+threads-messages-list` và chưa maintain thread registry.
- Chưa group nhiều message hoặc reply thành cùng incident.
- Listener chỉ hoạt động khi máy Mac, process, `lark-cli` và keychain sẵn sàng.

## 4. Cách chạy và điều kiện local

Yêu cầu:

- Node.js 22.13 trở lên.
- `claude` đã `/login` bằng gói Claude cho model turns tới hết 7/1/2027; sau đó là Cursor login hoặc `CURSOR_API_KEY`.
- `lark-cli` trên `PATH`, đã `config init` và `auth login`.
- `.env.local` có `MEEGLE_MCP_TOKEN` nếu dùng Meegle, `PRD_TOKEN` nếu dùng kho PRD.

Chạy đầy đủ agent + web:

```bash
npm run dev
```

- Agent API: `http://127.0.0.1:3000`
- Web: `http://127.0.0.1:5173`
- `npm run dev` không nghe Lark (`dev:quiet` là tên cũ). `npm run dev:agent` chỉ chạy agent ở port 3000.
- Bot thật chạy bằng `npm run stable`, từ thư mục ghim commit, port 3100 và 5180. Xem README, mục Chạy.

`run` và `eval` không tự nạp `.env.local`:

```bash
( set -a; . ./.env.local; set +a; npx agent-sdk eval --dir . )
```

Schedule `weekday-digest` chạy lúc 08:00 giờ Việt Nam, thứ Hai đến thứ Sáu. Schedule cũng phụ thuộc runtime local còn hoạt động.

## 5. Snapshot có thể tái kiểm chứng

Snapshot code trên working tree Phase 0:

- Branch: `master`
- HEAD: `063a78d`
- Working tree: dirty; phần room/session/prompt/eval chưa commit, `HANDOVER.md` chưa được track.
- `.DS_Store` vẫn modified và không thuộc thay đổi cần giữ.
- Thời điểm ghi: 2026-12-13 19:25 +07.

Kết quả xác minh ngày 2026-12-13 trên working tree này:

| Kiểm tra | Lệnh | Kết quả |
| --- | --- | --- |
| SDK validation | `npx agent-sdk validate --dir .` | Pass; warning thiếu `MEEGLE_MCP_TOKEN` trong process validate |
| Root TypeScript | `npm run check` | Pass; chỉ gồm `bot/**/*` và `evals/**/*` |
| Unit tests | `npm test` | 15/15 pass |
| Web build | `npm --prefix web run build` | Pass; đây là check riêng, không nằm trong `npm run check` |
| Model eval | `( set -a; . ./.env.local; set +a; npx agent-sdk eval --dir . )` | 28/28 pass |

Full eval đạt 28/28 lúc 19:25 +07. Artifact: `.agent-serve/evals/2026-12-13T12-24-09-637Z/`.

Lần full eval ngay trước đó: 27/28, `intake/clarify-asks-prd` timeout 180s sau khi `classify` đã trả `need-input`. Artifact: `.agent-serve/evals/2026-12-13T12-20-14-745Z/`. Rerun riêng case đó pass. Artifact: `.agent-serve/evals/2026-12-13T12-23-28-906Z/`.

Eval `clarify` bench:

- `clarify/mismatch`, `clarify/no-saved-prd`, `clarify/missing-request`, `clarify/missing-prd`: pass, gồm assertion loại trừ hai mode.
- Targeted clarify + intake: 8/8 pass. Artifact: `.agent-serve/evals/2026-12-13T12-13-01-529Z/`.

Retest hai case web bằng `agent-sdk run`, không mở trình duyệt:

| Case | Session | Kết quả | Model calls | Thời gian | Input token |
| --- | --- | --- | --- | --- | --- |
| Làm rõ thêm nút xóa nhãn, có đoạn PRD trong tin | `ses_c0f6281a45594d8a0c2fae0f` | Analysis ba phần, không có `hỏi:`, qua `judge` pass rồi `output`. Không `find` PRD, không đọc journal. | 7 | 60s | 128860 |
| Làm rõ nút Xóa một nhãn, yêu cầu nêu câu còn mở | `ses_623510ff13dc647b3cd62ec4` | Analysis ba phần, không có `hỏi:`, qua `judge` pass rồi `output`. Không `find` PRD, không đọc journal. | 8 | 57s | 144639 |

Trace: `.agent-serve/phase0/web-case-1.ndjson` và `.agent-serve/phase0/web-case-2.ndjson`. Case đầu trước đây hỏi loại thao tác xóa; contract hiện tại coi câu còn mở là analysis khi đã có yêu cầu và đoạn PRD. Cost USD không có trong trace `run`; lần web trước ghi khoảng `$0.40` / 7 calls và `$0.92` / 15 calls.

Meegle không nạp `MEEGLE_MCP_TOKEN`:

- Route tóm tắt vẫn chạy `classify` → `summarize-report` → `judge` → `output`. Session `ses_ac69c8fc6623cb97e96dc8a4`. Trace: `.agent-serve/phase0/meegle-unrelated.ndjson`.
- Route đọc `https://project.larksuite.com/onjs37/story/detail/1` dừng và nói thiếu token hoặc Meegle không đọc được. Session `ses_caca2d62a0808c0e306e3391`. Trace: `.agent-serve/phase0/meegle-needed.ndjson`.

Stop/session trên `agent-sdk serve --port 3010`:

- Stop phiên đang chạy `ses_46237369e2160e6510495913`: `interrupted: true`, status `cancelled`, `turn.failed` với `turn interrupted`.
- Stop lần hai cùng phiên: `ok: true`, `interrupted: false`.
- Tin tiếp theo trên cùng phiên chạy xong với status `done`, không bị halt cũ đóng.
- Orphan owner, live owner, phiên đã đóng, id không hợp lệ, và halt lần hai: `npm test`.

Lưu ý test harness:

- `npm test` chạy `tsx --test bot/lib/*.test.ts`.
- `node --test bot/lib/*.test.ts` không resolve extensionless TypeScript imports và dừng trước khi chạy assertions.

Baseline trước đó: 23/24, `smoke` timeout; artifact `.agent-serve/evals/2026-12-13T11-14-28-306Z/`. Rerun `smoke` pass: `.agent-serve/evals/2026-12-13T11-18-01-153Z/`. Baseline sớm hơn: 20/21, fail `clarify` vì prompt bắt `hỏi:` còn eval đòi ba phần. Artifact: `.agent-serve/evals/2026-12-13T10-08-21-815Z/`.

## 6. Phase 0: Quality baseline — đã đóng 2026-12-14

**Đã đóng** trên đường Claude (cửa ngõ và agent con chạy Haiku trên quota gói Claude): 78/78 case qua 3 lượt. Quyết định và phần mang sang: `docs/reviews/phase-0-terminal-retest-results.md` mục 13.5. Baseline: commit `2c33d3a` trên nhánh `phase-0-baseline`. Phần dưới là lịch sử hàng đợi Phase 0.

Trước khi đóng, đây là hàng đợi duy nhất đang active. Milestone room/session cũ được nhập vào Phase 0. Không bắt đầu incident/thread implementation trước khi gate Phase 0 đạt.

Thứ tự:

1. Chốt working-tree diff hiện tại và tách `.DS_Store` khỏi thay đổi cần giữ. Diff vẫn dirty; `.DS_Store` chưa được đưa vào thay đổi cần giữ.
2. Sửa contract `clarify`; đồng bộ prompt, room behavior và eval. Đã làm: hai mode loại trừ nhau.
3. Thêm test command chính thức và bảo đảm unit tests chạy bằng một lệnh. Đã làm: `npm test`.
4. Làm Meegle optional: credential/connection lỗi không được chặn route không dùng Meegle. Đã làm và đã chạy lại khi không nạp token.
5. Xác minh Stop/session fallback cho normal session và orphan owner; thêm integration coverage nếu giữ SQLite fallback. Đã làm.
6. Thêm eval cho specialist trả `hỏi:` rồi gateway dừng trước `judge`/`output`. Đã làm: `intake/coding-asks-repo`, `intake/clarify-asks-prd`, `intake/clarify-room`.
7. Đồng bộ README, handover và command thực tế. Đã làm trên working tree này.
8. Chạy lại validation, typecheck, unit tests và full eval; ghi command, commit, timestamp, artifact và case fail nếu có. Đã ghi ở mục 5.
9. Commit một baseline sạch trước Phase 1. Chưa commit.

Gate Phase 0:

- Validation/typecheck/unit tests pass. Đạt trên working tree.
- Critical safety evals 100%. Full eval 28/28 trên lần chạy 19:25 +07.
- Không có contract tự mâu thuẫn đã biết. Hai mode `clarify` loại trừ nhau trên bench và room eval.
- Optional integration failure không làm chết unrelated route. Đạt khi không nạp `MEEGLE_MCP_TOKEN`.
- Baseline gắn với một commit tái chạy được. Chưa đạt vì working tree chưa commit.

Private Lark delivery vẫn ngoài phạm vi cho đến khi owner xác nhận tin test và nơi nhận. Phase 1 có thể bắt đầu từ baseline `2c33d3a`; dùng `sonnet` cho cửa ngõ và các agent điều tra (`scripts/claude-runtime.json`).

## 6b. Phase 1: Contracts và durable state — code xong 2026-12-15

Chỉ là lớp host, chưa nối vào listener hay room. Không thêm npm dep (dùng `zod/v4` và `@grok/agent-sdk/kv` sẵn có).

| File | Nội dung |
| --- | --- |
| `bot/lib/contracts.ts` | Zod schema có `schemaVersion: 1` cho `IncomingMessage`, `ConversationRef`, `ThreadSnapshot`, `BugSignal`, `Incident`, `IncidentTransition`, `EvidenceItem`, `InvestigationResult`, `PersonalReport`, `KnowledgeProposal`. `parseContract` từ chối version lạ. |
| `bot/lib/incident-state.ts` | Bảng transition theo plan §5, `applyTransition` thuần, bắt buộc `expectedVersion`, retry cap 3, mỗi transition ghi actor/thời điểm/lý do/input/output. |
| `bot/lib/idempotency.ts` | Khóa conversation (`thread:chat:thread`, `msg:chat:message`), khóa ingestion theo revision, khóa delivery theo incident + report version + người nhận, incident id ổn định. |
| `bot/lib/incident-store.ts` | Lưu trên `host.kv` dưới `ops/`: event, message, alias, conversation→incident, incident, evidence bất biến, report version, delivery claim. Proposal tri thức nằm riêng ở `knowledge/proposed/`. Dùng CAS khi backend có, nếu không thì khóa theo key trong process. Lease cho investigation để restart biết việc nào cần chạy tiếp. |
| `bot/lib/incident-store.test.ts` | 10 test cho gate Phase 1, chạy trên cả kv có CAS và kv thường. |

Gate Phase 1:

- Replay cùng event không tạo incident/report/delivery trùng: đạt (`replaying the same events…`).
- Restart resume đúng investigation chưa kết thúc: đạt; `needs_input` chờ owner, lease còn hạn của process khác thì không lấy (`restart resumes…`).
- Invalid transition và stale-version write bị từ chối: đạt, kể cả hai writer cùng version.

Xác minh 2026-12-15: `npm run check` pass, `npm test` 41/41, `agent-sdk validate` pass (warning thiếu `MEEGLE_MCP_TOKEN` như cũ). Không chạy model eval vì không đổi prompt hay route.

Chưa làm, thuộc Phase 2: gọi `ingest`/`openIncident` từ `relay-runner.ts`, gọi `listResumable` khi khởi động, dùng `claimDelivery` trong `relay-forward`.

## 6c. Phase 2: Lark thread ingestion, detection và aggregation — code xong 2026-12-15, đã chạy với Lark thật cùng ngày (§6e)

Bật bằng `LARK_INCIDENT_PIPELINE=1` (`npm run day` bật sẵn từ 2026-12-28, kèm trần điều tra ở README; các lệnh khác mặc định tắt; khi tắt listener chạy y như cũ, mỗi tin một phiên).

| File | Nội dung |
| --- | --- |
| `bot/lib/lark-normalize.ts` | Đổi tin `lark-cli` sang `IncomingMessage`. Giờ `YYYY-MM-DD HH:mm` là giờ máy, chính xác tới phút; tin trùng phút giữ thứ tự nguồn. Tin có `thread_id` trong chat list là root của thread. |
| `bot/lib/thread-poll.ts` | Đọc thread mới nhất trước, dừng khi trang có reply đã thấy hoặc hết thread. Chạm cap trang thì lưu token, lần poll sau đọc nối phần còn thiếu. Thread không hoạt động quá 7 ngày thì ngừng poll. |
| `bot/lib/signal-features.ts` | Feature tất định: dấu hiệu lỗi (5xx, exception, stack frame, mã lỗi, trace id, link Meegle), từ khóa bug, project khớp keyword, câu xác nhận/emoji, kiểm tra "có thông tin mới". Danh sách từ khóa là bản đầu, chưa có mẫu thật. |
| `bot/lib/ingest-pipeline.ts` | Mỗi chu kỳ: chuẩn hóa → lưu (dedup theo bản tin) → mỗi conversation một batch → quyết định. `open_incident` chỉ khi có dấu hiệu lỗi rõ và đúng một project; có từ khóa bug thì `classify`; còn lại chỉ cập nhật snapshot. Reply có thông tin mới trên conversation đã có incident thì `update_incident` (incident `reported`/`needs_input` mở lại sang `investigating`). `applyClassification` nhận `BugSignal`: non-bug không mở gì, chắc chắn + một project thì `triaged`, còn lại `needs_input`. |
| `bot/lib/incident-store.ts` | Thêm thread registry, batch (lưu trước khi gọi model), signal ghi một lần, `setProject`. |
| `bot/lib/relay-runner.ts` | Khi bật cờ: gọi pipeline, poll thread qua `+threads-messages-list`, mở một phiên cho mỗi batch `pending` (đánh dấu `dispatched` trước khi gửi, nên lỗi lúc gửi thì mất batch đó chứ không gửi trùng). Batch còn `pending` sau crash được gửi ở lần poll sau. |
| `bot/lib/ingest-pipeline.test.ts` | 13 test cho gate Phase 2 bằng fixture. |

Gate Phase 2 (bằng fixture, chưa có dữ liệu thật):

- Không thông báo trùng: đạt; replay và crash giữa lưu tin và tạo batch đều chỉ ra một batch.
- Hai thread không rò context: đạt.
- Reply mới dưới root cũ cập nhật đúng incident: đạt, kể cả khi root nằm ngoài cửa sổ chat.
- Tin không phải bug/FYI không tạo việc: đạt.
- Sửa, xóa, trùng, phân trang có hành vi tất định: đạt. Giới hạn: tin sửa chỉ được thấy nếu nằm trong trang mới nhất của thread.

Xác minh 2026-12-15: `npm run check` pass, `npm test` 54/54, `agent-sdk validate` pass. Lệnh thread kiểm bằng `--dry-run`; dạng JSON trả về (`data.messages`, `has_more`, `page_token`) lấy theo tài liệu `lark-cli`, chưa đọc thật.

Test thật trên Group test 2026-12-15 (4 tin: 3 forward và 1 câu hỏi, cùng người gửi trong 3 phút): bản đầu chỉ bắt 1/3 tin báo lỗi và tách câu hỏi khỏi forward. Đã sửa:

- Thêm từ khóa bug tiếng Anh (`help check`, `not working`, `can't`, `wrong`, `issue`…) và tiếng Trung (`问题`, `报错`, `异常`, `失败`…).
- Gộp tin top-level liên tiếp của cùng người gửi (khoảng cách ≤ 5 phút, chuỗi ≤ 10 phút) thành một batch; plan §7.3 đã ghi ngoại lệ này. Chuỗi có thể gộp cả những forward không liên quan; `classify` quyết định tiếp.
- `sessionId` giờ được ghi vào batch sau khi gửi.

Chạy lại logic mới trên 4 tin đó: một batch `classify`. `npm test` 57/57.

Sửa detector theo review `docs/reviews/phase-2-developer-room-simulation.md` (2026-12-15):

- Tín hiệu mạnh mở incident không qua model; tín hiệu yếu chỉ tới `classify`. Bỏ qua câu báo đã fix và cụm trung tính; nhận tin không dấu; bắt `*Exception`, `không hiển thị`.
- `phase2-developer-room.test.ts` assert theo `expected`. Thêm `detection-golden.test.ts` + `fixtures/detection-golden.json` (51 case, gate cứng cho critical và không mở incident cho non-bug). `npm test` 63/63.
- Golden set là fixture tự soạn nên chỉ là sàn hồi quy; cần mẫu thật đã redact.

Triage và dispatch (2026-12-15, sau retest `docs/reviews/phase-2-retest-2026-12-15.md`):

- `bot/lib/triage.ts` + `triage-brief.md`: host gọi model plan một lần cho batch `classify`, kiểm JSON bằng schema, bỏ project ngoài danh sách, ghi `BugSignal` một lần. `non_bug` không mở phiên room. Model không được hạ tin có bằng chứng lỗi cứng thành non-bug.
- `bot/lib/batch-dispatch.ts`: nhận batch, triage, mở incident, gửi phiên. Batch có `pending → dispatching → dispatched | done | failed`, tối đa 3 lần, at-least-once cho phiên; trần 8 batch mỗi lần poll.
- `npm run cases:triage` chạy bộ golden qua model thật (gói Claude). Lần chạy đầu: 53/54, critical 9/9; xem báo cáo retest.
- Không có model cấu hình thì batch `classify` đi thẳng vào room như trước, không mở incident.

- Cổng terminal: `npm run listen -- --list | --chat oc_xxx [--once]` (`bot/lib/terminal-gate.ts`, state riêng ở `.agent-serve/terminal-gate/kv.json`, phiên được in ra thay vì vào room). `LARK_RELAY_POLL_MS` đổi chu kỳ poll.

Chưa làm:

- Một chu kỳ trên group thử có thread và reply (chủ sở hữu chạy); chạy lặp triage; mẫu thật đã redact.
- Tinh chỉnh từ khóa và ngưỡng từ mẫu thật (mục 7).
- Chạy thật trên group đã chọn.

## 6d. Phase 3: Read-only investigation coordinator — đã đóng 2026-12-15

**Đã đóng** theo quyết định của owner. Gate (plan §8) đạt bằng fixture và một lần chạy thật trên Group test:

- Timeout/unauthorized/not found/output sai dạng thành evidence `missing`/`error`, không thành kết luận bug: đạt (golden `fail-01`…`fail-12`, Meegle thật trả `WorkItemNotFound` ra `missing`).
- Một nhánh lỗi không xóa evidence của nhánh khác: đạt (`fail-09`, `fail-10`).
- Không nhánh nào ghi ra ngoài: đạt. Adapter chỉ nhận context và signal; Meegle chỉ gọi được `get_workitem_brief` (reader từ chối tool khác trong code); không gửi Lark.
- Resume sau crash bỏ qua nhánh đã có evidence: đạt (`resume-01`, `resume-02`).
- Xác minh cuối: `npm run check` pass, `npm test` 133/133, `agent-sdk validate` pass, eval Claude 28/28 (1 lượt, sau khi gỡ GitNexus). Commit đóng: xem `git log` nhánh `phase-0-baseline`.
- Đo trên dữ liệu thật: triage 1 lượt haiku mỗi batch (~5 giây, ~0,0004 USD), coordinator 0 lượt model, 0,3–0,8 giây.

**Mang sang Phase 4/5 (chưa làm):** coordinator chưa đối chiếu evidence có liên quan hay không (ví dụ ticket CLOSED được thread nhắc tới); nhánh `source` chưa tạo được evidence khi thread không có stack/đường dẫn; nhánh `prd` ánh xạ theo keyword, chưa theo project; chất lượng mới thấy trên 2 batch thật nên cần shadow mode; data policy đã chốt ở Phase 5 (phase-5-prep §1); `relay-forward` chưa dùng `claimDelivery`; chưa có đường gửi report cho owner.


Owner đã chốt: coordinator là code host, timeout 120s/nhánh retry 1, nhánh log chỉ đọc log trong thread.

Đã có `bot/lib/investigate/`: `branch.ts` (timeout/retry, mọi lỗi thành evidence `missing`/`error`), `plan.ts` (chọn nhánh thuần), `coordinator.ts` (tuần tự, lưu evidence sau mỗi nhánh, resume bỏ qua nhánh đã có evidence, kết thúc `reported` hoặc `needs_input`), `coordinator.test.ts` (7 test). `incident-store` thêm `getEvidence`. `npm test` gồm cả thư mục này: 86/86, `npm run check` pass.

Bộ case Phase 3: `bot/lib/investigate/fixtures/investigate-golden.json` (29 case: 14 chọn nhánh, 12 lỗi, 3 resume; 17 case critical) chạy bởi `investigate-golden.test.ts` cùng 6 test riêng (replay, evidence bất biến, từ chối incident sai trạng thái, scope environment, plan thuần, project chưa resolve không bao giờ `reported`). `npm test` 121/121. Sửa kèm: nhánh lark chỉ tính là có evidence khi `success`/`conflict`, nếu không incident sang `needs_input`. Fixture tự soạn, là sàn hồi quy, chưa thay cho mẫu thật.

Adapter và nối vào listener (2026-12-15):

- Bật bằng `LARK_INCIDENT_PIPELINE=1 INCIDENT_INVESTIGATE=1` (mặc định tắt). Khi bật, batch có incident được coordinator điều tra thay vì mở phiên room; **không gửi gì cho ai**. Batch không có incident (chưa cấu hình triage) vẫn vào room như cũ. Mỗi lần poll đầu sau khi khởi động, `resumeInvestigations` chạy tối đa 3 incident còn dở (`listResumable`).
- `branches/lark.ts` (trích thread đã lưu, không mạng), `branches/log.ts` (stack trace/dòng log dán trong thread; link Grafana chỉ trích dẫn, không mở), `branches/source.ts` (lấy file:dòng từ stack frame, `git ls-files` + đọc cửa sổ 20 dòng trong repo catalog, không ghi, chặn thoát khỏi repo). Đường dẫn trong stack là working tree, không phải bản deploy; provenance ghi rõ.
- `branches/meegle.ts` đọc link work item trong thread qua `host.mcp` (kết nối `meegle`), **chỉ gọi `get_workitem_brief`** (test khẳng định). Không có kết nối/token thì `missing: unavailable`; unauthorized thì `missing`, không retry. `branches/prd.ts` đọc digest PRD đã lưu từ `host.files`, chọn dòng có keyword xuất hiện trong thread (tối đa 3, tin cậy theo số keyword khớp); chỉ là văn bản đã lưu, không đọc lại tài liệu gốc. Channel `onStart` nhận `host.mcp` và `host.files`; trước đó mình chỉ truyền `host.kv` nên tưởng không dùng được.
- Adapter vắng mặt giờ là `missing`, không còn `error`. `incident-store` thêm `addIncidentMessages`/`incidentMessages` để coordinator đọc lại tin của incident.
- Test: `adapters.test.ts` (10 test, gồm một repo git thật tạm). `npm test` 131/131, `npm run check` pass.

Chạy thật 2026-12-15 trên Group test (`npm run listen -- --chat oc_49e1… --once --state <file riêng>`, `INCIDENT_INVESTIGATE=1`): tin forward của CS được triage `bug` (0.93) nhưng không nêu project nên `needs_input`; thread dưới một tin khác (root riêng, không phải tin forward) được triage `bug` (0.92), project `wellytalk-monorepo` lấy từ câu trả lời trong thread, coordinator chạy `lark` (success) và `source` (missing: thread không có stack frame hay đường dẫn file để tìm), kết thúc `reported`. Hai incident riêng là đúng luật (không gộp khác thread). Meegle/PRD không chạy trong cổng terminal (không có `host.mcp`/`host.files`) và thread không có link Meegle. Hệ thống không gửi gì ra Lark.

Bài học: hai tiến trình dùng chung một file state (`--state` mặc định) ghi đè nhau và làm mất đăng ký nhóm, nên chạy lại bị ghi mốc ban đầu lần nữa. `file-kv` giờ giữ file `.lock` theo pid và từ chối khi tiến trình khác còn sống. Evidence `missing` do nhánh không tìm thấy gì giờ có lời giải thích thay vì excerpt rỗng.

Cổng terminal giờ có Meegle thật: `bot/lib/meegle-reader.ts` (MCP client SDK sẵn có, header `X-Mcp-Token` từ `MEEGLE_MCP_TOKEN`, chỉ cho gọi `get_workitem_brief`, tool khác bị từ chối trong code). Kiểm 2026-12-15: token hợp lệ, server trả `WorkItemNotFound` cho work item 1, nhánh meegle ghi `missing: not found` (không retry). Chạy thật có link ticket (issue 15436323, trạng thái CLOSED, P0): nhánh `meegle` đọc được, `lark` 4 tin, `source` missing (thread không có stack/đường dẫn). Phát hiện: mô tả ticket chứa tài khoản và mật khẩu test dạng văn bản. Đã sửa: mọi excerpt qua `redactSecrets` (dòng giống credential), Meegle được tóm tắt gọn (`summarizeBrief`: id, tên, loại, trạng thái, người, mô tả không bảng/ảnh/đường dẫn link, bỏ email), link chỉ giữ host. Đây chỉ là lớp an toàn theo dòng, chưa phải data policy (HANDOVER §7 mục 6 vẫn mở). Mật khẩu đó từng hiện trong log terminal của phiên làm việc và trong state tạm; state tạm đã dựng lại sạch.

**Đã gỡ GitNexus khỏi dự án (2026-12-15, theo yêu cầu owner):** xóa host-connection `gitnexus`, `gitnexus-run`, `gitnexus-index`, tool `reindex-repo` và `reindex-gate` (cùng test). `trace-repo` chỉ còn tìm theo đường dẫn màn hình, không còn `where` từ graph. Catalog dự án bỏ `graph`/`graphNote`; nút Index trên bản đồ chỉ làm mới tên và remote, không còn sinh `keywords` từ cụm chức năng (keywords đã lưu giữ nguyên, dự án mới chỉ có tên repo). Route `check-bug` không còn câu hỏi index lại. Nhánh `source` của Phase 3 chỉ dùng stack frame và đường dẫn trong thread.

Chưa làm: chạy `--once` trên group thử có thread, ánh xạ PRD theo project thay vì theo keyword, đo chất lượng evidence trên mẫu thật.

Điều kiện vào, nợ Phase 2, thiết kế coordinator, thứ tự làm và quyết định cần owner nằm ở [docs/plans/phase-3-prep.md](docs/plans/phase-3-prep.md). Baseline lúc soạn: `npm run check` pass, `npm test` 79/79.

## 6e. Phase 4: Report, judge và gửi riêng cho owner — đã đóng 2026-12-15

Luồng (`bot/lib/report/`): incident `reported` → `draft.ts` (1 lượt haiku, JSON theo `report-brief.md`, sai dạng thì thử lại 1 lần) → `claim-gate.ts` (code, không model) → `judge` (lượt haiku thứ hai, `judge-brief.md`; `revise` được viết lại đúng 1 lần, `block` hoặc vẫn `revise` thì chặn) → `saveReport` → `deliver.ts`. Không bước nào tự lấy thêm dữ liệu.

- **Claim gate:** mọi fact phải trích evidence có thật với status `success`/`conflict`; evidence `missing`/`error` hay id bịa thì fact bị bỏ và chuyển sang `missing`; confidence bị hạ (tối đa 0.9, 0.3 nếu không có fact nào đỡ được); evidence của project khác, report không còn fact nào, hoặc còn dòng giống credential thì **chặn**.
- **Gửi:** `REPORT_DELIVER=1` mới gửi, mặc định tắt (report vẫn được viết và lưu). DM bằng `lark-cli im +messages-send --as bot --user-id <open_id>` kèm `--idempotency-key`; gate bằng `claimDelivery(incident, reportVersion, recipient)`, gửi lỗi thì `finishDelivery` failed và chu kỳ sau thử lại. Thiếu `open_id` hợp lệ thì không gửi. Đã gửi thật (xem "Chạy thật" bên dưới).
- **Chống dồn tin** (`REPORT_MAX_AGE_HOURS` 72, `REPORT_MAX_PER_CYCLE` 3, `REPORT_MAX_PER_DAY` 10): xem `docs/plans/phase-4-prep.md` §8. Chạy một lần mỗi vòng poll, sau khi mọi chat đã dispatch (`bot/lib/report/runtime.ts`, gọi từ `pollOnce`).
- **needs_input** gửi một tin ngắn hỏi lại, một lần. **Judge vẫn bắt lỗi sau lần viết lại** thì host bỏ đúng những chỗ judge nêu trong `remove`, cho judge kiểm lại (tối đa hai lần), rồi gửi phần còn lại kèm lưu ý. **Report bị chặn** (không cắt được, sai nền tảng, có credential) gửi một tin gồm tin gốc, link và lý do, không có nội dung report, và không thử lại cho tới khi điều tra lại. Mọi report có link mở tin gốc. **DM là một thẻ Lark cho mỗi incident** (`report/card.ts`, `report/board.ts`), sửa tại chỗ theo trạng thái: đang điều tra, đã thấy nguyên nhân, không phải lỗi, chưa đủ dữ kiện, chờ bạn xác nhận, nhóm đã trả lời xong, điều tra bị lỗi. `title` và `outcome` do model viết, judge kiểm; id thẻ lưu ở `ops/card/<incident>`. **Trả lời mới trên incident đã báo cáo**: trước khi điều tra lại, `bot/lib/answered.ts` hỏi model nhỏ xem nhóm đã trả lời xong chưa; xong thì khép lại, không tốn lượt điều tra và không gửi DM. Không rõ thì vẫn điều tra.
- **PRD theo project:** nhánh `prd` chỉ lấy dòng PRD có tên project của incident (cùng luật bản đồ atlas, `nameNeedles`); project chưa resolve hoặc không có trong catalog thì `missing`, không đoán theo keyword.
- Model: `bot/subagents/report/model.dev.local.json` nếu có, không thì dùng cấu hình `classify` (claude-plan haiku).
- Xác minh: `npm run check` pass, `npm test` 152 test pass (18 test mới trong `report.test.ts`, 1 test PRD theo project), `agent-sdk validate` pass. Chạy haiku thật trên một incident tự dựng (không gửi): report đúng 8 mục, hai fact đều trích evidence, hypothesis 20%, phần thiếu liệt kê rõ.

- **Gán project theo nhóm:** `chat-projects.json` (chat_id → project, kèm `hint` mô tả để triage chọn trong nhóm nhiều project; loader `bot/lib/chat-projects.ts`). Nhóm không có trong file thấy mọi project; tên gõ sai không làm mất project. Một project duy nhất thì triage mặc định chọn nó khi tin là lỗi. Hiện: `oc_22f5…` (Refactor SEV3,4) → `wellytalk-monorepo`; `oc_db01…` (Tech Support, external) → `chat-sdk-iframe-frontend`, `cra-chat-bubble-plugin-frontend`, `cs-frontend`. Group test chưa gán.

**Chạy thật 2026-12-15** (listener 3 nhóm, poll 30 giây, `REPORT_DELIVER=1`, DM bằng bot tới owner): DM thử bằng `lark-cli --as bot` thành công. Hai incident đầu là `needs_input` vì state của listener không có danh mục project (`projects: []`, đã chép từ state Phase 3 sang); owner nhận hai tin hỏi lại, mỗi tin một lần. Sau khi có danh mục: một incident Group test được triage `bug` (0.95), điều tra `reported` (lark success, source missing vì thread không có stack/đường dẫn), viết và gửi report 8 mục thành công; owner đã đọc và đánh giá khá tốt. Chưa quan sát nhóm Tech Support trên tin thật.

**Gate Phase 4:** đạt trên fixture (fact không evidence bị bỏ, evidence missing không thành fact, project mismatch và credential bị chặn, gửi một lần mỗi report version, gửi lỗi thì retry, resume không gửi trùng, trần theo chu kỳ và theo ngày). Chưa đo chất lượng judge trên mẫu thật: việc đó thuộc Phase 5.

**Mang sang Phase 5 / sau:**
- Pipeline **chưa đọc code hay log để tìm nguyên nhân**: nhánh `source` chỉ chạy khi thread có stack frame hoặc `file:dòng`, nhánh `log` chỉ đọc log dán trong thread. Nhiều thread chỉ có ảnh và lời CS báo bug nên hai nhánh này thường `missing`. "Vùng code liên quan" và "Giả thuyết" là haiku suy từ evidence, chưa được xác minh bằng code.
- Chưa đọc **ảnh** trong thread (tool `read-image`, subagent `bug-image` có sẵn nhưng chưa nối); chưa tra code theo triệu chứng; chưa có connector log (Grafana/Loki).
- Nhóm **external** (Tech Support): owner đã chốt chạy như mọi nhóm khác, chỉ DM owner ([phase-5-prep.md §1](docs/plans/phase-5-prep.md)).
- Ưu tiên gửi chỉ theo P0 và độ mới, chưa theo confidence triage; crash giữa lúc gửi và `finishDelivery` để lại claim nên không gửi lại (chọn mất tin thay vì gửi trùng); claim gate chỉ kiểm provenance, ý nghĩa dựa vào judge; `relay-forward` vẫn chưa dùng `claimDelivery`; đối chiếu evidence có liên quan (ticket CLOSED được nhắc tới) vẫn chưa làm.
- Nhóm Group test chưa gán project; cần quan sát chất lượng chọn project của nhóm Tech Support.

## 6f. Phase 5–7: đánh giá pipeline, truy vết code, tái hiện và sửa — code xong 2026-12-25

| Phase | Có gì | Tài liệu |
| --- | --- | --- |
| 5 | `npm run candidate`: chạy pipeline thật trên case của owner rồi chấm; `--repeat` tách nhiễu | [phase-5-prep.md](docs/plans/phase-5-prep.md) |
| 6 | Truy vết code tất định: ghim ref, grep, blame, chuỗi route tới RPC, tag release | [phase-6-source-trace.md](docs/plans/phase-6-source-trace.md) |
| 7 | DM bot; `repo-agent` tái hiện bằng test, sửa tiếp trong cùng job | [phase-7-prep.md](docs/plans/phase-7-prep.md) |

- **Tái hiện:** AI trong repo chỉ viết test. Host tự chạy lại hai lần và mới là bên kết luận (`bot/lib/repro.ts`). "Không tái hiện được ở đây" là kết quả hợp lệ.
- **Sửa:** chỉ khi owner ra lệnh, và chỉ trong `wellytalk-monorepo` (`onlyRepos` trong `repo-agents.json`). Sau khi sửa, host chạy lại đúng test đó và kiểm rằng test không bị sửa.
- **Không push, không PR, không deploy.** Agent con không gửi được gì vào group.
- **Tin tag owner (owner chốt 2026-12-29, thay luật "không trả lời group"):** `bot/lib/mention-reply.ts` trả lời bằng tên owner. Owner tự tag mình, trong nhóm hay chat 1-1 với người khác, thì trả lời luôn; việc phải tra (`need_owner`) thì mở lượt trong phiên DM (`dmAsk`), chỉ trả lời ở DM. Người trong `MENTION_TRUSTED` (Bailey) cũng được trả lời thẳng, kể cả `need_owner`, rồi DM báo owner việc còn lại. Người khác hỏi câu đơn giản (verdict `reply`) thì tự gửi sau khi một lượt model thứ hai (`mention-check.md`) cho qua, rồi DM báo lại; giao việc, hỏi hạn, xin quyết định thì DM nháp và chờ `gửi`; owner trả lời nháp bằng câu khác thì đó là việc mới, chạy như DM thường. Tin nhạy cảm hoặc nhờ việc vi phạm bị bỏ qua, không báo. Không gửi vào nhóm external. Model không có tool, chỉ thấy tin quanh đó và đoạn PRD tìm được. `MENTION_AUTO=0` để câu nào cũng chờ duyệt. Đường duyệt đã chạy thật ở Group test; reply trong thread mới kiểm bằng test giả.
- **Owner bảo gửi tin (2026-12-29):** cửa ngõ có tool `send-message` (`bot/lib/owner-send.ts`), gửi bằng tên owner, chỉ trong lượt do owner vừa nhắn ở DM. Host lấy lời owner từ tin DM thật, một lượt model riêng (`owner-send-check.md`) đối chiếu ý, nơi nhận và nội dung, rồi gửi ngay. Không gửi vào chat external hay chat với bot. Agent con vẫn không gửi được gì. Mới kiểm bằng lark-cli giả, chưa gửi thật.
- **Tin DM lỡ:** bật lại server, hoặc máy thức dậy sau khi sleep, thì bot đọc bù tối đa 24 giờ.
- **Điểm của owner:** trả lời `đúng` hoặc `sai, vì …` vào tin của bot; lưu ở `.agent-serve/feedback/` (`bot/lib/dm-feedback.ts`). `tuner` chưa đọc nguồn này.
- **Listener và candidate cùng một luồng (2026-12-26):** listener giờ cũng chọn project từ bằng chứng (`resolve-project.ts`), theo đúng danh sách project của nhóm. Trước đó chỉ candidate có bước này, nên điểm candidate không nói đúng về luồng thật.
- **Soi dữ liệu người báo đưa (2026-12-26):** `link-shape.ts` tả hình dạng link trong thread (thiếu dấu `?`, chữ dán thừa, tham số trống) mà không lộ phần có thể là khóa. Trước đó link bị rút còn tên miền nên báo cáo không thể thấy link hỏng. Mã site trong link widget cũng thành id để tra log.
- **Phản biện (2026-12-29, mặc định tắt, chưa đo bằng model thật):** `INCIDENT_CHALLENGE=1` thêm nhánh `challenge` chạy cuối bước điều tra (`bot/lib/investigate/branches/challenge.ts`). Nó thử bốn khả năng: khách đưa sai dữ liệu, đúng thiết kế, đã sửa ở bản mới hơn, nhầm bản cũ với bản mới. Host tìm lại từng trích dẫn; không thấy thì hạ xuống "chưa rõ". Nó chỉ đọc một repo và các bằng chứng đã gom, không tự tra PRD hay log. Lệnh đo: [docs/terminal.md](docs/terminal.md), mục Candidate.
- **Gửi riêng cho owner:** `relay-forward` giữ chỗ trước khi gửi (`bot/lib/relay-claim.ts`), nên hai lượt cùng một tin không gửi hai lần.

## 7. Nghe group: cách bật và việc còn mở

```bash
INCIDENT_INVESTIGATE=1 REPORT_DELIVER=1 npm run listen -- --chat <chat_id>[,<chat_id>] --state .agent-serve/listen/kv.json
```

- Lần đọc đầu của một file state mới chỉ ghi mốc, không xử lý tin cũ. Dùng lại file cũ sau nhiều ngày thì nó đọc bù từ mốc cũ và tốn nhiều lượt model.
- File state phải có danh mục project (`projects/catalog`). File mới thì chép khóa đó từ `.agent-serve/terminal-gate/kv.json`; thiếu nó thì mọi incident dừng ở `needs_input`.
- Báo cáo gửi riêng cho owner bằng bot, không gửi vào group. Trần 3 báo cáo mỗi vòng và 10 mỗi ngày.

Còn mở:

1. Mẫu thật đã redact, gồm cả tin không phải lỗi, để chỉnh từ khóa và ngưỡng.
2. Ngưỡng Phase 5 (1–2 tuần hoặc 30 incident do owner chấm), đếm từ lúc nghe group chạy liên tục.

## 7b. Để lại cho bước tối ưu

Code đã đủ, nhưng chất lượng báo cáo tự động **chưa đạt**. Mốc để so (2026-12-26, 4 case × 2 lần, không có Grafana): repo đúng 8/8, nguyên nhân đúng 0/8 (một phần 5, sai 3), báo cáo bị judge chặn 3/8. Chi tiết: [phase-5-prep.md §10.2](docs/plans/phase-5-prep.md).

**Đã sửa 2026-12-27 trên nhánh `optimize/e2e-routes`, chưa đo lại bằng model thật** (đo: `npm run candidate -- --chat … --expect-file cases/candidate/expected.md --repeat 2`, so với mốc trên):

- Model viết báo cáo và judge chỉ nhận 1.500 ký tự đầu của mỗi bằng chứng. Trên mọi lượt candidate đã lưu, 75/145 bằng chứng bị cắt, mất 32% số ký tự. Giờ là 6.000 và chỗ cắt được ghi rõ.
- Mốc tìm code rút từ mô tả ảnh bị ghép lệch dấu ngoặc (`, URL`, `và đóng`), nên case mũi tên cuộn chỉ grep ra file không liên quan.
- Grep thấy chữ hiển thị là bỏ bước model đọc code. Giờ chữ chỉ có trên ảnh, hoặc link người báo đưa có điều bất thường, thì vẫn đọc code. Đổi lại, các case đó tốn thêm tối đa 3 lượt sonnet. Hết giờ thì giữ phần đã tìm được và ghi repo nào chưa đọc.
- Vùng code model đọc được giờ có lịch sử git: commit, lý do ghi trong commit, bản phát hành đầu tiên. Thread hoặc ticket có link Meegle thì host tìm commit nhắc mã đó và đưa các file đã sửa cho model đọc trước. Thử trên `wellytalk-monorepo@5e46f75`: ticket 16810262 ra hotfix sửa `useTrackIsAtBottom.ts` (có từ v1.4.4); case mất nháp ra commit `51cbad7` (có từ v1.4.14).
- Mã hội thoại, mã ticket trong câu trả lời đọc code không còn bị đổi thành `[không thấy commit: …]`.
- Chọn project giờ có mô tả bản cũ, bản mới từ `repo-map.json`.
- Judge chỉ bắt viết lại khi vấn đề làm hiểu sai nguyên nhân, tình trạng, project hoặc việc cần làm. Góp ý nhỏ đi kèm báo cáo. Vẫn chặn khi còn vấn đề đáng kể sau một lần viết lại.

**Đã sửa 2026-12-29, đối chiếu với câu trả lời thật của Giáp trong nhóm:** báo cáo trả lời ca cụ thể người báo đưa trước, không coi ảnh cũ là trạng thái hiện tại, và judge không bác "đúng thiết kế" chỉ vì các ca khác chưa có id. Mới đo bằng phát lại một incident, chưa chạy cả bộ candidate: [phase-5-prep.md §10.3](docs/plans/phase-5-prep.md).

1. **Nguyên nhân:** phân loại đúng thiết kế hoặc lỗi phía khách vẫn ra "bug"; giả thuyết thường dừng ở "chưa đủ bằng chứng".
2. **Judge của báo cáo** chặn cả vì lỗi nhỏ (vai trò của một người, ngữ cảnh phụ), nên owner không nhận được báo cáo.
3. **Chọn project:** việc của workbench bản mới hay bị xếp vào `cs-frontend`, có thể vì `wellytalk-monorepo` chưa có mô tả trong `chat-projects.json`. Sai project thì cũng không đọc được PRD.
4. **Đáp án candidate cần owner xem lại:** `om_local_draft_switch`. Mất nháp đúng là thiết kế cho tới trước v1.4.14 (ADR-0047 §5). Ngày 2026-12-18 sản phẩm đổi yêu cầu (Meegle 16847317), commit `51cbad7` và ADR-0171 giữ nháp theo hội thoại. Đáp án đúng với bản cũ hơn v1.4.14, không còn đúng với `main` hiện tại. Chưa sửa `expected.md`.
5. **Chưa kiểm bằng dữ liệu thật:** log Grafana qua id trong link và qua `conv_id` (cần VPN), hai case cần log, listener với bước chọn project mới.

## 8. Giới hạn đã biết

- Không có 24/7 guarantee; máy Mac tắt thì pipeline dừng.
- Grafana và GitLab chỉ tới được từ mạng công ty hoặc VPN. Không tới được thì nhánh log báo lỗi và `repo-agent` dừng ở bước fetch; muốn làm tiếp thì nêu commit có sẵn trên máy (`main@<sha>`).
- Prod đang chạy commit nào chỉ suy từ tag trên máy. Biết chắc thì cần token GitLab chỉ đọc (owner cấp).
- Lỗi chỉ lộ ra với backend thật thì không tái hiện được ở đây. E2e trên UAT cần owner cấp môi trường và tài khoản test.
- Bot DM, `eval`, `candidate` và việc trong repo dùng chung hạn mức 5 giờ của gói Claude. Chạy cả bộ eval hay candidate nhiều lần có thể làm bot DM ngừng trả lời tới giờ mở lại.
- Không có approved Project/Global Memory.
- Tin gửi thêm khi lượt Claude đang chạy được xếp thành lượt kế tiếp, không chen vào lượt đang chạy như runner Cursor.
- Không có automatic push, PR, deploy hoặc Meegle write.
- Requirement Specification v0.3 chỉ tồn tại trong handover đầu vào ngoài repository; bảng FUN/MEM/AUTO cũ không phải source có thể kiểm lại từ checkout này.

## 9. Tài liệu nguồn

- [README.md](README.md): cài đặt, chạy và giới hạn runtime hiện tại.
- [Terminal](docs/terminal.md): chạy workflow, chạy từng agent, test và debug không cần trình duyệt.
- [Proactive Investigation Plan](docs/plans/proactive-investigation.md): kiến trúc mục tiêu, Phase 1–6, thread specification và quality gates.
- `AGENTS.md`: quy tắc cho coding agent làm việc trong repository.
- `bot/instructions.md`: always-on gateway prompt.
- `bot/skills/intake.md`: room protocol hiện tại.
