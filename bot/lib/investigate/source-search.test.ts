import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { EvidenceItem, Incident, IncomingMessage } from "../contracts";
import { runBranch } from "./branch";
import { citedRegions, gitLocator, sourceBranch, ticketIds } from "./branches/source";
import { searchBrief, verifyPaths } from "./branches/source-search";
import { planBranches } from "./plan";

const NOW = () => new Date("2026-12-15T03:00:00.000Z");
const msg = (content: string): IncomingMessage => ({
  schemaVersion: 1, chatId: "oc_x", messageId: "om_1", sender: { id: "ou_a", name: "A", type: "user" }, createdAt: "2026-12-15T01:00:00.000Z",
  messageType: "text", content, resources: [], deleted: false, edited: false, ingestedAt: "2026-12-15T02:00:00.000Z",
});
const incident = { schemaVersion: 1, incidentId: "inc1", investigationVersion: 1, project: { status: "resolved", project: "p1" }, evidenceIds: [], history: [], state: "investigating" } as unknown as Incident;
const ev = (type: EvidenceItem["type"], excerpt: string, status: EvidenceItem["status"] = "success"): EvidenceItem => ({ schemaVersion: 1, evidenceId: `e_${type}`, type, source: "s", retrievedAt: NOW().toISOString(), scope: {}, excerpt, provenance: "p", freshness: "live", status });

function repo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "repo-"));
  mkdirSync(path.join(dir, "src"));
  writeFileSync(path.join(dir, "src/mask.ts"), "export const mask = (v: string) => v.replace(/\\d/g, '*');\n");
  return dir;
}

test("verifyPaths keeps real files and marks invented ones", () => {
  const dir = repo();
  const r = verifyPaths("Vùng code: src/mask.ts:1 — che số; src/mask.ts:99 — bịa dòng; src/ghost/phone.ts:9 — bịa; index.ts", dir);
  assert.ok(r.text.includes("src/mask.ts:1"));
  assert.ok(r.text.includes("[không thấy dòng: src/mask.ts:99]"));
  assert.ok(r.text.includes("[không thấy file: src/ghost/phone.ts]"));
  assert.deepEqual(r.missing, ["src/mask.ts:99", "src/ghost/phone.ts"]);
  assert.ok(r.text.includes("index.ts")); // a bare name is not a path claim
  assert.equal(verifyPaths("../../etc/passwd.json", dir).missing.length, 0); // outside the repo: never probed
});

test("search brief carries image and PRD evidence but not thread evidence twice, and redacts credentials", () => {
  const brief = searchBrief([msg("User ID bị che\npassword: hunter2")], [ev("image", "Màn hình: User ID ****123"), ev("lark", "dup"), ev("prd", "bỏ", "missing")], { id: "cs", path: "/x" });
  assert.ok(brief.includes("User ID ****123"));
  assert.ok(!brief.includes("dup") && !brief.includes("hunter2") && !brief.includes("bỏ"));
});

test("source branch: anchors win; a thread without anchors goes to the symptom search, with invented paths marked", async () => {
  const dir = repo();
  const calls: string[] = [];
  const deps = {
    repoPath: async () => dir,
    locate: async () => [],
    search: async (r: { id: string }, brief: string) => (calls.push(`${r.id}|${brief.includes("User ID")}`), "Vùng code: src/mask.ts:1 — che; src/nope/a.ts:2 — bịa"),
    extraRepos: async () => [{ id: "backend", path: dir }, { id: "dup-of-project", path: dir }],
  };
  const [item, ...rest] = await runBranch({ branch: sourceBranch(deps), incident, messages: [msg("User ID bị che")], project: "p1", evidence: [ev("image", "x")], now: NOW });
  assert.equal(item!.status, "success");
  assert.ok(item!.excerpt.includes("[không thấy file: src/nope/a.ts]"));
  assert.ok(item!.provenance.includes("đã bị đánh dấu"));
  assert.deepEqual(calls, ["p1|true"]); // extra repos with the same path as the project are not searched twice
  assert.equal(rest.length, 0);

  calls.length = 0;
  await runBranch({ branch: sourceBranch({ ...deps, pickRepos: async () => [{ id: "picked", path: dir }] }), incident, messages: [msg("User ID bị che")], project: "p1", now: NOW });
  assert.deepEqual(calls, ["picked|true"]); // picked repos replace the project's own and the extra ones

  calls.length = 0;
  await runBranch({ branch: sourceBranch({ ...deps, pickRepos: async () => [{ id: "picked", path: dir }] }), incident, messages: [msg("User ID bị che")], now: NOW });
  assert.deepEqual(calls, ["picked|true"]); // no project: the picked repos are enough

  calls.length = 0;
  await runBranch({ branch: sourceBranch({ ...deps, locate: async () => [{ file: "src/mask.ts", text: "x" }] }), incident, messages: [msg("lỗi ở src/mask.ts:1")], project: "p1", now: NOW });
  assert.deepEqual(calls, []);

  const failing = await runBranch({ branch: sourceBranch({ ...deps, search: async () => { throw new Error("boom"); } }), incident, messages: [msg("User ID bị che")], project: "p1", now: NOW });
  assert.notEqual(failing[0]!.status, "success");
});

test("plan runs image and PRD before source so the search sees them", () => {
  const withImage = { ...msg("x"), resources: [{ kind: "image", key: "img_1" }] };
  const order = planBranches({ incident, messages: [withImage], prdMapped: true, sourceReady: true }).map((p) => p.branch);
  assert.ok(order.indexOf("image") < order.indexOf("source") && order.indexOf("prd") < order.indexOf("source"));
});

test("source branch: git grep tất định ở ref main + lịch sử, không gọi model; repo owner không bị đụng", async () => {
  const { execFileSync } = await import("node:child_process");
  const { realpathSync, readFileSync } = await import("node:fs");
  const { pinRepo } = await import("../source-trace/pin");
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const sh = (cwd: string, args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8" });
  const dir = path.join(realpathSync(mkdtempSync(path.join(tmpdir(), "src-int-"))), "svc");
  const trees = path.join(path.dirname(dir), "trees");
  mkdirSync(dir);
  sh(dir, ["init", "-q", "-b", "main"]);
  writeFileSync(path.join(dir, "close.go"), 'package x\nvar E = errors.New("ERR_CONV_CLOSED")\n');
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-qm", "feat: closed (#9)"]);
  sh(dir, ["checkout", "-qb", "wip"]);
  writeFileSync(path.join(dir, "close.go"), "package x // chưa commit\n");

  let modelCalls = 0;
  const deps = { repoPath: async () => dir, locate: async () => [], pin: (r: { id: string; path: string }) => pinRepo(r, { root: trees }), search: async () => (modelCalls++, "model") };
  const [item] = await runBranch({ branch: sourceBranch(deps), incident, messages: [msg("Hiện lỗi ERR_CONV_CLOSED khi gửi")], project: "p1", now: NOW });
  assert.equal(item!.status, "success");
  assert.equal(modelCalls, 0);
  assert.match(item!.excerpt, /close\.go:2/);
  assert.match(item!.excerpt, /Đưa vào: [0-9a-f]{7} .* feat: closed \(#9\) \(PR 9\)/);
  assert.match(item!.provenance, /ref main@[0-9a-f]{7}/);
  assert.equal(readFileSync(path.join(dir, "close.go"), "utf8"), "package x // chưa commit\n");

  const [anchored] = await runBranch({ branch: sourceBranch({ ...deps, locate: gitLocator }), incident, messages: [msg("stack close.go:2")], project: "p1", now: NOW });
  assert.equal(anchored!.status, "success");
  assert.match(anchored!.excerpt, /Lịch sử close\.go:2[\s\S]*Sửa gần nhất: [0-9a-f]{7}/);

  let searched = false;
  const [pinFailed] = await runBranch({ branch: sourceBranch({ ...deps, pin: async () => { throw new Error("main ref missing"); }, search: async () => (searched = true, "model") }), incident, messages: [msg("ERR_CONV_CLOSED")], project: "p1", now: NOW });
  assert.notEqual(pinFailed!.status, "success");
  assert.equal(searched, false, "không rơi về working tree khi pin ref lỗi");
});

test("the search brief describes an odd link instead of dropping it, and never shows the opaque part", () => {
  const code = Buffer.from(`01a25b71-0000-76b4-956e-bcb2b933d9f4|${"c".repeat(64)}`).toString("base64");
  const brief = searchBrief([msg(`Access denied https://widget.example.com/${code} user_id= ' ' & user_name = ' '`)], [], { id: "fe", path: "/x" });
  assert.match(brief, /không có dấu \?/);
  assert.match(brief, /nằm ngoài link: user_id = \(chỉ có "' '"\) & user_name/);
  assert.ok(!brief.includes(code) && !brief.includes("c".repeat(30)));
  assert.ok(!searchBrief([msg("xem https://a.example.com/docs/page")], [], { id: "fe", path: "/x" }).includes("<<<LINK"));
});

test("source branch: text seen only in an image, or an odd link, still sends the search to the model; a quoted error does not", async () => {
  const { execFileSync } = await import("node:child_process");
  const dir = repo();
  writeFileSync(path.join(dir, "src/ui.ts"), 'export const label = "Write a message";\nexport const denied = "Access denied page";\n');
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["add", "."], { cwd: dir });
  let calls = 0;
  const run = (content: string, evidence: EvidenceItem[] = []) => {
    calls = 0;
    return runBranch({ branch: sourceBranch({ repoPath: async () => dir, locate: async () => [], search: async () => (calls++, "Vùng code: src/mask.ts:1") }), incident, messages: [msg(content)], project: "p1", evidence, now: NOW });
  };
  const fromImage = await run("nút cuộn không ẩn", [ev("image", 'ô nhập "Write a message"')]);
  assert.equal(calls, 1);
  assert.deepEqual(fromImage.map((e) => e.status), ["success", "success"], "giữ cả kết quả grep lẫn kết quả đọc code");
  await run('hiện "Access denied page"');
  assert.equal(calls, 0);
  const code = Buffer.from(`01a25b71-0000-76b4-956e-bcb2b933d9f4|${"c".repeat(64)}`).toString("base64");
  await run('hiện "Access denied page" ở https://app.example.com/inbox?id=5');
  assert.equal(calls, 0, "link thường không buộc đọc code");
  await run(`hiện "Access denied page" https://widget.example.com/${code} user_id= ' '`);
  assert.equal(calls, 1);

  writeFileSync(path.join(dir, "notes.md"), "Nút “Scroll to latest message” nằm ở đáy khung chat\n");
  execFileSync("git", ["add", "."], { cwd: dir });
  await run('nút "Scroll to latest message" không ẩn');
  assert.equal(calls, 1, "chữ chỉ có trong tài liệu thì vẫn đọc code");

  // Đọc code quá giờ hoặc lỗi thì vẫn giữ kết quả grep, và nói phần nào chưa đọc.
  // Hạn phải dư cho git grep khi cả bộ test chạy song song: còn dưới nửa hạn thì branch báo "không đủ thời gian", không phải "hết giờ".
  const slow = await runBranch({ branch: sourceBranch({ repoPath: async () => dir, locate: async () => [], searchDeadlineMs: 3_000, search: () => new Promise(() => undefined) }), incident, messages: [msg("nút cuộn không ẩn")], project: "p1", evidence: [ev("image", 'ô nhập "Write a message"')], now: NOW });
  assert.deepEqual(slow.map((e) => e.status), ["success"]);
  assert.match(slow[0]!.excerpt, /src\/ui\.ts:1/);
  assert.match(slow[0]!.provenance, /phần chưa đọc được: p1: hết giờ đọc code/);
});

test("source branch: a ticket in the thread leads to its commit, and code the model cites gets its git history", async () => {
  const { execFileSync } = await import("node:child_process");
  const dir = repo();
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" });
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "fix: mask digits\n\nMeegle 16810262");
  let brief = "";
  const items = await runBranch({
    branch: sourceBranch({ repoPath: async () => dir, locate: async () => [], search: async (_r, b) => ((brief = b), "Ticket 99999999 — do model viết\n\nVùng code: src/mask.ts:999 — sai dòng; src/mask.ts:1 — che số") }),
    incident, messages: [msg("số bị che, xem https://project.larksuite.com/onjs37/issue/detail/16810262")], project: "p1", now: NOW,
  });
  assert.equal(items.length, 2);
  assert.match(items[0]!.excerpt, /^Ticket 16810262 — [0-9a-f]{7} .* fix: mask digits[\s\S]*File đổi: src\/mask\.ts/);
  assert.match(brief, /<<<COMMIT\nTicket 16810262/);
  assert.match(items[1]!.excerpt, /Lịch sử src\/mask\.ts:1\n[\s\S]*Sửa gần nhất: [0-9a-f]{7}/);
  assert.ok(items[1]!.excerpt.startsWith("· Ticket 99999999"), "chữ của model không giả được khối do host dựng");
  assert.ok(!items[1]!.excerpt.includes("Lịch sử src/mask.ts:999"));
  assert.deepEqual(ticketIds(["cid=16810262", "https://other.example.com/x/y/detail/16810262"]), []);
  assert.deepEqual(citedRegions("src/mask.ts:1, src/mask.ts:9, src/no.ts:1, ../x/a.ts:1", dir), [{ file: "src/mask.ts", line: 1 }]);
});
