# product-ops

Agent SDK project (`@grok/agent-sdk`). This file is
for coding agents editing the project. The served agent's prompt is
`bot/instructions.md`.

## Loop

```bash
agent-sdk validate --dir .
agent-sdk info --dir . --json
agent-sdk run --dir . --message "..."
agent-sdk eval --dir .
npm run check
npm run room -- --message "..."
npm run bench -- clarify "..."
npm test
npm run claude-room -- --url http://127.0.0.1:3000/product-ops "..."
npm run claude-eval -- --attempts 3
```

Tới hết 7/1/2027 mọi lượt chạy bằng Claude (`bot/lib/claude-runner.ts`), không gọi Cursor. Model từng vai và ngày
kết thúc ở `scripts/claude-runtime.json`; thêm agent mới thì thêm một dòng ở đó. SDK được vá bởi `npm run patch`.

Bot thật nghe Lark chạy bằng `npm run stable` từ `~/.product-ops/stable/product-ops`, port 3100/5180. Không sửa code
ở đó và không tắt nó; thử ở đây bằng `npm run dev` (3000/5173, không nghe Lark). Chi tiết ở README, mục Chạy.

`claude-room` và `claude-eval` là đường Claude cũ, cần server đang chạy.

Chạy workflow, từng agent, test, và debug bằng terminal:
`.cursor/skills/terminal-run/SKILL.md`. Chi tiết lệnh: `docs/terminal.md`.

Run the CLI under Node, never Bun.

## Layout

- `bot/instructions.md` is the always-on prompt. Keep it short.
- `bot/tools/<name>.ts` is one tool per file. The filename is the tool name.
- `bot/lib/` is shared code. Never discovered.
- `evals/` is filesystem evals (`evals/evals.config.ts` required).
  Not `bot/evals/`. That path is ignored.
- Each subagent has `evals/<id>.eval.ts`. Session notes live in `cases/`
  and are not executed. `tuner` sits outside the room and writes
  `cases/plans/`; it does not edit prompts. Convention:
  `.cursor/skills/agent-cases/SKILL.md`.

## Do not

- Grow host TypeScript for formatting, classification, or reply composition.
  That stays in instructions/skills. Host code owns auth, idempotency,
  evidence seeding, and side-effect gates.
- Add npm deps on a first cut. Stick to what `@grok/agent-sdk` already ships.
- Point `serve` at a parent folder during bring-up. It mounts every sibling.

## Pointers

- UI sáng, nét pixel, avatar robot: `.cursor/skills/ui-pixel/SKILL.md`
- Chạy, test, debug bằng terminal: `.cursor/skills/terminal-run/SKILL.md`
- Package loop: `node_modules/@grok/agent-sdk/AGENTS.md`
- Skills: `node_modules/@grok/agent-sdk/skills/` (`create-agent`, `deploy`, `evals`, `hillclimb`, `debug`)
- Docs: `npx @grok/agent-sdk docs`
- LLM docs index: `node_modules/@grok/agent-sdk/dist/docs/llms.txt`
