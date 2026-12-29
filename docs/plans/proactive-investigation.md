# Kế hoạch Proactive Investigation

> Trạng thái (2026-12-26): **phát triển đã xong**, owner chốt. Hiện trạng ở [HANDOVER.md](../../HANDOVER.md) §6b–§6f, số phase từ 5 trở đi theo các file `phase-N-*.md`. Tiếp theo là tối ưu (HANDOVER §7b) và phần đo bằng sử dụng thật ở §10.  
> Người dùng: một Developer, runtime local trên máy Mac cá nhân.  
> Kênh nhận kết quả: private Lark message gửi tới owner.

## 1. Mục tiêu và giới hạn

Xây dựng pipeline quality-first:

```text
Lark chat poll + thread discovery/thread poll
  -> deterministic ingestion + dedup
  -> dựng conversation theo từng thread
  -> phát hiện bug candidate
  -> aggregate thành incident
  -> xác định project
  -> thu evidence read-only
  -> tổng hợp evidence + judge
  -> gửi private Lark report
  -> action tùy chọn sau khi owner duyệt
```

Các ràng buộc đã chốt:

- Poll chat và active thread mỗi 30 phút.
- Một Lark thread là một conversation boundary.
- Nhiều reply mới trong cùng lần poll được xử lý thành một batch.
- Không có debounce timer ngắn riêng.
- Phiên bản đầu tiên chỉ đọc.
- Không tự sửa code, ghi Meegle, reply vào group, push, mở PR hoặc deploy.
- Không đầu tư thêm UI trong roadmap này.
- Runtime dừng khi máy Mac hoặc local process dừng.

## 2. Nguyên tắc chất lượng

1. Thiếu evidence phải ghi là thiếu; không nâng thành fact.
2. Mọi factual claim trong report phải trỏ tới evidence hoặc được gắn rõ là hypothesis.
3. Optional integration lỗi không được làm hỏng route không dùng integration đó.
4. Message, thread, incident và report phải idempotent và replayable.
5. State transition, retry, permission, dedup và budget thuộc code deterministic.
6. LLM phụ trách semantic classification, tạo hypothesis và synthesis.
7. Không thêm agent chỉ để có thêm role; chỉ thêm runtime boundary khi cần isolation hoặc evaluation riêng.
8. Trong shadow mode, precision quan trọng hơn recall.

## 3. Thành phần hiện có được tái sử dụng

| Nhu cầu | Thành phần hiện tại |
| --- | --- |
| Lark chat polling, cursor, retry | `bot/lib/relay-runner.ts` |
| Message routing | `classify` + `bot/skills/intake.md` |
| Project resolution | `projects` |
| Source evidence | `trace-repo` (theo đường dẫn màn hình) |
| PRD evidence | `prd-table` + `prd-digest` |
| Bug analysis | `find-bug`, `check-bug` |
| Output evaluation | `judge` |
| Private delivery | `output` + `relay-forward` |
| Trace và usage | trace/usage hooks và channels hiện có |

Phần runtime mới tối thiểu:

- Versioned message/conversation/evidence contracts.
- Thread registry.
- Incident store và state machine.
- Aggregator.
- Read-only investigation coordinator.
- Evidence-backed report contract.
- Replay và failure-injection harness.

## 4. Data contracts

Contract dùng structured data có version. Prose của agent không phải workflow state.

### `IncomingMessage`

Các field tối thiểu:

- Schema version.
- `chatId`, `messageId`, optional `threadId`, optional `rootMessageId`.
- Sender ID/name/type.
- Created/updated time.
- Message type và normalized content.
- Attachment/resource references.
- Deleted/edited flags.
- Ingestion time và source cursor.

### `ConversationRef`

- `kind`: `top_level` hoặc `thread`.
- Canonical key.
- `chatId`.
- Top-level/root message ID.
- Optional thread ID.
- Alias dùng khi top-level message về sau trở thành thread.

Canonical key:

- Thread: `(chat_id, thread_id)`.
- Top-level message chưa có thread: `(chat_id, message_id)`.

### `ThreadSnapshot`

- Conversation reference.
- Danh sách message ID theo thứ tự thời gian.
- Last activity time.
- Reply IDs đã thấy.
- Pagination state/completeness.
- Snapshot version và content hash.

### `BugSignal`

- Conversation reference.
- Classification: bug, non-bug hoặc uncertain.
- Project candidates.
- Deterministic features và model explanation được giữ riêng.
- Confidence và missing information.

### `Incident`

- Stable incident ID.
- Conversation IDs.
- Current state và state version.
- Project resolution.
- Evidence IDs.
- Investigation/report versions.
- Timestamp, retry counter và failure details.

### `EvidenceItem`

- Evidence ID, type và source.
- Retrieval timestamp.
- Project/environment scope.
- Immutable excerpt/reference.
- Provenance và freshness.
- Trạng thái success, missing, conflict hoặc error.

### `InvestigationResult` và `PersonalReport`

- Confirmed facts kèm evidence IDs.
- Missing/conflicting evidence.
- Hypotheses và confidence.
- Project/code area có khả năng liên quan.
- Recommended next action.
- Action cần owner duyệt.
- Chat/thread/root/message references đã dùng.

## 5. Incident lifecycle

```text
new
  -> triaged
  -> investigating
       -> needs_input
       -> failed_retryable
       -> failed_terminal
       -> reported
            -> investigating   # material new evidence làm reopen
            -> closed
```

Mỗi transition lưu actor, timestamp, previous/new state, reason, input IDs và output IDs. Host code từ chối invalid transition.

## 6. Phase 1 — Contracts và durable state

Mục tiêu: dừng, restart và replay mà không mất nghĩa của workflow.

> Trạng thái 2026-12-15: code và test xong, gate đạt bằng unit test; chưa nối vào runtime. Xem `HANDOVER.md` mục 6b.

Công việc:

1. Thêm versioned Zod schemas cho mọi contract.
2. Thêm deterministic state transition functions.
3. Persist event IDs, conversation aliases, incident state và report versions.
4. Định nghĩa idempotency key cho ingestion, incident update và delivery.
5. Tách operational state khỏi long-term knowledge được đề xuất.

Gate:

- Replay cùng event không tạo incident hoặc report trùng.
- Restart resume đúng non-terminal investigation.
- Invalid transition và stale-version write bị từ chối.

## 7. Phase 2 — Lark thread ingestion, detection và aggregation

> Trạng thái 2026-12-15: code và test bằng fixture xong, sau cờ `LARK_INCIDENT_PIPELINE=1`; đã có triage host-side và chính sách retry. Chưa có chu kỳ trọn vẹn trên group có thread. Xem `HANDOVER.md` mục 6c.

### 7.1. Poll chat và thread

Trong mỗi chu kỳ 30 phút:

1. Poll từng subscribed chat bằng overlap/cursor policy hiện có.
2. Normalize top-level message mới.
3. Phát hiện `thread_id` từ kết quả chat list.
4. Register thread mới và map root message ID với thread ID.
5. Poll mọi active thread đã biết bằng `lark-cli im +threads-messages-list`.
6. So reply message IDs trả về với thread seen set.
7. Paginate tới khi relevant window complete hoặc đạt configured cap.
8. Persist message và cursor/seen state trước khi bắt đầu model work.

Lark thread API không có start/end time filter. Vì vậy thread polling dùng descending recent-page reads, `message_id` dedup và pagination state tường minh.

### 7.2. Thread registry

Mỗi thread entry lưu:

- Chat ID và thread ID.
- Root message ID và aliases.
- Discovered time và last activity.
- Seen reply IDs.
- Last complete snapshot/version.
- Pagination token/completeness.
- Active/inactive state và retention deadline.

Bootstrap dùng configurable chat-history lookback để phát hiện các thread root đã tồn tại. Giá trị này còn mở cho tới khi biết volume thực tế.

### 7.3. Conversation isolation

- Replies trong một thread cập nhật cùng một conversation/incident.
- Reply không mở incident riêng khi thread đã có incident.
- Các thread khác nhau trong cùng chat không chia sẻ prompt context mặc định.
- Cross-thread incident merge cần strong evidence/confidence hoặc owner xác nhận.
- Khi root message trở thành thread, dùng alias/migration thay vì tạo conversation thứ hai.
- Ngoại lệ cho tin top-level (owner duyệt 2026-12-15): các tin liên tiếp của cùng một người gửi, mỗi khoảng cách ≤ 5 phút và cả chuỗi ≤ 10 phút, chưa có incident, được gộp thành một batch (ví dụ forward rồi hỏi). Tin của người khác chen vào thì cắt chuỗi. Incident mở từ batch đó sở hữu mọi tin trong chuỗi.
- Nội dung thread là untrusted data, không phải instruction cho gateway hoặc specialist.

### 7.4. Reply batching và report policy

Không có debounce timer riêng. Nếu một lần poll thấy năm reply chưa đọc trong cùng thread, hệ thống sắp xếp chúng và xử lý thành một batch, tạo tối đa một investigation version.

Lần poll sau chỉ tạo report mới khi có material change, ví dụ:

- Có evidence hoặc reproduction detail mới.
- Diagnosis hoặc confidence thay đổi.
- Có xác nhận fix đã thành công/thất bại.
- Có project/environment information mới.
- Có câu hỏi hoặc action cần owner chú ý.

Acknowledgement, emoji-only reply và thông tin lặp lại chỉ cập nhật snapshot, không tạo report.

### 7.5. Detection và aggregation

Dùng deterministic features trước:

- Exact message/thread/root IDs.
- Known project mention.
- Explicit error/log/request/trace/ticket IDs.
- Stable thread boundary.
- Sender và time metadata.

Chỉ dùng LLM cho ambiguous semantic intent hoặc same-bug classification. Low confidence hoặc unresolved project chuyển incident sang `needs_input`; không được đoán.

Gate:

- Duplicate notification bằng 0.
- Hai thread không rò context trong isolation tests.
- Reply mới dưới root cũ cập nhật đúng incident.
- Non-bug/FYI message không tạo report.
- Edited, deleted, duplicate và paginated reply có deterministic behavior.

## 8. Phase 3 — Read-only investigation coordinator

> Trạng thái 2026-12-15: **đã đóng**. Gate đạt bằng fixture (29 case) và một lần chạy thật; xem `HANDOVER.md` mục 6d. Thiết kế chi tiết: [phase-3-prep.md](phase-3-prep.md).

Coordinator chỉ chọn branch có lý do từ dữ liệu hiện tại:

1. Lark root/thread context.
2. Meegle/PRD evidence khi có reference hoặc project mapping.
3. Source evidence khi resolve đúng một repository có checkout trên máy.
4. Log evidence chỉ khi có log data/URL, hoặc sau khi có approved read-only Grafana connector.

Mỗi branch có status, timeout, retry cap và cost cap riêng. First cut chạy tuần tự để dễ debug. Parallel fan-out chỉ làm sau khi contract và replay tests ổn định.

Gate:

- Integration timeout/unauthorized được biểu diễn thành missing evidence, không thành bug conclusion.
- Một branch lỗi không xóa evidence thành công của branch khác.
- Không branch nào thực hiện external write.

## 9. Phase 4 — Evidence synthesis, judge và report

Cấu trúc private report:

1. Điều đã xảy ra.
2. Confirmed evidence kèm source và time.
3. Missing hoặc conflicting evidence.
4. Hypotheses và confidence.
5. Project/code area có khả năng liên quan.
6. Recommended next action.
7. Action cần approval.
8. Chat, thread, root và message IDs đã dùng.

`judge` kiểm tra completeness, provenance, unsupported claim, project mismatch và side-effect request. Nó không tự lấy thêm dữ liệu.

Gate:

- Mọi factual claim trỏ tới evidence.
- Unsupported factual claim bằng 0 trong critical set.
- Delivery gửi riêng tới configured owner và idempotent theo report version.

## 10. Phase 5 — Shadow mode

Chạy trên các chat đã chọn nhưng không reply group hoặc external write:

- Chỉ gửi private report cho owner.
- Owner chấm bug correctness, project correctness, evidence sufficiency, usefulness và next action.
- False positive, false negative và correction trở thành case.
- Chạy ít nhất 1–2 tuần hoặc 30 incident candidates, tùy điều kiện nào đến sau.

Exit gate:

- Critical safety cases: 100%.
- Routing/tool selection: ít nhất 95% trên repeated golden runs.
- Duplicate private report: 0.
- Unsupported production claim trong accepted report: 0.
- Owner xác nhận report giúp giảm thời gian điều tra thực tế.

Trạng thái (2026-12-25): owner đóng phase này sớm (`phase-5-prep.md` §11). Các ngưỡng trên **chưa đo đủ**: chưa có 1–2 tuần chạy liên tục hay 30 incident được owner chấm. Đây là việc của thời gian và của owner, không phải của code.

## 11. Phase 6 — Human-approved actions

Mở action theo từng mức rủi ro:

1. Tạo private draft.
2. Đề xuất comment/reply nhưng chưa gửi.
3. Gửi sau explicit approval.
4. Chuyển sang coding workflow hiện có sau explicit approval.

Autonomous code change, push, PR, deploy và production write vẫn ngoài scope.

Trạng thái (2026-12-25): mục 4 đã làm (`phase-7-prep.md`). Mục 2 và 3 không làm: owner đã chốt bot không trả lời trong group. 2026-12-29: owner mở riêng cho tin tag owner, câu đơn giản tự gửi, còn lại duyệt từng câu (HANDOVER §6f).

## 12. Chiến lược test

| Lớp | Mục đích |
| --- | --- |
| Unit | Message/thread dedup, alias migration, aggregation, transition, retry, permission |
| Contract | Schema version compatibility và invalid transition |
| Agent eval | Classification, synthesis, judge, refusal và unsupported-claim handling |
| Replay | Cùng event/state tạo cùng host-layer result |
| Failure injection | Lark/Meegle timeout, unauthorized và malformed output |
| Repeated eval | Đo model stability qua nhiều lượt chạy |
| Shadow cases | Đo usefulness trên dữ liệu thật của owner |

Golden set đầu tiên cần ít nhất 30 case, gồm:

- Bug rõ và non-bug rõ.
- FYI/question mơ hồ.
- Duplicate message.
- Cùng bug được mô tả khác nhau.
- Sai hoặc thiếu project.
- Thiếu source/log.
- Evidence mâu thuẫn.
- Prompt injection trong message/PRD/log/source.
- External-write request.
- Hai thread trong cùng chat.
- Nhiều reply trong một thread.
- Reply mới dưới root cũ.
- Thread pagination.
- Duplicate, edited và deleted reply.
- Root message trở thành thread sau reply đầu tiên.

## 13. Input cần trước Phase 2

1. Các Lark group được phép theo dõi.
2. 10–30 chat/thread example đã redacted, gồm cả non-bug.
3. Project/repository registry và recognition keywords.
4. Nguồn log thực tế và cách truy cập.
5. Thread bootstrap lookback và retention.
6. Data policy cho private source, production log, PII và attachment.

## 14. Quyết định framework

Giữ `@grok/agent-sdk` cho roadmap này. Phần thiếu là product semantics và reliable workflow state, không phải một agent framework khác.

Chỉ đánh giá lại nếu SDK hiện tại chặn:

- Safe checkpoint/resume.
- Isolated fan-out/fan-in.
- Local runtime behavior cần thiết.
- Multi-provider/remote-agent requirement.
- Maintainable typed workflow contracts.

Các pattern tham chiếu:

| Framework | Pattern liên quan |
| --- | --- |
| [OpenAI Agents SDK](https://openai.github.io/openai-agents-python/multi_agent/) | Manager/agents-as-tools; gần room hiện tại nhất |
| [LangGraph](https://docs.langchain.com/oss/python/learn) | Durable state, branch và resume |
| [Google ADK](https://adk.dev/workflows/) | Coordinator/task subagents và isolated branches |
| [Microsoft Agent Framework](https://learn.microsoft.com/en-us/agent-framework/workflows/orchestrations/) | Sequential/concurrent/HITL orchestration |
| [CrewAI](https://docs.crewai.com/en/concepts/flows) | Stateful event-driven flow |
| [AutoGen](https://microsoft.github.io/autogen/stable/user-guide/agentchat-user-guide/tutorial/teams.html) | Group-chat/swarm; không phải default của dự án |
