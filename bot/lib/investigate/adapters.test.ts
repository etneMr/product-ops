import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createMemoryKv } from "@grok/agent-sdk/kv";
import { dispatchOpenBatches } from "../batch-dispatch";
import type { IncomingMessage } from "../contracts";
import { createIncidentStore } from "../incident-store";
import { processChatPoll } from "../ingest-pipeline";
import type { LarkRawMessage } from "../lark-normalize";
import { createAdapters, gitLocator } from "./adapters";
import { runBranch } from "./branch";
import { larkBranch } from "./branches/lark";
import { logBranch } from "./branches/log";
import { extractAnchors } from "./branches/source";
import { investigate } from "./coordinator";

const NOW = () => new Date("2026-12-15T03:00:00.000Z");
const CHAT = "oc_real";

function msg(id: string, content: string, extra: Partial<IncomingMessage> = {}): IncomingMessage {
  return {
    schemaVersion: 1, chatId: CHAT, messageId: id, sender: { id: "ou_a", name: "An", type: "user" },
    createdAt: "2026-12-15T01:00:00.000Z", messageType: "text", content, resources: [], deleted: false, edited: false,
    ingestedAt: "2026-12-15T02:00:00.000Z", ...extra,
  };
}

async function incidentFor(store: ReturnType<typeof createIncidentStore>, m: IncomingMessage) {
  const ing = await store.ingest(m);
  const { incident } = await store.openIncident(ing.conversationKey, { actor: "h", reason: "r" });
  return incident;
}

test("lark branch quotes live messages, flags edits and skips deleted ones", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const incident = await incidentFor(store, msg("om_1", "x"));
  const messages = [msg("om_1", "login lỗi", { edited: true }), msg("om_2", "secret", { deleted: true })];
  const [item] = await runBranch({ branch: larkBranch, incident, messages, now: NOW });
  assert.equal(item.status, "success");
  assert.match(item.excerpt, /login lỗi/);
  assert.match(item.excerpt, /\(edited\)/);
  assert.doesNotMatch(item.excerpt, /secret/);
  assert.equal(item.reference, "om_1");
  assert.match(item.provenance, /1 deleted/);
});

test("log branch keeps pasted traces and quotes log links without opening them", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const incident = await incidentFor(store, msg("om_1", "x"));
  const trace = "TypeError: x is undefined\n    at Foo.bar (/app/src/a.js:10:5)\n    at run (/app/src/b.js:2:1)";
  const items = await runBranch({
    branch: logBranch, incident, now: NOW,
    messages: [msg("om_1", trace), msg("om_2", "xem https://grafana.example.com/explore?x=1 nhé")],
  });
  assert.equal(items.length, 2);
  assert.match(items[0].excerpt, /TypeError: x is undefined/);
  assert.match(items[1].excerpt, /not opened/);
  assert.equal(items[1].freshness, "unknown");
});

test("log branch with nothing log-like is missing evidence, not success", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const incident = await incidentFor(store, msg("om_1", "x"));
  const [item] = await runBranch({ branch: logBranch, incident, messages: [msg("om_1", "login lỗi")], now: NOW });
  assert.equal(item.status, "missing");
});

test("extractAnchors reads stack frames, python frames and plain paths; refuses traversal", () => {
  const anchors = extractAnchors([
    "at Foo.bar (/app/src/pay/charge.ts:42:7)",
    'File "svc/orders.py", line 9, in run',
    "xem file src/ui/Button.tsx nhé",
    "at x (../../etc/passwd.js:1:1)",
  ]);
  assert.deepEqual(anchors, [
    { file: "/app/src/pay/charge.ts", line: 42 },
    { file: "svc/orders.py", line: 9 },
    { file: "src/ui/Button.tsx" },
  ]);
});

test("source branch finds the file named in a stack frame inside a real git repo", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "p3-repo-"));
  mkdirSync(path.join(dir, "src/pay"), { recursive: true });
  writeFileSync(path.join(dir, "src/pay/charge.ts"), Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join("\n"));
  execFileSync("git", ["-C", dir, "init", "-q"]);
  execFileSync("git", ["-C", dir, "add", "."]);
  const hits = await gitLocator(dir, { file: "/app/src/pay/charge.ts", line: 42 });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].file, "src/pay/charge.ts");
  assert.match(hits[0].text, /line 42/);
  assert.equal(await gitLocator(dir, { file: "/app/src/pay/charge.ts", line: 999 }).then((h) => h.length), 0, "dòng ngoài file không thành evidence");
  assert.equal(await gitLocator(dir, { file: "nope/missing.ts", line: 1 }).then((h) => h.length), 0);
  // A repo path that is not a repository fails; the coordinator turns that into evidence.
  await assert.rejects(() => gitLocator(mkdtempSync(path.join(tmpdir(), "p3-empty-")), { file: "a/b.ts" }));
});

test("coordinator with real adapters: PRD and Meegle are recorded as unavailable, the rest is kept", async () => {
  const kv = createMemoryKv();
  const store = createIncidentStore({ kv, holder: "b1", now: NOW });
  const m = msg("om_1", "lỗi\nhttps://project.larksuite.com/onjs37/story/detail/5\nat Foo.bar (/app/src/a.js:1:1)");
  let incident = await incidentFor(store, m);
  incident = await store.setProject(incident.incidentId, { status: "resolved", project: "web" }, incident.stateVersion);
  await store.transition(incident.incidentId, { to: "triaged", actor: "h", reason: "t", expectedVersion: incident.stateVersion });
  const out = await investigate(incident.incidentId, {
    store, now: NOW,
    branches: createAdapters({ source: { repoPath: async () => undefined, locate: gitLocator } }),
    loadMessages: async () => [m], prdMapped: () => true, sourceReady: () => true,
  });
  const byType: Record<string, string> = {};
  for (const id of out.evidenceIds) { const e = (await store.getEvidence(id))!; byType[e.type] ??= `${e.status}:${e.excerpt}`; }
  assert.equal(out.state, "reported");
  assert.match(byType.lark, /^success/);
  assert.match(byType.log, /^success/);
  assert.match(byType.meegle, /^missing:unavailable/);
  assert.match(byType.prd, /^missing:unavailable/);
  assert.match(byType.source, /^error:no repository path/);
});

function raw(id: string, content: string): LarkRawMessage {
  return { message_id: id, msg_type: "text", content, create_time: "2026-12-15 09:00", sender: { id: "ou_a", name: "An", sender_type: "user" } };
}

test("dispatch with investigate: no session is sent, batch done, incident investigated", async () => {
  const kv = createMemoryKv();
  const store = createIncidentStore({ kv, holder: "b1", now: NOW });
  const projects = [{ id: "web", keywords: ["checkout"] }];
  await processChatPoll({
    store, chatId: CHAT, projects, now: NOW(), fetchThreadPage: async () => ({ messages: [], hasMore: false }),
    chatMessages: [raw("om_1", "checkout lỗi 500 TypeError: x\n  at Foo.bar (/app/a.js:1:1)")],
  });
  const sent: string[] = [];
  const ran: string[] = [];
  const sum = await dispatchOpenBatches({
    store, chatId: CHAT, projects, send: async (p) => { sent.push(p); return { id: "ses" }; },
    buildPrompt: () => "p",
    investigate: async (id) => { ran.push(id); return investigate(id, {
      store, now: NOW, branches: createAdapters({}), loadMessages: (i) => store.incidentMessages(i), prdMapped: () => false, sourceReady: () => false,
    }); },
  });
  assert.equal(sent.length, 0, "investigation sends nothing");
  assert.equal(sum.investigated, 1);
  assert.equal(ran.length, 1);
  const inc = (await store.getIncident(ran[0]))!;
  assert.equal(inc.state, "reported");
  assert.ok(inc.evidenceIds.some((e) => e.includes(":lark:")));
  assert.equal((await store.listOpenBatches()).length, 0);
});

import { MEEGLE_READ_TOOL, meegleBranch, type McpReader } from "./branches/meegle";
import { prdBranch } from "./branches/prd";

function fakeMcp(reply: (tool: string, args?: Record<string, unknown>) => { isError?: boolean; text: string }, names = ["meegle"]) {
  const calls: { connection: string; tool: string; args?: Record<string, unknown> }[] = [];
  const mcp: McpReader = {
    names: () => names,
    callTool: async (connection, tool, args) => {
      calls.push({ connection, tool, args });
      const r = reply(tool, args);
      return { isError: r.isError, content: [{ type: "text", text: r.text }] };
    },
  };
  return { mcp, calls };
}

const LINK = "https://project.larksuite.com/onjs37/story/detail/4242";

test("meegle branch reads linked work items with the read tool only", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const incident = await incidentFor(store, msg("om_1", "x"));
  const { mcp, calls } = fakeMcp(() => ({ text: "Bug 4242: checkout hangs. Status: open" }));
  const messages = [msg("om_1", `xem ${LINK} và ${LINK}`), msg("om_2", `đã xóa ${LINK.replace("4242", "9")}`, { deleted: true })];
  const [item] = await runBranch({ branch: meegleBranch(mcp), incident, messages, now: NOW });
  assert.equal(item.status, "success");
  assert.match(item.excerpt, /checkout hangs/);
  assert.equal(item.reference, LINK);
  assert.deepEqual(calls.map((c) => [c.connection, c.tool, c.args]), [["meegle", MEEGLE_READ_TOOL, { url: LINK }]]);
});

test("meegle branch: no connection is unavailable, unauthorized is missing and not retried, empty is missing", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const incident = await incidentFor(store, msg("om_1", "x"));
  const messages = [msg("om_1", LINK)];
  const none = fakeMcp(() => ({ text: "" }), []);
  const [a] = await runBranch({ branch: meegleBranch(none.mcp), incident, messages, now: NOW });
  assert.match(a.excerpt, /^unavailable/);
  assert.equal(none.calls.length, 0);
  const denied = fakeMcp(() => ({ isError: true, text: "401 Unauthorized: invalid token" }));
  const [b] = await runBranch({ branch: meegleBranch(denied.mcp), incident, messages, now: NOW });
  assert.equal(b.status, "missing");
  assert.match(b.excerpt, /^unauthorized/);
  assert.equal(denied.calls.length, 1);
  const empty = fakeMcp(() => ({ text: "  " }));
  const [c] = await runBranch({ branch: meegleBranch(empty.mcp), incident, messages, now: NOW });
  assert.equal(c.status, "missing");
});

test("prd branch returns saved rows whose keywords appear in the thread, best match first", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const incident = await incidentFor(store, msg("om_1", "x"));
  const row = (id: string, keywords: string) => ({ id, requirement: `req ${id}`, keywords, source: "doc", status: "saved", link: `https://x/${id}`, excerpt: "" });
  const branch = prdBranch({ loadRows: async () => [row("R1", "thanh toán, checkout"), row("R2", "nhãn"), row("R3", "checkout")] });
  const items = await runBranch({ branch, incident, messages: [msg("om_1", "Checkout thanh toan bị treo")], now: NOW });
  assert.deepEqual(items.map((i) => i.reference), ["https://x/R1", "https://x/R3"]);
  assert.match(items[0].provenance, /saved text, not re-read/);
  const none = await runBranch({ branch, incident, messages: [msg("om_1", "không liên quan")], now: NOW });
  assert.equal(none[0].status, "missing");
});

test("prd branch with a project map keeps only rows naming that project; no project means no PRD evidence", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const incident = await incidentFor(store, msg("om_1", "x"));
  const row = (id: string, requirement: string) => ({ id, requirement, keywords: "checkout", source: "doc", status: "saved", link: `https://x/${id}`, excerpt: "", note: "" });
  const branch = prdBranch({
    loadRows: async () => [row("R1", "wellytalk-monorepo checkout flow"), row("R2", "billing-service checkout flow")],
    projectName: async (p) => (p === "wellytalk" ? "wellytalk-monorepo" : undefined),
  });
  const thread = [msg("om_1", "checkout bị treo")];
  const hit = await runBranch({ branch, incident, messages: thread, project: "wellytalk", now: NOW });
  assert.deepEqual(hit.map((i) => i.reference), ["https://x/R1"]);
  assert.match(hit[0].provenance, /names project wellytalk/);
  const unknown = await runBranch({ branch, incident, messages: thread, project: "other", now: NOW });
  assert.equal(unknown[0].status, "missing");
  const none = await runBranch({ branch, incident, messages: thread, now: NOW });
  assert.equal(none[0].status, "missing");
});

test("meegle branch: a work item that does not exist is missing evidence and is not retried", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const incident = await incidentFor(store, msg("om_1", "x"));
  const gone = fakeMcp(() => ({ isError: true, text: "error=WorkItemNotFound,message=work item 1 was not found.,retriable=false" }));
  const [item] = await runBranch({ branch: meegleBranch(gone.mcp), incident, messages: [msg("om_1", LINK)], now: NOW });
  assert.equal(item.status, "missing");
  assert.match(item.excerpt, /^not found/);
  assert.equal(gone.calls.length, 1);
});

import { summarizeBrief } from "./branches/meegle";
import { redactSecrets, stripRich } from "./redact";

const BRIEF = JSON.stringify({
  work_item_attribute: {
    work_item_id: "42", work_item_name: "[STAGE] Auto-detect fails", work_item_type: { name: "Bugs" }, work_item_status: { name: "CLOSED" },
    owned_project: { name: "CS" }, create_time: "2026-10-16T11:03:38Z", update_time: "2026-12-14T18:48:58Z",
    role_members: [{ name: "Developer", members: [{ name: "Jenny He", email: "jenny@example.org" }] }],
  },
  work_item_fields: [
    { key: "priority", value: { label: "P0" } },
    { key: "description", value: "**Pre-condition:**\n<table><tr><td>acct1</td><td>Hunter2-secret</td></tr></table>\nPassword: Hunter3\n**Link**: [open](https://stage.example.com/a/VERYLONGACCESSTOKEN123)\n![](https://files.example.com/x?sig=abc)\n**Current Result:** uses General setting instead of detecting language" },
  ],
}) + "\nlog_id: 123";

test("meegle summary keeps the facts and drops credentials, tables, images and link paths", () => {
  const out = summarizeBrief(BRIEF);
  assert.match(out, /#42 \[STAGE\] Auto-detect fails/);
  assert.match(out, /status: CLOSED; priority: P0/);
  assert.match(out, /Developer: Jenny He/);
  assert.match(out, /uses General setting instead of detecting language/);
  for (const leak of ["Hunter2", "Hunter3", "VERYLONGACCESSTOKEN", "sig=abc", "jenny@example.org"]) assert.doesNotMatch(out, new RegExp(leak), leak);
  assert.match(out, /\[link: stage\.example\.com\]/);
});

test("redactSecrets and stripRich work on plain thread text too", () => {
  assert.equal(redactSecrets("ok\npassword: abc\nmật khẩu = x\nfine"), "ok\n[redacted: line looks like a credential]\n[redacted: line looks like a credential]\nfine");
  assert.equal(stripRich("see https://a.io/secret/path?x=1 now"), "see [link: a.io] now");
});

test("every branch's evidence is redacted before it is stored", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: NOW });
  const incident = await incidentFor(store, msg("om_1", "x"));
  const [item] = await runBranch({ branch: larkBranch, incident, messages: [msg("om_1", "login ok\nPassword: Hunter9\nthen crash")], now: NOW });
  assert.doesNotMatch(item.excerpt, /Hunter9/);
  assert.match(item.excerpt, /then crash|redacted/);
});
