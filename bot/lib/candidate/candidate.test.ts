import assert from "node:assert/strict";
import test from "node:test";
import type { LarkRawMessage } from "../lark-normalize";
import type { Branch } from "../investigate/branch";
import { aggregate, compare, comparePrd, compareRepo, missingBranches, noisyFields } from "./compare";
import { assertBlind, bindExpectations, extractCases, parseConclusion } from "./parse";
import { runBlind } from "./run";

const REPLY = `Loại: bug
Repo: cs-frontend, wellytalk-monorepo
PRD: Meegle 16777980
Kết luận: Backend che số điện thoại theo nội dung câu trả lời,
nên User ID toàn số cũng bị che.
Hành động: chờ quyết định sản phẩm
Cách tìm: PRD → Meegle → BE → FE`;

test("parseConclusion reads the six lines, multi-line values and missing accents", () => {
  const c = parseConclusion(REPLY)!;
  assert.deepEqual(c.repo, ["cs-frontend", "wellytalk-monorepo"]);
  assert.equal(c.type, "bug");
  assert.equal(c.prd, "Meegle 16777980");
  assert.match(c.conclusion, /User ID toàn số cũng bị che/);
  assert.equal(c.action, "chờ quyết định sản phẩm");
  const plain = parseConclusion("Loai: dung thiet ke\nPRD: khong co\nKet luan：by design\nRepo: -")!;
  assert.equal(plain.conclusion, "by design");
  assert.equal(plain.prd, undefined);
  assert.deepEqual(plain.repo, []);
  assert.equal(parseConclusion("chắc là lỗi FE"), undefined);
  assert.equal(parseConclusion("Loại: bug\nRepo: x"), undefined); // no conclusion line
});

const raw = (id: string, extra: Partial<LarkRawMessage> = {}): LarkRawMessage => ({
  message_id: id, chat_id: "oc_cand", msg_type: "text", content: "x", create_time: "2026-12-16 10:00", sender: { id: "ou_a", name: "A", sender_type: "user" }, ...extra,
});

test("extractCases pairs a forward with its conclusion reply, in thread or by root id, and strips the replies from the forward", () => {
  const fwd = raw("om_f1", { msg_type: "merge_forward", content: "<forwarded_messages>\nLucy: User ID bị che\n", thread_id: "omt_1", thread_replies: [raw("om_r1", { content: "để em xem" }), raw("om_r2", { content: REPLY, create_time: "2026-12-16 10:05" })] });
  const fwd2 = raw("om_f2", { msg_type: "merge_forward", content: "<forwarded_messages>\nBob: lỗi khác\n" });
  const reply2 = raw("om_r3", { root_id: "om_f2", parent_id: "om_f2", content: "Kết luận: đúng thiết kế" });
  const noConclusion = raw("om_f3", { thread_replies: [raw("om_r4", { content: "ok" })] });
  const cases = extractCases([fwd, fwd2, reply2, noConclusion]);
  assert.deepEqual(cases.map((c) => c.messageId), ["om_f1", "om_f2"]);
  assert.equal(cases[0]!.forward.thread_replies, undefined);
  assert.ok(!JSON.stringify(cases[0]!.forward).includes("Backend che số"));
  assert.deepEqual(cases[0]!.conclusionMessageIds, ["om_r2"]);
  assert.throws(() => assertBlind({ ...cases[1]!, forward: { ...cases[1]!.forward, content: "Kết luận: đúng thiết kế. ".repeat(4) }, expected: { conclusion: "Kết luận: đúng thiết kế. ".repeat(4), repo: [] } }), /chạy mù/);
});

test("compare helpers: repo, PRD id and missing evidence branches", () => {
  assert.equal(compareRepo(["cs-frontend", "wellytalk-monorepo"], ["cs-frontend"]), 1);
  assert.equal(compareRepo(["cs-frontend"], ["cs-frontend"]), 2);
  assert.equal(compareRepo(["cs-frontend"], ["other"]), 0);
  assert.equal(compareRepo([], ["x"]), null);
  assert.equal(comparePrd("Meegle 16777980", "ticket #16777980 ..."), 2);
  assert.equal(comparePrd("Meegle 16777980", "không có"), 0);
  assert.equal(comparePrd("mục Welcome message", "x"), null);
  const ev = (type: string, status: string) => ({ id: type, type, status, source: "s", excerpt: "", provenance: "p" }) as never;
  assert.deepEqual(missingBranches("PRD → Meegle → BE → FE", [ev("lark", "success"), ev("source", "success")]), ["prd"]);
  assert.deepEqual(missingBranches("đọc ảnh rồi xem log", [ev("image", "missing"), ev("log", "success")]), ["image"]);
  assert.deepEqual(missingBranches(undefined, []), []);
  const agg = aggregate([{ marks: { type: 2, repo: null, prd: 0, cause: 1, code: null, action: 2 }, notes: {}, missingBranches: ["image"], deviation: "" }]);
  assert.deepEqual(agg.byField.cause, { graded: 1, right: 0, partial: 1, wrong: 0 });
  assert.equal(agg.byField.repo, undefined);
  assert.deepEqual(agg.missingBranches, { image: 1 });
});

test("runBlind: the model and the branches never see the expected conclusion; a non-bug is still investigated and says so", async () => {
  const seen: string[] = [];
  const triage = async (_s: string, req: string) => (seen.push(req), JSON.stringify({ classification: "non_bug", confidence: 0.8, projects: [{ project: "proj_a", score: 0.9 }], missing: [] }));
  const reportModel = async (system: string, req: string) => {
    seen.push(req);
    return system.includes("kiểm tra một báo cáo") ? '{"verdict":"pass","issues":[]}' : JSON.stringify({ summary: "Welcome message dùng màu tin nhắn agent.", facts: [{ text: "thread nói chữ cùng màu nền", evidenceIds: [evidenceId] }], missing: [], hypotheses: [], codeAreas: [], nextAction: "Đọc PRD", approvalActions: [] });
  };
  let evidenceId = "";
  const larkLike: Branch = { id: "lark", run: async ({ messages }) => { seen.push(messages.map((m) => m.content).join("\n")); return [{ source: "lark:x", excerpt: "thread: chữ welcome cùng màu nền", provenance: "stored thread", status: "success", freshness: "cached" }]; } };
  const fwd = raw("om_f9", { msg_type: "merge_forward", content: "<forwarded_messages>\n[2026-12-16T10:00:00+07:00] Lucy:\n    Why is the welcome message the same color as the background?\n", thread_replies: [raw("om_r9", { content: REPLY })] });
  const [c] = extractCases([fwd]);
  // evidence ids are deterministic: ev:<incident>:v<n>:lark:0; resolve it lazily from the first report request
  const model = async (s: string, r: string) => {
    if (!evidenceId) evidenceId = /\[id: (ev:[^\]]+)\]/.exec(r)?.[1] ?? "";
    return reportModel(s, r);
  };
  const result = await runBlind(c!, {
    chatId: "oc_cand", projects: [{ id: "proj_a", keywords: ["welcome"] }], triage, reportModel: model, branches: { lark: larkLike },
    repoReady: async () => false, now: () => new Date("2026-12-16T03:00:00.000Z"),
  });
  assert.ok(seen.length >= 3);
  assert.ok(seen.every((s) => !s.includes("Backend che số") && !s.includes("16777980")), "the expected conclusion leaked into a model input");
  assert.equal(result.triage?.classification, "non_bug");
  assert.equal(result.mode, "forced");
  assert.equal(result.project, "proj_a");
  assert.ok(result.report?.summary.includes("Welcome"), JSON.stringify(result));
});

test("bindExpectations binds `## om_xxx` blocks by id, falls back to position for the rest, and rejects unknown ids", () => {
  const fwd = (id: string): LarkRawMessage => ({ message_id: id, msg_type: "merge_forward", content: `forward ${id}`, thread_replies: [] }) as LarkRawMessage;
  const msgs = [fwd("om_a"), fwd("om_b"), fwd("om_c"), fwd("om_d")];
  const text = "# t\n\n## om_a — một\nKết luận: A đúng thiết kế\n\n## không id\nKet luan: cuối cùng\n\n## om_b\nLoại: bug\n";
  const cases = bindExpectations(text, msgs);
  assert.deepEqual(cases.map((c) => [c.messageId, c.expected.conclusion]), [["om_a", "A đúng thiết kế"], ["om_d", "cuối cùng"]]);
  assert.equal("thread_replies" in cases[0]!.forward, false);
  assert.throws(() => bindExpectations("## om_zzz\nKết luận: x\n", msgs), /om_zzz/);
  const local = bindExpectations("## om_local_draft — nháp\nTin gốc: text disappears\nwhen switching\nLoại: bug\nKết luận: mất nháp\n", msgs);
  assert.equal(local[0]!.messageId, "om_local_draft");
  assert.equal(local[0]!.forward.content, "text disappears\nwhen switching");
  assert.equal(local[0]!.expected.conclusion, "mất nháp");
  assert.throws(() => bindExpectations("## om_local_x\nKết luận: y\n", msgs), /Tin gốc/);
});

test("missingBranches ghi nhánh reproduce khi owner đã tái hiện; noisyFields chỉ nêu điểm đổi giữa các lần chạy", () => {
  assert.deepEqual(missingBranches("Kiểm tra source BE → Chạy reproduce thật để chứng minh giả thuyết", [{ id: "e", type: "source", status: "success", source: "", excerpt: "", provenance: "" }]), ["reproduce"]);
  assert.deepEqual(missingBranches("Tái hiện trên máy", []), ["reproduce"]);
  const marks = (cause: 0 | 1 | 2) => ({ marks: { type: 2 as const, repo: 2 as const, prd: null, cause, code: null, action: 1 as const } });
  assert.deepEqual(noisyFields([{ id: "a", cmp: marks(1) }, { id: "a", cmp: marks(2) }, { id: "b", cmp: marks(0) }, { id: "b", cmp: marks(0) }]), [{ id: "a", field: "cause", marks: [1, 2] }]);
});

test("a long grader note is cut, not a reason to lose the score", async () => {
  const model = async () => JSON.stringify({ type: 2, cause: 2, action: 1, deviation: "d".repeat(2_000), notes: { type: "t".repeat(900), action: "a".repeat(900) } });
  const c = await compare({ conclusion: "x", type: "bug", action: "sửa", repo: [] }, { mode: "natural", evidence: [] }, { model, repoNames: [] });
  assert.deepEqual([c.marks.type, c.marks.cause, c.marks.action], [2, 2, 1]);
  assert.equal(c.notes.type!.length, 300);
  assert.equal(c.deviation.length, 900);
});
