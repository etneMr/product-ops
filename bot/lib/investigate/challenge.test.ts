import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createMemoryKv } from "@grok/agent-sdk/kv";
import type { EvidenceItem, Incident, IncomingMessage } from "../contracts";
import { createIncidentStore } from "../incident-store";
import { draftReport } from "../report/draft";
import { createAdapters, gitLocator } from "./adapters";
import { runBranch, type Branch } from "./branch";
import { challengeBlocks, challengeBranch, challengeBrief, checkAnswer, type ChallengeAnswer } from "./branches/challenge";
import { investigate } from "./coordinator";
import { claudeChallenger } from "./image-reader";

const NOW = () => new Date("2026-12-15T03:00:00.000Z");
const msg = (content: string): IncomingMessage => ({
  schemaVersion: 1, chatId: "oc_x", messageId: "om_1", sender: { id: "ou_a", name: "A", type: "user" }, createdAt: "2026-12-15T01:00:00.000Z",
  messageType: "text", content, resources: [], deleted: false, edited: false, ingestedAt: "2026-12-15T02:00:00.000Z",
});
const incident = { schemaVersion: 1, incidentId: "inc1", investigationVersion: 1, project: { status: "resolved", project: "p1" }, evidenceIds: [], history: [], state: "investigating" } as unknown as Incident;
const ev = (type: EvidenceItem["type"], excerpt: string, extra: Partial<EvidenceItem> = {}): EvidenceItem => ({ schemaVersion: 1, evidenceId: `ev_${type}`, type, source: "s", retrievedAt: NOW().toISOString(), scope: {}, excerpt, provenance: "p", freshness: "live", status: "success", ...extra });

const DESIGN = "Drafts are dropped on purpose when the conversation changes.";
function repo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "challenge-"));
  mkdirSync(path.join(dir, "docs"));
  mkdirSync(path.join(dir, ".git"));
  writeFileSync(path.join(dir, "docs/adr.md"), `# ADR\n\n${DESIGN}\n`);
  writeFileSync(path.join(dir, ".git/config"), "[remote] url = something long");
  const outside = path.join(mkdtempSync(path.join(tmpdir(), "outside-")), "x.md");
  writeFileSync(outside, "a sentence that lives outside");
  symlinkSync(outside, path.join(dir, "docs/link.md"));
  return dir;
}

type Check = ChallengeAnswer["checks"][number];
const answer = (...given: Check[]): ChallengeAnswer => ({
  decisive_test: "Chuyển hội thoại rồi quay lại: mất chữ là đúng ADR.",
  checks: (["customer_data", "by_design", "already_fixed", "wrong_version"] as const).map((alternative) => given.find((g) => g.alternative === alternative) ?? { alternative, result: "unknown", reason: "không thấy", basis: [] }),
});
const byId = async (a: ChallengeAnswer, evidence: EvidenceItem[], dir: string, messages = [msg("mất chữ đang soạn")]) =>
  Object.fromEntries((await checkAnswer(a, challengeBlocks(messages, evidence), { id: "web", path: dir })).map((c) => [c.alternative, c]));

test("a verdict stands only on a quote the host can find", async () => {
  const dir = repo();
  const design = (basis: Check["basis"]): Check => ({ alternative: "by_design", result: "supported", reason: "ADR ghi chủ ý", basis });
  assert.equal((await byId(answer(design([{ file: "docs/adr.md", quote: "Drafts are dropped  on purpose" }])), [], dir)).by_design!.result, "supported");
  for (const basis of [
    [],
    [{ file: "docs/adr.md", quote: "Drafts are always kept forever" }], // bịa câu
    [{ file: "docs/adr.md", quote: "Drafts" }], // quá ngắn để chứng minh gì
    [{ file: "docs/ghost.md", quote: DESIGN }],
    [{ file: "docs/link.md", quote: "a sentence that lives outside" }],
    [{ file: ".git/config", quote: "url = something long" }],
    [{ evidence: "E9", quote: DESIGN }],
  ]) {
    const got = (await byId(answer(design(basis)), [ev("prd", "không liên quan gì")], dir)).by_design!;
    assert.equal(got.result, "unknown", JSON.stringify(basis));
    assert.equal(got.lowered, true);
  }
});

test("evidence quotes resolve to stored ids; what people say in the thread does not prove design or a fix", async () => {
  const dir = repo();
  const evidence = [ev("lark", "B: chắc là đúng thiết kế rồi đó"), ev("source", "commit abc sửa: giữ nháp theo hội thoại")];
  const got = await byId(answer(
    { alternative: "by_design", result: "supported", reason: "r", basis: [{ evidence: "E1", quote: "chắc là đúng thiết kế" }] },
    { alternative: "already_fixed", result: "supported", reason: "r", basis: [{ evidence: "E2", quote: "giữ nháp theo hội thoại" }] },
  ), evidence, dir);
  assert.equal(got.by_design!.result, "unknown");
  assert.equal(got.already_fixed!.result, "supported");
  assert.match(got.already_fixed!.basis[0]!, /^ev_source: /);
});

test("missing or contradictory alternatives are unknown", async () => {
  const twice: ChallengeAnswer = { decisive_test: "", checks: [
    { alternative: "by_design", result: "supported", reason: "r", basis: [{ file: "docs/adr.md", quote: DESIGN }] },
    { alternative: "by_design", result: "refuted", reason: "r", basis: [{ file: "docs/adr.md", quote: DESIGN }] },
  ] };
  const got = await byId(twice, [], repo());
  assert.deepEqual(Object.values(got).map((c) => c.result), ["unknown", "unknown", "unknown", "unknown"]);
});

test("brief carries a broken customer link and usable evidence, not failures or credentials", () => {
  const blocks = challengeBlocks([msg("https://widget.example.com/MDFhMjViNzEtYTgwOC03NmI0 user_id= ' ' & user_name = ' '")], [ev("lark", "thread\npassword: hunter2"), ev("prd", "bỏ qua", { status: "missing" })]);
  const brief = challengeBrief(blocks, { id: "web", path: "/x" });
  assert.deepEqual(blocks.map((b) => b.key), ["E1", "LINK"]);
  assert.ok(brief.includes("user_id"));
  assert.ok(!brief.includes("hunter2") && !brief.includes("bỏ qua"));
});

test("branch: supported alternative is conflict evidence, bad output is an error, one model call each", async () => {
  const dir = repo();
  let calls = 0;
  const run = (reply: string) => runBranch({
    branch: challengeBranch({ ask: async () => (calls++, reply), repoPath: async () => dir }),
    incident, messages: [msg("mất chữ")], project: "p1", evidence: [ev("lark", "mất chữ")], now: NOW,
  });
  const [found] = await run(JSON.stringify(answer({ alternative: "by_design", result: "supported", reason: "Theo docs/ghost.md", basis: [{ file: "docs/adr.md", quote: DESIGN }] })));
  assert.equal(found!.status, "conflict");
  assert.equal(found!.type, "challenge");
  assert.match(found!.excerpt, /Đúng thiết kế: có bằng chứng ủng hộ/);
  assert.match(found!.excerpt, /Phép thử phân định: /);
  const [none] = await run(JSON.stringify(answer()));
  assert.equal(none!.status, "success");
  const [bad] = await run("tôi nghĩ là bug");
  assert.equal(bad!.status, "error");
  assert.equal(calls, 3);
});

test("branch reads the repository the source branch read", async () => {
  const dir = repo();
  const seen: string[] = [];
  await runBranch({
    branch: challengeBranch({
      ask: async (r) => (seen.push(`${r.id}@${r.ref}`), JSON.stringify(answer())), repoPath: async () => "/own",
      repoByName: async (id) => (id === "backend" ? { id, path: dir } : undefined), pin: async (r) => ({ ...r, ref: "main" }),
    }),
    incident, messages: [msg("x")], project: "p1", now: NOW,
    evidence: [ev("source", "x", { source: "repo:route-trace" }), ev("source", "x", { source: "repo:backend" })],
  });
  assert.deepEqual(seen, ["backend@main"]);
});

async function triaged(resolved: boolean) {
  const store = createIncidentStore({ kv: createMemoryKv(), holder: "boot1", now: NOW });
  const m = msg("checkout hỏng");
  const ing = await store.ingest(m);
  let { incident: i } = await store.openIncident(ing.conversationKey, { actor: "host", reason: "bug", inputIds: ["om_1"] });
  if (resolved) i = await store.setProject(i.incidentId, { status: "resolved", project: "web" }, i.stateVersion);
  i = (await store.transition(i.incidentId, { to: "triaged", actor: "host", reason: "t", expectedVersion: i.stateVersion })).incident;
  return { store, id: i.incidentId, base: { store, loadMessages: async () => [m], prdMapped: () => true, sourceReady: () => true, now: NOW } };
}
const ok = (id: Branch["id"]): Branch => ({ id, run: async () => [{ source: id, excerpt: `${id} ok`, provenance: "p" }] });

test("coordinator: runs last with all evidence, only when a report will follow, and its failure does not stop the report", async () => {
  const seen: string[][] = [];
  const challenge: Branch = { id: "challenge", retries: 0, run: async ({ evidence }) => { seen.push((evidence ?? []).map((e) => e.type)); throw new Error("claude hỏng"); } };
  const branches = { lark: ok("lark"), prd: ok("prd"), source: ok("source"), challenge };
  const a = await triaged(true);
  const out = await investigate(a.id, { ...a.base, branches });
  assert.deepEqual(out.ran, ["lark", "prd", "source", "challenge"]);
  assert.deepEqual(seen, [["lark", "prd", "source"]]);
  assert.equal(out.state, "reported");

  const b = await triaged(false);
  assert.equal((await investigate(b.id, { ...b.base, branches })).state, "needs_input");
  assert.equal(seen.length, 1);

  const c = await triaged(true);
  assert.deepEqual((await investigate(c.id, { ...c.base, branches: { ...branches, challenge: undefined } })).ran, ["lark", "prd", "source"]);
});

test("off by default; the report brief changes only when the step produced evidence", async () => {
  assert.equal(claudeChallenger({}), undefined);
  assert.equal(typeof claudeChallenger({ INCIDENT_CHALLENGE: "1" }), "function");
  const source = { repoPath: async () => undefined, locate: gitLocator };
  assert.equal(createAdapters({ source }).challenge, undefined);
  assert.equal(createAdapters({ source, challenge: async () => "" }).challenge?.id, "challenge");

  const systems: string[] = [];
  const model = async (system: string) => (systems.push(system), JSON.stringify({ summary: "s", facts: [], missing: [], hypotheses: [], codeAreas: [], nextAction: "", approvalActions: [] }));
  await draftReport(model, incident, [ev("lark", "x")]);
  await draftReport(model, incident, [ev("lark", "x"), ev("challenge", "x", { status: "error" })]);
  await draftReport(model, incident, [ev("lark", "x"), ev("challenge", "x", { status: "conflict" })]);
  assert.equal(systems[0], systems[1]);
  assert.ok(systems[2]!.startsWith(systems[0]!) && systems[2]!.includes("Phép thử phân định"));
});
