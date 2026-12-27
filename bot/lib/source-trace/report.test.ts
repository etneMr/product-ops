import assert from "node:assert/strict";
import test from "node:test";
import type { EvidenceItem, PersonalReport } from "../contracts";
import { renderReport } from "../report/render";
import { codeTraceLines } from "./report";

const ev = (over: Partial<EvidenceItem>): EvidenceItem => ({
  schemaVersion: 1, evidenceId: "e1", type: "source", source: "repo:cs-chat-rpc", retrievedAt: "2026-12-17T00:00:00.000Z", scope: {},
  excerpt: "- close.go:2 [code: ERR_CONV_CLOSED] x\n\nLịch sử close.go:2\nĐộ tin cậy: commit-đưa-vào; đã vào bản deploy: unknown\nĐưa vào: d30ffd4 2026-10-01 feat: closed (#9) (PR 9) — Dev A\nSửa gần nhất: d30ffd4 2026-10-01 feat: closed (#9) (PR 9) — Dev A\nĐổi trong 14 ngày trước lúc báo:\n  - abc1234 2026-12-10 fix: log — Dev B",
  provenance: "git grep tất định ở ref main@71b7735 (2026-12-15) theo mốc (code)", freshness: "live", status: "success", ...over,
}) as EvidenceItem;

test("codeTraceLines: dòng truy vết do host dựng, không đoán khi thiếu lịch sử", () => {
  const lines = codeTraceLines([ev({}), ev({ evidenceId: "e2", excerpt: "model: không có khối lịch sử" }), ev({ evidenceId: "e3", status: "missing" }), ev({ evidenceId: "e4", type: "lark" })]);
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /^close\.go:2 \(cs-chat-rpc @ main@71b7735 \(2026-12-15\)\) — đưa vào bởi d30ffd4/);
  assert.match(lines[0]!, /tin cậy: commit-đưa-vào; đã deploy: unknown; 1 commit đổi trong 14 ngày.*\[e1\]$/);
  const tagged = codeTraceLines([ev({ excerpt: "Lịch sử close.go:2\nĐộ tin cậy: nghi-vấn; đã vào bản deploy: no (so với release-v1.2.3, 2026-12-10; suy từ tag trên máy, chưa chứng minh prod chạy bản này)" })]);
  assert.match(tagged[0]!, /đã deploy: no theo tag release-v1\.2\.3 \(2026-12-10\)/);
});

test("codeTraceLines: commit nhắc ticket thành một dòng riêng, kèm bản phát hành đầu tiên", () => {
  const [line, ...rest] = codeTraceLines([ev({ source: "repo:wellytalk-monorepo", excerpt: "Ticket 16810262 — 38f06b1 2026-12-16 fix(widget): button — Dev\nCó từ bản: release-v1.4.4 (2026-12-16; suy từ tag trên máy)\nFile đổi: a.ts" })]);
  assert.equal(line, "ticket 16810262 (wellytalk-monorepo): 38f06b1 2026-12-16 fix(widget): button — Dev; có từ release-v1.4.4 (2026-12-16) [e1]");
  assert.equal(rest.length, 0);
});

test("renderReport: có mục Truy vết code khi có codeTrace, không thì bỏ", () => {
  const base = { schemaVersion: 1, incidentId: "i1", reportVersion: 1, investigationVersion: 1, summary: "s", facts: [], missing: [], hypotheses: [], codeAreas: [], nextAction: "n", approvalActions: [], refs: { chatIds: [], threadIds: [], rootMessageIds: [], messageIds: [] }, contentHash: "h", createdAt: "2026-12-17T00:00:00.000Z" } as unknown as PersonalReport;
  const inc = { incidentId: "i1", project: { status: "resolved", project: "p" } } as never;
  assert.ok(!renderReport(base, inc).includes("Truy vết code"));
  const out = renderReport({ ...base, codeTrace: codeTraceLines([ev({})]) }, inc);
  assert.match(out, /5b\. Truy vết code[\s\S]*close\.go:2/);
});
