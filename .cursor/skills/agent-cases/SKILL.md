---
name: agent-cases
description: >-
  Quy ước test case của product-ops. Dùng khi thêm hoặc sửa một subagent,
  viết eval, dựng ô thử agent, lưu case từ phiên thật, hoặc lập plan tối ưu prompt.
---

# Test case của product-ops

Mỗi agent một bộ eval chạy được. Cả phòng có bộ riêng. Case nhặt từ phiên thật là markdown trong repo, không được lệnh test tự chạy.

## Bộ chạy

File `evals/<id>.eval.ts`. Lệnh `agent-sdk eval` chỉ đọc các file này. Cách chạy eval, bench, và đọc artifact bằng terminal: `.cursor/skills/terminal-run/SKILL.md`.

- Một case khóa khuôn và tool. Đúng `route`, đủ dòng bắt buộc, đúng tool được gọi hoặc bị cấm. Câu `title` và `ask` viết khác vẫn đạt.
- Case thử riêng một agent gửi tin bắt đầu bằng `[product-ops bench]`, dòng `agent: <id>`, rồi `---`, rồi input của agent đó. Cửa ngõ chỉ `task` đúng agent đó.
- Case cả phòng nằm ở `evals/intake.eval.ts` và `evals/lark-relay.eval.ts`. Tin là tin người dùng, không có dòng bench.

Agent mới chỉ xong khi có `evals/<id>.eval.ts` với ít nhất một `calledSubagent("<id>")`, một dòng form trong `BENCH_FIELDS` của `bot/lib/room-view.ts` nếu agent nằm trong phòng, và id của agent trong mục Bench của `bot/instructions.md`.

## Hồ sơ để đọc sau

`cases/` không được eval đọc. Ghi khi làm việc trên phiên thật.

- `cases/<id>/<slug>.md` là một agent.
- `cases/session/<slug>.md` là cả phiên.
- `cases/plans/<slug>.md` là plan tối ưu. Agent tối ưu chỉ viết file này. Người duyệt rồi tự sửa `instructions.md`.

```markdown
---
id: classify/2026-12-10-abc123-t1
agent: classify
scope: agent
source: session
session: ses_abc
turn: 1
grade: 4
---

# Input

# Trace

# Đáp đã thấy

# Điểm sai

# Kỳ vọng

# Output mong muốn
```

`scope: session` thì `agent` bỏ trống và thêm mục `# Từng agent`. `grade` là điểm 1 đến 5. Điểm 1 đến 3 có dòng trong `# Điểm sai`. `# Output mong muốn` ghi cùng lúc chấm, và được bỏ trống nếu người dùng không điền.

Tab Trace log trên hồ sơ agent ghi file này. Tên file là `YYYY-MM-DD-<6 ký tự cuối session>-t<lượt>.md`. Chấm lại cùng phiên, cùng agent, cùng lượt thì ghi đè. File gồm input, trace (tên tool và một dòng tóm tắt), đáp đã thấy, điểm sai, và output mong muốn. Eval không đọc file này.

Tab Ghi chú trên hồ sơ một agent liệt kê mọi case đã chấm của agent đó. Case có `settled:` là đã nằm trong plan được đánh dấu đã làm, và ẩn khỏi danh sách mặc định. Case cả phiên nằm ở `cases/session/`, không hiện trên tab của một agent.

## Plan

Agent `tuner` đứng ngoài phòng, nhãn Tối ưu. Phân loại không giao nó. Không có ô thử. Bấm dòng đó mở danh sách plan.

Người dùng tick ghi chú trên tab Ghi chú rồi bấm Lập plan. Một plan cho một agent, chỉ gồm các ghi chú đã tick. Ghi chú trái nhau thì plan nêu cả hai và không chọn. Plan được đề xuất sửa prompt trong `bot/` (`instructions.md` của cửa ngõ, skill, `instructions.md` của agent). Mỗi đề xuất có đoạn hiện tại, đoạn đề xuất, và lý do trỏ tới file ghi chú. Plan không đề xuất sửa tool, `bot/lib/`, `bot/channels/`, hay eval.

Nút Duyệt chạy lại `tuner` và viết mục trước/sau cụ thể hơn vào cùng file. Không sửa file prompt. Nút Đã làm đổi `status` thành `done` và ghi `settled:` vào các case của plan. File vẫn còn. Người dùng tự sửa prompt.

```markdown
---
id: plans/classify
agent: classify
status: draft
cases:
  - cases/classify/2026-12-10-abc123-t1.md
---

# Việc cần sửa

## bot/subagents/classify/instructions.md

### Hiện tại

### Đề xuất

### Lý do

# Mâu thuẫn

# Trước / sau
```

`status` là `draft`, `approved`, hoặc `done`. Plan `done` ẩn khỏi danh sách mặc định.
