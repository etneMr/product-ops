import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { EvidenceItem, Incident, IncomingMessage } from "../contracts";
import { runBranch } from "./branch";
import { sourceBranch } from "./branches/source";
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
  const r = verifyPaths("Vùng code: src/mask.ts:1 — che số; src/ghost/phone.ts:9 — bịa; index.ts", dir);
  assert.ok(r.text.includes("src/mask.ts:1"));
  assert.ok(r.text.includes("[không thấy file: src/ghost/phone.ts]"));
  assert.deepEqual(r.missing, ["src/ghost/phone.ts"]);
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
