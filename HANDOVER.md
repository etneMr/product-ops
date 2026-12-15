# HANDOVER — product-ops

> Cập nhật: 2026-12-13 19:25 +07  
> Repository: `product-ops`  
> Trạng thái: local single-user PoC, Phase 0 đã chạy lại baseline trên working tree chưa commit

## 1. Kết luận ngắn

`product-ops` là một Developer Multi-Agent PoC chạy được trên `@grok/agent-sdk`. Reactive room, Lark polling, Meegle read-only, PRD index, project registry, GitNexus source trace, coding agent, trace/usage và eval suite đã có.

Proactive investigation chưa hoàn thành. Listener hiện chỉ lấy message mới trong chat và mở một session cho từng message. Hệ thống chưa đọc thread replies, chưa aggregate message thành incident, chưa có durable investigation state và chưa có Grafana connection.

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
               ├─ check-bug/coding có thể dừng ở GitNexus reindex question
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

- Gateway dùng `grok-4.7`, reasoning high.
- `classify`, `judge`, `output` khai báo cùng model với reasoning riêng.
- Subagent còn lại inherit model gateway.
- Chưa có model-provider abstraction hoặc multi-provider runtime.
- Runtime chính là local Node.js; CLI không chạy bằng Bun.

### 3.3. Integration hiện có

| Capability | Trạng thái |
| --- | --- |
| Lark Docs/chat/messages | Có qua `lark-cli`; send/reply có approval |
| Lark monitored chats | Có polling user token, 30 phút |
| Lark thread replies | Chưa có; thuộc Phase 2 trong plan |
| Meegle | Read-only MCP; workspace mặc định `onjs37` |
| PRD | `prd-table` + `prd-digest` |
| Project registry | `projects` trong `host.kv` |
| Source evidence | GitNexus + `trace-repo` |
| Coding | Local branch + commit; không push/PR |
| Grafana/Loki/Tempo | Chưa có tool/connection |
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
- Cursor login hoặc `CURSOR_API_KEY` cho model turns.
- `lark-cli` trên `PATH`, đã `config init` và `auth login`.
- `.env.local` có `MEEGLE_MCP_TOKEN` nếu dùng Meegle.
- GitNexus là optional dependency cho source graph.

Chạy đầy đủ agent + web:

```bash
npm run dev
```

- Agent API: `http://127.0.0.1:3000`
- Web: `http://127.0.0.1:5173`
- `npm run dev` bật Lark listener.
- `npm run dev:quiet` không bật listener.
- `npm run dev:agent` chỉ chạy agent/listener ở port 3000.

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

## 7. Việc còn mở trước Phase 2

Không chặn Phase 0, nhưng cần trước khi chạy Lark detection thật:

1. Danh sách Lark group được phép theo dõi.
2. 10–30 message/thread mẫu đã redacted, gồm cả bug và non-bug.
3. Danh sách project/repository và từ khóa nhận diện.
4. Nguồn log thực tế và cách owner đang truy cập.
5. Thread bootstrap lookback và retention mong muốn.
6. Data policy cho source private, production log, PII và attachment.

## 8. Giới hạn đã biết

- Không có 24/7 guarantee; máy Mac tắt thì pipeline dừng.
- Không có Grafana investigation.
- Không có durable incident queue/checkpoint.
- Không có approved Project/Global Memory.
- Không có multi-provider runtime.
- Không có automatic push, PR, deploy hoặc Meegle write.
- Requirement Specification v0.3 chỉ tồn tại trong handover đầu vào ngoài repository; bảng FUN/MEM/AUTO cũ không phải source có thể kiểm lại từ checkout này.

## 9. Tài liệu nguồn

- [README.md](README.md): cài đặt, chạy và giới hạn runtime hiện tại.
- [Terminal](docs/terminal.md): chạy workflow, chạy từng agent, test và debug không cần trình duyệt.
- [Proactive Investigation Plan](docs/plans/proactive-investigation.md): kiến trúc mục tiêu, Phase 1–6, thread specification và quality gates.
- `AGENTS.md`: quy tắc cho coding agent làm việc trong repository.
- `bot/instructions.md`: always-on gateway prompt.
- `bot/skills/intake.md`: room protocol hiện tại.
