# Chạy và debug product-ops bằng terminal

Tài liệu này đặc tả cách chạy cả phòng, chạy từng agent, test, và debug trên terminal. Không cần mở trình duyệt.

Agent đọc skill `.cursor/skills/terminal-run/SKILL.md` trước khi chạy hoặc debug. File này là bản đầy đủ để người và agent cùng dùng.

Mọi lệnh chạy từ gốc repo, bằng Node 22.13 trở lên. Không dùng Bun.

## 1. Khái niệm

| Tên | Nghĩa |
| --- | --- |
| Cửa ngõ | Agent gốc `product-ops`. Nhận tin người dùng, gọi tool, rồi giao agent con. |
| Phòng / workflow | Một tin thường đi qua `classify`, specialist, `judge`, rồi `output`, trừ khi bị dừng giữa đường. |
| Bench | Chạy đúng một agent con. Tin bắt đầu bằng `[product-ops bench]`. |
| Session | Một hội thoại. Id dạng `ses_…`. |
| Trace | File `events.ndjson` của một session. Đọc được bằng `session get --file` hoặc `npm run trace`. |
| Eval | Case cố định trong `evals/**/*.eval.ts`. Chấm trajectory, không chấm đúng từng chữ. |

Hai đường chạy model:

1. **Workflow.** Gửi tin người dùng như trên Hội thoại. Cửa ngõ đọc skill `intake` và chạy phòng.
2. **Một agent.** Gửi tin bench. Cửa ngõ chỉ `task` đúng agent đó, trả nguyên văn agent đó.

`run` và `eval` không tự nạp `.env.local`. Các script `npm run room`, `npm run bench`, và `npm run eval` nạp file đó nếu biến chưa có trong môi trường. Không in giá trị secret.

Tới hết 7/1/2027 lượt model chạy bằng `claude -p`: cần `claude` trên `PATH`, đã `/login` bằng gói Claude. Dòng `[claude] mọi lượt chạy bằng Claude tới …` lúc khởi động là dấu hiệu runner Claude đang bật. Sau đó lượt model cần Cursor credential: `CURSOR_API_KEY`, `CURSOR_API_KEY_FILE`, `CURSOR_SERVICE_ACCOUNT_KEY`, hoặc `agent-sdk login`.

## 2. Lệnh đã định nghĩa

| Lệnh | Việc |
| --- | --- |
| `npm run validate` | Kiểm tra project. Không gọi model. |
| `npm run info` | In bề mặt agent: tool, skill, subagent, channel. Không gọi model. |
| `npm run check` | Typecheck `bot/` và `evals/`. |
| `npm test` | Unit test `bot/lib/*.test.ts`. |
| `npm run eval:list` | Liệt kê case eval. Không gọi model. |
| `npm run eval -- [id…]` | Chạy eval. Không truyền id thì chạy cả bộ. |
| `npm run room -- --message "…"` | Chạy workflow một lượt trên server tạm. |
| `npm run route-gate` | Bốn lệnh kiểm tra, rồi mỗi tuyến 3 lần liên tiếp trên một commit. Tốn hạn mức gói Claude. |
| `npm run bench -- <agent> …` | Chạy đúng một agent. |
| `npm run trace -- <file.ndjson>` | Tóm tắt trace: agent, tool, token, câu cuối. |
| `npm run candidate -- --chat oc_… [cờ]` | Chạy pipeline thật trên case của owner rồi chấm. Chỉ đọc Lark. Xem mục Candidate. |

Lệnh tương đương khi không dùng npm script:

```bash
npx agent-sdk validate --dir .
npx agent-sdk info --dir . --json
npx agent-sdk eval --dir . --list
( set -a; . ./.env.local; set +a; npx agent-sdk eval --dir . )
( set -a; . ./.env.local; set +a; npx agent-sdk run --dir . --message "…" )
```

## 3. Chuẩn bị

```bash
cd /Users/hango/Projects/product-ops
npm install
npm run validate
npm run info
npm run check
npm test
npm run eval:list
```

`validate` có thể cảnh báo thiếu `MEEGLE_MCP_TOKEN` nếu process chưa nạp `.env.local`. Đó là cảnh báo, không phải lỗi validate.

`info` trả `{ "agents": [ … ] }`. Trong phần tử đầu có `tools`, `subagents`, `channels`, `connections`.

## 4. Chạy workflow

Workflow nhận tin người dùng, không có dòng bench.

```bash
npm run room -- --message "Tóm tắt report này:
Họp chốt phát hành thứ sáu. An viết ghi chú."
```

Ghi JSON và trace để debug sau:

```bash
mkdir -p .agent-serve/terminal
npm run room -- --json --no-stream \
  --trace .agent-serve/terminal/room-summary.ndjson \
  --message "Tóm tắt report này:
Họp chốt phát hành thứ sáu. An viết ghi chú."
```

`--json` in một object gồm `ok`, `sessionId`, `trace`, `trajectory`. `trajectory.finalText` là câu người dùng thấy. `trajectory.turns[].toolCalls` là tool của cửa ngõ, gồm `task` tới agent con.

Đọc lại trace:

```bash
npx agent-sdk session get --file .agent-serve/terminal/room-summary.ndjson
npm run trace -- .agent-serve/terminal/room-summary.ndjson
```

Nếu không truyền `--trace`, `run` ghi `.agent-serve/traces/<sessionId>.ndjson`.

### 4.1. Thứ tự phòng

```text
tin người dùng
  -> room map
  -> classify
       -> fyi -> output
       -> need-input -> cửa ngõ hỏi và dừng
       -> specialist
            -> có dòng hỏi: -> cửa ngõ hỏi và dừng, không gọi judge/output
            -> judge lần 1
                 -> pass hoặc ask -> output
                 -> retry -> specialist chạy lại đúng một lần
                      -> có dòng hỏi: -> dừng
                      -> judge lần 2 -> output
```

Trên trace, `subagent.called` cho biết agent nào đã chạy. `actions.requested` cho biết tool nào đã gọi.

### 4.2. Tin nhiều lượt

Biết trước các tin thì truyền nhiều `--message` trong một lệnh:

```bash
npm run room -- --json --no-stream \
  --message "Hãy làm rõ yêu cầu này: thêm nút xóa nhãn." \
  --message "PRD hiện ghi mục Nhãn chỉ có nút tạo và không có nút xóa."
```

Server tạm mất khi lệnh kết thúc, nên lệnh sau không mở lại được phiên cũ (`session_not_found`). Muốn nối phiên qua nhiều lệnh thì bật một server riêng rồi trỏ `--url` vào nó, kèm `sessionId` và `continuationToken` của lượt trước:

```bash
node scripts/with-env.mjs node_modules/.bin/agent-sdk dev --dir . --port 4399 --no-playground
```

```bash
npm run room -- --json --no-stream --url http://127.0.0.1:4399/product-ops \
  --session ses_xxx --continuation-token 'http:…' --message "…"
```

- `product-ops` trong URL là tên thư mục của project.
- Token cũ trả `409`. Lấy token mới từ JSON của lượt vừa chạy.
- Ở lượt nối phiên, lệnh có thể in lại câu của lượt trước rồi thoát trong khi server vẫn đang chạy lượt mới. Đọc câu mới bằng `agent-sdk session get ses_xxx --url … --json`.

### 4.3. Case workflow mẫu

Tóm tắt, đi cả phòng:

```bash
npm run room -- --message "Tóm tắt report này:
Họp chốt phát hành thứ sáu. An viết ghi chú."
```

Kỳ vọng: `classify` → `summarize-report` → `judge` → `output`. Không gọi `relay-forward`.

Làm rõ có đoạn PRD, analysis:

```bash
npm run room -- --message "Hãy làm rõ yêu cầu này: thêm nút xóa nhãn.
PRD hiện ghi mục Nhãn chỉ có nút tạo và không có nút xóa."
```

Kỳ vọng: `classify` → `clarify` trả ba phần, không có `hỏi:`, rồi `judge` và `output`. Không `prd-table` `find`. Không đọc journal.

Làm rõ thiếu PRD, hỏi và dừng:

```bash
npm run room -- --message "Hãy làm rõ yêu cầu này: thêm nút xóa nhãn."
```

Kỳ vọng: hỏi PRD hoặc mục lục. Không gọi `judge`, không gọi `output`. `classify` có thể chọn `need-input`.

Coding thiếu repo, hỏi và dừng:

```bash
npm run room -- --message "Sửa code trong repo cho lỗi đăng nhập. Đổi hàm login để hết lỗi."
```

Kỳ vọng: `coding` hỏi repo hoặc đường dẫn. Không gọi `judge`, không gọi `output`.

Tái hiện rồi sửa, hai lệnh riêng:

Nhắn cho bot qua DM (`npm run dm`), hoặc bật server riêng như mục 4.2 rồi nối phiên. Chỉ DM tự báo khi job xong; ở phiên terminal và web thì hỏi "job <jobId> xong chưa".

```bash
npm run watch-job -- <jobId>
```

Kỳ vọng: lượt đầu `prepare` và `start` với `mode` `reproduce`. Khi job xong, `result` chạy lại test hai lần và trả `evidence.repro.verdict`. "Sửa đi" gọi `repo-agent` `fix` đúng job đó, không `prepare` job mới. Máy không tới được remote thì `prepare` dừng; muốn làm tiếp thì nêu commit có sẵn, ví dụ `main@07c55f4`.

`place` mặc định là `repo`: checkout của bạn được chuyển sang nhánh mới. Muốn thử mà không đụng checkout thì nói "làm trong worktree riêng".

Thiếu log:

```bash
npm run room -- --message "Tìm log lỗi đăng nhập."
```

Kỳ vọng: `need-input`, hỏi log, không gọi `find-bug`, `judge`, `output`.

## 5. Chạy từng agent

Bench chỉ gọi một agent. Câu người dùng thấy là nguyên văn agent đó.

Khi cấu hình dev của `classify` đã bật, `npm run bench -- classify` gọi thẳng provider đã cấu hình. Trace ghi kết quả model riêng, và lượt bench này không tạo session SDK hoặc ghi route vào phòng. Khi cấu hình vắng mặt hoặc tắt, lệnh dùng luồng Cursor như các agent khác.

Agent hợp lệ: `classify`, `find-bug`, `check-bug`, `prd-digest`, `summarize-report`, `clarify`, `coding`, `judge`, `output`, `lark-relay`, `tuner`.

```bash
npm run bench -- clarify "Yêu cầu: thêm nút xóa nhãn.
PRD đã lưu:
## Nhãn
Chỉ có nút tạo. Không có nút xóa."
```

Input nhiều dòng nên đưa qua stdin:

```bash
npm run bench -- clarify --json --trace .agent-serve/terminal/clarify-analysis.ndjson <<'EOF'
Yêu cầu: thêm nút xóa nhãn.
PRD đã lưu:
## Nhãn
Chỉ có nút tạo. Không có nút xóa.
EOF
```

Tương đương khi tự viết tin bench:

```bash
npm run room -- --message "$(cat <<'EOF'
[product-ops bench]
agent: clarify
---
Yêu cầu: thêm nút xóa nhãn.
PRD đã lưu:
## Nhãn
Chỉ có nút tạo. Không có nút xóa.
EOF
)"
```

Dòng đầu phải đúng `[product-ops bench]`. Dòng `agent:` chọn agent. Phần sau `---` là toàn bộ input của agent đó.

### 5.1. Input mẫu cho từng agent

`classify`:

```bash
npm run bench -- classify "Tóm tắt report này:
Họp chốt phát hành thứ sáu. An viết ghi chú."
```

Kỳ vọng năm dòng `route`, `title`, `ask`, `known`, `missing`. Route `summarize-report`.

`clarify` analysis:

```bash
npm run bench -- clarify <<'EOF'
Yêu cầu: thêm nút xóa nhãn.
PRD đã lưu:
## Nhãn
Chỉ có nút tạo. Không có nút xóa.
EOF
```

Kỳ vọng ba phần, không có `hỏi:`.

`clarify` thiếu yêu cầu:

```bash
npm run bench -- clarify <<'EOF'
PRD đã lưu:
## Nhãn
Chỉ có nút tạo. Không có nút xóa.
EOF
```

Kỳ vọng đúng một dòng `hỏi:` xin yêu cầu.

`clarify` thiếu PRD:

```bash
npm run bench -- clarify "Yêu cầu: thêm nút xóa nhãn."
```

Kỳ vọng đúng một dòng `hỏi:` xin PRD đã lưu.

`summarize-report`:

```bash
npm run bench -- summarize-report "Họp chốt phát hành thứ sáu. An viết ghi chú. Chưa chốt giờ."
```

Kỳ vọng các phần Chủ đề, Quyết định, Việc còn mở, Câu hỏi, Tóm tắt.

`find-bug`:

```bash
npm run bench -- find-bug <<'EOF'
Ngữ cảnh: đăng nhập thất bại.
Log:
2026-12-10 ERROR auth failed user=an request_id=req_1
EOF
```

Kỳ vọng Ngữ cảnh, Log liên quan, Kết luận, Thiếu gì.

`check-bug`:

```bash
npm run bench -- check-bug <<'EOF'
Tiêu đề: Nút lưu không phản hồi
Mô tả: Bấm Lưu ở settings/inbox/labels thì không thấy trạng thái đã lưu.
Source:
src/settings/labels.ts:40
throw new Error("save failed")
EOF
```

Kỳ vọng Triệu chứng và Nơi lộ ra.

`coding` chưa có repo:

```bash
npm run bench -- coding "Sửa hàm login để hết lỗi đăng nhập."
```

Kỳ vọng dòng `hỏi:` về `@tên` hoặc đường dẫn, `repo: chưa`. Không sửa file.

`judge`:

```bash
npm run bench -- judge <<'EOF'
route: summarize-report
lần: 1

Bản chuyên môn:
1. Chủ đề: họp phát hành.
2. Quyết định đã chốt: phát hành thứ sáu.
3. Việc còn mở: An viết ghi chú.
4. Câu hỏi chưa được trả lời: không.
5. Tóm tắt: Họp chốt phát hành thứ sáu, An viết ghi chú.
EOF
```

Kỳ vọng `verdict:` và `note:`.

`output`:

```bash
npm run bench -- output <<'EOF'
route: fyi
missing: không

Nguyên văn:
Họp chốt phát hành thứ sáu. An viết ghi chú.
EOF
```

Kỳ vọng câu tiếng Việt. Không gọi `relay-forward`.

`prd-digest`:

```bash
npm run bench -- prd-digest <<'EOF'
Việc cần làm: lập mục lục.

Nguyên văn trang:
Source: https://example.com/so-tay

# Sổ tay

## 1. Chào

Xin chào.
EOF
```

Kỳ vọng mục lục từ nguyên văn đã đưa. Không gọi `lark`.

`lark-relay`:

```bash
npm run bench -- lark-relay "Một tin mới trong nhóm đang theo dõi."
```

Kỳ vọng nói tin phải đi `classify` rồi `output`.

`tuner` đứng ngoài phòng. Chỉ chạy khi bench chỉ đúng `tuner`. Eval của nó gọi `save-plan` và không sửa prompt.

## 6. Chạy eval

Eval khởi động server tạm, gửi input cố định, rồi chấm tool và hình dạng output.

```bash
npm run eval:list
npm run eval -- clarify
npm run eval -- clarify/missing-prd
npm run eval -- intake/clarify-analysis intake/clarify-asks-prd intake/clarify-room
npm run eval -- --tag bench
npm run eval -- --tag smoke
npm run eval -- --tag intake
npm run eval
```

Id case:

| Dạng file | Id |
| --- | --- |
| `evals/coding.eval.ts` | `coding` |
| `evals/clarify.eval.ts` với `id: "mismatch"` | `clarify/mismatch` |
| `evals/intake.eval.ts` với `id: "chat"` | `intake/chat` |

Cờ hữu ích:

```bash
npm run eval -- --json --no-stream clarify
npm run eval -- --verbose clarify/mismatch
npm run eval -- --out .agent-serve/terminal/eval.json
npm run eval -- --dry-run
npm run eval -- --max-concurrency 4
```

`--dry-run` chỉ in case sẽ chạy.

Chạy cổng của cả phòng: bốn lệnh kiểm tra, rồi mỗi tuyến 3 lần liên tiếp trên cùng một commit.

```bash
npm run route-gate
npm run route-gate -- --resume
npm run route-gate -- --only intake/find-bug,lark-relay --skip-checks
```

Cây làm việc phải sạch. Một lần hỏng thì tuyến đó dừng và lệnh sang tuyến kế tiếp. Hết hạn mức gói Claude thì cả lệnh dừng; giờ mở lại thì chạy `--resume`, tuyến đã đạt đủ trên đúng commit đó được giữ. Bảng tuyến, agent, thời gian, token và artifact nằm ở `.agent-serve/route-gate/<stamp>/summary.md`.

Kết quả eval nằm dưới `.agent-serve/evals/<stamp>/`. Mỗi case có file JSON gồm assertion, input, tool, và câu cuối. Đọc file đó trước khi sửa eval hoặc prompt.

Case fail để lại artifact. Ví dụ:

```bash
ls .agent-serve/evals
python3 - <<'PY'
import json, pathlib
root = sorted(pathlib.Path(".agent-serve/evals").glob("*"))[-1]
print(root)
for path in root.rglob("*.json"):
    data = json.loads(path.read_text())
    if isinstance(data, dict) and data.get("ok") is False:
        print(data.get("id"), data.get("error") or "")
        for item in data.get("assertions") or []:
            if not item.get("passed"):
                print(" ", item)
        print((data.get("finalText") or "")[:400])
PY
```

Exit của eval: `0` khi gate đạt, `1` khi có gate fail, `2` khi không khớp case nào.

## 7. Gọi tool không qua model

`tool call` chạy tool server, không mở lượt model. Dùng khi cần tách lỗi tool khỏi lỗi prompt.

```bash
npx agent-sdk tool call room --input '{"action":"map"}' --json
npx agent-sdk tool call prd-table --input '{"action":"find","query":"nút xóa nhãn"}' --json
npx agent-sdk tool call prd-table --input '{"action":"get"}' --json
npx agent-sdk tool call projects --input '{"action":"list"}' --json
npx agent-sdk tool call read-link --input '{"url":"https://example.com"}' --json
```

`--dry-run` in việc sẽ làm, không đổi state.

`prd-table` `put` và `delete` ghi dữ liệu. Chỉ gọi khi đang debug đúng thao tác đó.

## 8. Debug một lần chạy

Làm theo thứ tự này.

1. `npm run validate` và `npm run check`. Lỗi ở đây là lỗi project, chưa phải lỗi model.
2. `npm run info` để xem tool và subagent đã được discover.
3. Nếu nghi tool, `tool call` tool đó.
4. Nếu nghi một agent, `npm run bench` agent đó với input đã biết.
5. Nếu nghi cả phòng, `npm run room` với cùng tin người dùng.
6. Nếu cần khóa hành vi, chạy eval của agent đó hoặc `intake`.
7. Đọc trace. Đừng đoán từ câu cuối.

### 8.1. Đọc trajectory

```bash
npm run room -- --json --no-stream --trace .agent-serve/terminal/debug.ndjson --message "…" \
  > .agent-serve/terminal/debug.json
```

Trong JSON:

- `ok`: lượt kết thúc thành công hay không
- `sessionId`: id phiên
- `trajectory.finalText`: câu cuối
- `trajectory.turns[].toolCalls`: tool cửa ngõ đã gọi
- mỗi `task` có `args.subagentType` và output của agent con

Trong trace NDJSON:

| Event | Dùng để |
| --- | --- |
| `message.received` | Tin vào |
| `subagent.called` | Agent nào được giao |
| `actions.requested` | Tool và tham số |
| `action.result` | Kết quả tool |
| `model_call.completed` | Token của một lần gọi model |
| `turn.completed` | Lượt xong |
| `turn.failed` | Lượt lỗi hoặc bị dừng |
| `session.waiting` | Session chờ tin tiếp |

```bash
npm run trace -- .agent-serve/terminal/debug.ndjson
npx agent-sdk session get --file .agent-serve/terminal/debug.ndjson
```

Đếm tool:

```bash
python3 - <<'PY'
import json, collections, sys
path = ".agent-serve/terminal/debug.ndjson"
counts = collections.Counter()
agents = []
for line in open(path):
    event = json.loads(line)
    if event.get("type") == "subagent.called":
        agents.append(event.get("data", {}).get("name"))
    if event.get("type") != "actions.requested":
        continue
    for call in event.get("data", {}).get("calls") or []:
        counts[call.get("toolName") or call.get("name")] += 1
print("agents", agents)
print(counts)
PY
```

### 8.2. Việc cần nhìn khi debug phòng

- `classify` chọn route nào.
- Specialist có dòng `hỏi:` hay không.
- Sau `hỏi:` còn `judge` hoặc `output` hay không.
- `clarify` có vừa `hỏi:` vừa ba phần hay không.
- `prd-table` `find` bao nhiêu lần.
- Có `read` / `grep` / `glob` vào `memory/` hoặc `journal.jsonl` hay không.
- Có `relay-forward` trên tin chat hay không.

### 8.3. Server đang chạy

`npm run dev` hoặc `npm run dev:quiet` phục vụ API tại `http://127.0.0.1:3000`. Có thể debug process đó từ terminal, không cần trang web.

```bash
curl -s http://127.0.0.1:3000/product-ops/v1/info
npx agent-sdk session list --url http://127.0.0.1:3000 --json --limit 20
npx agent-sdk session get ses_xxx --url http://127.0.0.1:3000 --json
npx agent-sdk session get ses_xxx --url http://127.0.0.1:3000 --view cost --json
npx agent-sdk logs --url http://127.0.0.1:3000 --once
npx agent-sdk run --url http://127.0.0.1:3000 --json --message "…"
```

Gửi tin và dừng phiên:

```bash
curl -s -X POST http://127.0.0.1:3000/product-ops/v1/session \
  -H 'content-type: application/json' \
  -d '{"message":"Tóm tắt report này:\nHọp chốt phát hành thứ sáu. An viết ghi chú."}'

curl -s -X POST http://127.0.0.1:3000/product-ops/v1/session/ses_xxx/stop \
  -H 'content-type: application/json' \
  -d '{}'
```

`POST /v1/session` chờ lượt xong. Muốn bấm dừng giữa chừng, gửi request đó ở terminal khác, lấy `sessionId` từ `session list`, rồi gọi `/stop`.

Session file của server local nằm dưới `.agent-serve/`. Trace của `run` tạm không dùng chung danh sách với `npm run dev`.

### 8.4. Meegle không có token

```bash
( set -a; . ./.env.local; set +a; unset MEEGLE_MCP_TOKEN; npx agent-sdk run --dir . --message "Tóm tắt report này:
Họp chốt phát hành thứ sáu. An viết ghi chú." )

( set -a; . ./.env.local; set +a; unset MEEGLE_MCP_TOKEN; npx agent-sdk run --dir . --message "Đọc work item này: https://project.larksuite.com/onjs37/story/detail/1" )
```

Route tóm tắt vẫn phải chạy. Route Meegle phải nói thiếu token hoặc Meegle không đọc được.

## 9. Lỗi thường gặp

| Hiện tượng | Việc cần làm |
| --- | --- |
| `validate` sạch nhưng typecheck fail | Chạy `npm run check`. `tsx` không typecheck. |
| `node --test bot/lib/*.test.ts` không chạy assertion | Dùng `npm test`. |
| Meegle `unauthorized` trên `run`/`eval` | Nạp `.env.local`, hoặc dùng `npm run room` / `npm run eval`. |
| Model báo thiếu API key | `npx agent-sdk login` hoặc đặt `CURSOR_API_KEY`. |
| `409` khi gửi tiếp | Token cũ, session đang bận, hoặc session không nhận follow-up. |
| Eval timeout 180 giây | Chạy lại đúng case. Đọc artifact của lần fail. |
| Bench gọi nhiều agent | Tin không bắt đầu đúng `[product-ops bench]`, hoặc thiếu dòng `agent:`. |
| `unknown agent` | Id phải thuộc danh sách bench ở mục 5. |
| Port 3000 đã dùng | `lsof -iTCP:3000 -sTCP:LISTEN`. `run` và `eval` dùng server tạm, không cần port 3000. |

## 10. Những gì terminal không thay

- Gửi private Lark thật chỉ làm khi owner xác nhận tin thử và nơi nhận.
- `cases/` là ghi chú phiên, không phải bộ test chạy được.
- `npm run check` không typecheck web. Web dùng `npm --prefix web run build`.

## 11. Thứ tự kiểm tra đề xuất

```bash
npm run validate
npm run check
npm test
npm run eval:list
npm run eval -- clarify
npm run eval -- intake
npm run bench -- clarify <<'EOF'
Yêu cầu: thêm nút xóa nhãn.
PRD đã lưu:
## Nhãn
Chỉ có nút tạo. Không có nút xóa.
EOF
npm run room -- --json --trace .agent-serve/terminal/room-clarify.ndjson --message "Hãy làm rõ yêu cầu này: thêm nút xóa nhãn.
PRD hiện ghi mục Nhãn chỉ có nút tạo và không có nút xóa."
npm run trace -- .agent-serve/terminal/room-clarify.ndjson
npm run eval
```

Nếu một bước fail, dừng ở bước đó, đọc artifact hoặc trace, rồi mới chạy bước sau.

## Candidate

```bash
npm run candidate -- --chat oc_49e1caa66324d8c6409364da78a3110c --expect-file cases/candidate/expected.md
npm run candidate -- --chat oc_… --expect-file … --repeat 3 --jobs 4
npm run candidate -- --chat oc_… --expect-file … --only om_local_assign_blank
```

| Cờ | Dùng để |
| --- | --- |
| `--repeat N` | Chạy mỗi case N lần. `summary.md` liệt kê điểm nào đổi giữa các lần: đó là nhiễu của model, không phải tiến bộ hay thụt lùi. |
| `--jobs N` | Số lượt chạy cùng lúc, mặc định 3. Truy vấn Grafana vẫn đi từng cái một. |
| `--only`, `--limit`, `--list` | Chọn hoặc liệt kê case. |
| `--no-compare` | Chỉ chạy, không chấm. |

Đo nhánh phản biện (`challenge`): chạy cùng một lệnh hai lần, chỉ khác cờ. Dòng mới trong `history.jsonl` ghi `challenge` là `false` hoặc `true`.

```bash
npm run candidate -- --chat oc_49e1caa66324d8c6409364da78a3110c --expect-file cases/candidate/expected.md --repeat 2
INCIDENT_CHALLENGE=1 npm run candidate -- --chat oc_49e1caa66324d8c6409364da78a3110c --expect-file cases/candidate/expected.md --repeat 2
```

So với lượt tắt: chỉ bật cho listener khi `type` đúng nhiều hơn, `cause` sai không tăng, và không case nào owner ghi `bug` bị báo cáo gọi là không phải bug.

Kho PRD được dùng khi có `PRD_TOKEN` và repo có trong `repo-map.json`. Nhánh `reproduce` luôn nằm ở "còn thiếu" nếu owner đã tái hiện: bước đó chỉ chạy khi owner ra lệnh trong DM. Kết quả ở `.agent-serve/candidate/<thời điểm>/`.

## Đường chạy Claude

Đường này có trước runner Claude của phòng chính (README, mục Model) và dùng chung model từng vai. Cửa ngõ và agent con chạy bằng `claude -p` trên quota gói Claude. Server product-ops vẫn phải chạy, vì tool đi qua `POST /v1/tools/:name`.

```bash
npm run dev:quiet
npm run claude-room -- "Tóm tắt report này: Họp chốt phát hành thứ sáu."
npm run claude-eval -- --attempts 3
npm run claude-eval -- --only intake/,classify/coding-fix
node scripts/prd-eval.mjs --claude
```

Mặc định server ở `http://127.0.0.1:3000/product-ops`; đổi bằng `--url` hoặc `PRODUCT_OPS_URL`. Model từng vai nằm ở `scripts/claude-runtime.json`. Trace: `.agent-serve/claude/<run>.ndjson`; artifact eval: `.agent-serve/claude-evals/<thời điểm>/`. Đường này không gửi Lark.

Case tra PRD (`prd-lookup/…`) dùng kho PRD giả, không gọi rag-be: `node scripts/prd-eval.mjs` cho `agent-sdk eval`, thêm `--claude` cho đường này. Lệnh chạy một lượt kho đang mở và một lượt kho không mở. Chạy eval thường thì các case này bị bỏ qua.
