# Mục tiêu: phòng product-ops chạy xuyên suốt với model thật

Dành cho phiên Claude Code chạy trực tiếp trên máy Mac của owner, trong worktree của nhánh `optimize/e2e-routes`. Tự chạy tới khi đạt hoặc chạm điều kiện dừng, không hỏi giữa chừng trừ các mục ở "Phải hỏi".

## Đạt khi

1. `npm run check`, `npm test`, `npm run validate`, `npm --prefix web run build` đều exit 0 trên macOS.
2. `npm run route-gate` không kèm cờ `--only`, `--times`, `--skip-checks` thoát mã 0: 12 tuyến, mỗi tuyến 3 lần liên tiếp, cùng một commit. Được dùng `--resume`.
3. Bảng `summary.md` của lần đó có đủ agent, kết quả, thời gian, token, artifact.
4. Một subagent chỉ đọc đã soát `git diff d98db08..HEAD` và không còn lỗi chặn.

## Vòng làm

1. Chạy `npm run route-gate` ở nền, vì cả lượt lâu hơn giới hạn một lệnh Bash. Theo dõi bằng `summary.md` mới nhất trong `.agent-serve/route-gate/`.
2. Tuyến hỏng: đọc `evals/**/*.json`, `events/*.ndjson`, `output.log` trong artifact, rồi mới kết luận nguyên nhân.
3. Sửa nguyên nhân ở prompt, skill hoặc code. Thử lại riêng tuyến đó: `npm run route-gate -- --only <id> --skip-checks`.
4. Commit. Mỗi commit mới làm mất kết quả cũ, nên chỉ chạy lại cả cổng khi các tuyến hỏng đã đạt khi chạy riêng.

Không sửa file trong worktree khi cổng đang chạy.

## Sau khi cổng đạt: đo chất lượng báo cáo

Các sửa đổi ngày 2026-12-27 (HANDOVER §7b) chưa đo bằng model thật. Lệnh chỉ đọc Lark, không gửi. Worktree cần cấu hình model và danh mục project của checkout chính:

```bash
cp ~/Projects/product-ops/bot/subagents/classify/model.dev.local.json bot/subagents/classify/
npm run candidate -- --chat oc_49e1caa66324d8c6409364da78a3110c \
  --expect-file cases/candidate/expected.md --repeat 2 \
  --only om_x100b7d0219d454b0fe79193c9f8b020,om_local_draft_switch,om_local_assign_blank,om_local_widget_access_denied \
  --state ~/Projects/product-ops/.agent-serve/terminal-gate/kv.json
```

So với mốc 2026-12-26: nguyên nhân 0 đúng, 5 một phần, 3 sai; 3/8 báo cáo bị chặn. Ghi cả hai bảng, kể cả khi kém đi. Không sửa `expected.md`.

## Được tự làm

Cài thư viện theo lockfile, sửa prompt, skill, code, test trong repo này, commit trên nhánh này.

## Phải hỏi

- Đổi hoặc nới một eval. Nếu eval sai, nêu bằng chứng và chờ owner.
- Push, mở PR, gửi Lark thật, đổi model hay hạn dùng trong `scripts/claude-runtime.json`, đụng repo khác hoặc checkout chính.

## Dừng khi

- Đạt đủ bốn điều trên; hoặc
- một tuyến hỏng cùng nguyên nhân sau 3 lần sửa; hoặc sau 30 lượt; hoặc hết hạn mức gói Claude.

Khi dừng sớm, ghi tuyến nào đạt, tuyến nào chưa, vì sao, và đường dẫn `summary.md`.

## Đã biết

- Trên Linux bốn lệnh kiểm tra đã exit 0 (316/316 test). Chưa tuyến nào chạy với model thật.
- `intake/clarify-asks-prd` giả định chưa có PRD. Kho PRD đang bật và tìm thấy đoạn về nhãn thì case có thể hỏng vì lý do đó: nêu bằng chứng, không tự nới.
- `check-bug-widget-link` tự lặp 2 lần, nên 3 lần của cổng là 6 lượt thật.
