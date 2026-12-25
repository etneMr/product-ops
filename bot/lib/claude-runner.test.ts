import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { claudeOnly, loadClaudeRuntime, roleModel } from "./claude-models";
import { ClaudeMcpHost, flatSchema, type HostTool } from "./claude-mcp-host";
import { childEnv, claudeArgs, ClaudeRunner, priorTalk } from "./claude-runner";
import type { RunnerUpdate } from "./claude-stream";
import { applyTurn, cursorCharge, emptyTotals } from "./usage-index";

const ROLES = ["check-bug", "clarify", "classify", "coding", "find-bug", "judge", "lark-relay", "output", "prd-digest", "summarize-report", "tuner"];

/** Claude CLI giả: ghi lại tham số và stdin, rồi phát các dòng stream-json cho sẵn. */
async function fakeClaude(t: TestContext, script: string) {
  const dir = await mkdtemp(path.join(tmpdir(), "claude-runner-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const command = path.join(dir, "claude");
  await writeFile(command, `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const after = (flag) => args[args.indexOf(flag) + 1];
const say = (event) => process.stdout.write(JSON.stringify(event) + "\\n");
const agents = JSON.parse(fs.readFileSync(after("--agents"), "utf8"));
const gateway = JSON.parse(fs.readFileSync(after("--mcp-config"), "utf8")).mcpServers["po-gateway"];
const input = fs.readFileSync(0, "utf8");
fs.appendFileSync(${JSON.stringify(path.join(dir, "log.ndjson"))}, JSON.stringify({ args, input: JSON.parse(input), agents }) + "\\n");
const call = (server, name, input, id) => fetch(server.url, { method: "POST", headers: { ...server.headers, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: input, _meta: { "claudecode/toolUseId": id } } }) }).then(async (r) => ({ status: r.status, body: await r.text() }));
const tool = (parent, id, name, input) => say({ type: "assistant", parent_tool_use_id: parent, message: { content: [{ type: "tool_use", id, name, input }] } });
const done = (parent, id, text, is_error) => say({ type: "user", parent_tool_use_id: parent, message: { content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }], is_error }] } });
const finish = (result, extra) => say({ type: "result", subtype: "success", is_error: false, result, modelUsage: { a: { inputTokens: 2, outputTokens: 5, cacheReadInputTokens: 10, cacheCreationInputTokens: 3 } }, ...extra });
(async () => { ${script} })();
`);
  await chmod(command, 0o755);
  const state = path.join(dir, "state");
  await mkdir(path.join(state, "sessions", "ses_1"), { recursive: true });
  const updates: RunnerUpdate[] = [];
  const runner = new ClaudeRunner({ command, cwd: dir });
  t.after(() => runner.dispose());
  const run = (over: Record<string, unknown> = {}) => runner.runTurn({
    sessionId: "ses_1",
    workspaceDir: path.join(state, "sessions", "ses_1", "workspace"),
    runnerStateDir: path.join(state, "runner"),
    prompt: "chào",
    isFirstTurn: true,
    instructions: "PROMPT CỬA NGÕ",
    customTools: {},
    subagents: ROLES.map((name) => ({ name, description: name, prompt: `PROMPT ${name}` })),
    onUpdate: (update: RunnerUpdate) => void updates.push(update),
    ...over,
  });
  const calls = async () => (await readFile(path.join(dir, "log.ndjson"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { args: string[]; input: { message: { content: { type: string; text?: string }[] } }; agents: Record<string, { model: string; tools: string[] }> });
  return { run, updates, calls, state };
}

const INIT = `say({ type: "system", subtype: "init" });`;

test("window: Claude only until the configured moment, and a broken date never falls back to Cursor", () => {
  const until = "2027-01-08T15:00:00+07:00";
  assert.equal(claudeOnly(Date.parse("2026-12-25T10:00:00+07:00"), until), true);
  assert.equal(claudeOnly(Date.parse("2027-01-07T23:59:59-08:00"), until), true);
  assert.equal(claudeOnly(Date.parse("2027-01-08T15:00:00+07:00"), until), false);
  assert.throws(() => claudeOnly(Date.now(), "7/1"), /until/);
});

test("every role has a Claude model, and no agent keeps the Cursor one", { skip: !claudeOnly() }, () => {
  const runtime = loadClaudeRuntime();
  assert.deepEqual(Object.keys(runtime.agents).sort(), ROLES);
  for (const spec of [runtime.gateway, ...Object.values(runtime.agents)]) assert.match(spec.model, /^(haiku|sonnet|opus)$/);
  for (const role of ["gateway", ...ROLES]) assert.match(roleModel(role, { id: "grok-4.7" }).model!.id, /^claude-/);
});

test("a subagent tool runs only after its events are out, with the caller's own tools", async (t) => {
  const seen: string[] = [];
  const tools: Record<string, HostTool> = {
    room: { inputSchema: { type: "object" }, execute: (args, ctx) => { seen.push(`${updates.length}:${ctx.toolCallId}:${JSON.stringify(args)}`); return { content: [{ type: "text", text: "đã ghi" }] }; } },
    "save-plan": { execute: () => assert.fail("cửa ngõ không được gọi save-plan") },
  };
  const { run, updates } = await fakeClaude(t, `
    ${INIT}
    tool(null, "a1", "Agent", { subagent_type: "classify", description: "Phân loại", prompt: "x" });
    const early = call(agents.classify.mcpServers[0]["po-classify"], "room", { action: "mark" }, "r1");
    await new Promise((r) => setTimeout(r, 150));
    tool("a1", "r1", "mcp__po-classify__room", { action: "mark" });
    const mark = await early;
    done("a1", "r1", JSON.parse(mark.body.split("data: ")[1]).result.content[0].text);
    say({ type: "assistant", parent_tool_use_id: "a1", message: { content: [{ type: "text", text: "route: fyi" }] } });
    done(null, "a1", "[Subagent hand-back] The report follows:\\n  route: fyi\\nagentId: z\\n<usage>u</usage>");
    const denied = await call(gateway, "save-plan", {}, undefined);
    finish(denied.body.includes("không có tool save-plan") ? "xong" : denied.body);
  `);
  const outcome = await run({ customTools: tools });
  assert.equal(outcome.status, "finished", outcome.errorMessage);
  assert.equal(outcome.result, "xong");
  assert.deepEqual(outcome.usage, { inputTokens: 15, outputTokens: 5, cacheReadTokens: 10, cacheWriteTokens: 3, provider: "claude" });
  assert.deepEqual(seen, ['2:r1:{"action":"mark"}']);
  assert.deepEqual(updates[0], { type: "tool-call-started", callId: "a1", toolCall: { type: "task", args: { description: "Phân loại", prompt: "x", subagentType: { name: "classify" } } } });
  const last = updates.at(-1) as unknown as { callId: string; toolCall: { result: { value: { conversationSteps: { assistantMessage?: { text: string } }[] } } } };
  assert.equal(last.callId, "a1");
  assert.deepEqual(last.toolCall.result.value.conversationSteps.filter((step) => step.assistantMessage), [{ assistantMessage: { text: "route: fyi" } }]);
});

test("follow-up turns resume the same Claude session; a lost session starts over with the earlier talk", async (t) => {
  const { run, calls, state } = await fakeClaude(t, `
    if (args.includes("--resume") && input.includes("mất phiên")) { say({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["No conversation found with session ID: x"] }); return; }
    ${INIT} finish("ok");
  `);
  await writeFile(path.join(state, "sessions", "ses_1", "events.ndjson"), [
    { type: "message.received", data: { text: "mã là 42" } }, { type: "turn.completed", data: { result: "đã nhớ" } }, { type: "message.received", data: { text: "tin đang chạy" } },
  ].map((event) => JSON.stringify(event)).join("\n"));
  await run();
  await run({ isFirstTurn: false, prompt: "tiếp" });
  assert.equal((await run({ isFirstTurn: false, prompt: "mất phiên" })).status, "finished");
  const [first, second, lost, fresh] = await calls();
  const after = (call: { args: string[] }, flag: string) => call.args[call.args.indexOf(flag) + 1];
  assert.equal(after(second!, "--resume"), after(first!, "--session-id"));
  assert.ok(lost!.args.includes("--resume"));
  assert.notEqual(after(fresh!, "--session-id"), after(first!, "--session-id"));
  const text = fresh!.input.message.content.at(-1)!.text!;
  assert.match(text, /Người dùng: mã là 42\n\nBạn: đã nhớ/);
  assert.doesNotMatch(text, /tin đang chạy/);
});

test("a Claude limit is reported as Claude's, and an aborted turn stops the process", async (t) => {
  const limited = await fakeClaude(t, `${INIT} say({ type: "result", subtype: "success", is_error: true, result: "You've hit your session limit · resets 5pm" });`);
  const outcome = await limited.run();
  assert.equal(outcome.errorCode, "claude_limit");
  assert.match(outcome.errorMessage!, /^Gói Claude hết hạn mức: .*resets 5pm/);

  const hung = await fakeClaude(t, `${INIT} setInterval(() => {}, 1000);`);
  const abort = new AbortController();
  const started = Date.now();
  const pending = hung.run({ signal: abort.signal, onRequestId: () => abort.abort() });
  assert.equal((await pending).status, "cancelled");
  assert.ok(Date.now() - started < 4_000);

  const missing = new ClaudeRunner({ command: "/khong/co/claude", cwd: tmpdir() });
  t.after(() => missing.dispose());
  const gone = await missing.runTurn({ sessionId: "s", workspaceDir: "/w", runnerStateDir: path.join(tmpdir(), "khong-dung"), prompt: "x", isFirstTurn: true, customTools: {}, subagents: [], onUpdate: () => undefined });
  assert.match(gone.errorMessage!, /không thấy lệnh claude/);
});

test("arguments never open an unrestricted shell, and the child gets no product tokens", () => {
  const args = claudeArgs(loadClaudeRuntime(), { subagents: ROLES.map((name) => ({ name, description: "", prompt: "" })) }, "S");
  const after = (flag: string) => args[args.indexOf(flag) + 1]!;
  assert.equal(after("--permission-mode"), "dontAsk");
  const allowed = after("--allowedTools").split(",");
  assert.ok(!allowed.includes("Bash"));
  assert.ok(!allowed.some((rule) => /^Bash\((git push|git commit|git checkout|rm|node|curl)/.test(rule)));
  assert.equal(after("--setting-sources"), "");
  const env = childEnv({ PATH: "/bin", ANTHROPIC_API_KEY: "a", MEEGLE_MCP_TOKEN: "b", PRD_TOKEN: "c", BIFROST_API_KEY: "d", CLAUDE_CODE_OAUTH_TOKEN: "giữ", CLAUDECODE: "1" });
  assert.deepEqual(["ANTHROPIC_API_KEY", "MEEGLE_MCP_TOKEN", "PRD_TOKEN", "BIFROST_API_KEY", "CLAUDECODE"].filter((key) => key in env), []);
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, "giữ");
});

test("tool host: a closed turn or an unknown role is refused; union schemas become one object", async (t) => {
  const host = new ClaudeMcpHost();
  t.after(() => host.dispose());
  const turn = await host.open({ sessionId: "s", roles: new Map([["judge", {}]]), announced: async () => undefined });
  const ask = async (server: Record<string, unknown>) => {
    const { url, headers } = Object.values(server)[0] as { url: string; headers: Record<string, string> };
    return (await fetch(url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) })).status;
  };
  assert.equal(await ask(turn.servers("judge")), 200);
  assert.equal(await ask(turn.servers("tuner")), 401);
  turn.close();
  assert.equal(await ask(turn.servers("judge")), 401);

  assert.deepEqual(flatSchema({ oneOf: [
    { type: "object", properties: { action: { type: "string", const: "map" } }, required: ["action"] },
    { type: "object", properties: { action: { type: "string", const: "mark" }, stage: { type: "string" } }, required: ["action", "stage"] },
  ] } as never), { type: "object", properties: { action: { type: "string", enum: ["map", "mark"] }, stage: { type: "string" } }, required: ["action"] });
});

test("earlier talk keeps the newest part and drops the running message", () => {
  const raw = [{ type: "message.received", data: { text: "a".repeat(50) } }, { type: "turn.completed", data: { result: "cuối" } }, { type: "message.received", data: { text: "đang chạy" } }].map((e) => JSON.stringify(e)).join("\n");
  assert.equal(priorTalk(raw, 9), "Bạn: cuối");
});

test("Token page counts Claude tokens but charges only the Cursor turns", () => {
  const turn = { sessionId: "s", at: "2026-12-25T00:00:00Z", channelId: "web", title: "" };
  const cursor = applyTurn(undefined, { ...turn, turnId: "1", usage: { ...emptyTotals(), inputTokens: 1_000, outputTokens: 100, cacheReadTokens: 400 } });
  const both = applyTurn(cursor, { ...turn, turnId: "2", usage: { ...emptyTotals(), inputTokens: 9_000, outputTokens: 900, cacheReadTokens: 8_000, provider: "claude" } });
  assert.equal(both.inputTokens, 10_000);
  assert.deepEqual(cursorCharge(both), cursorCharge(cursor));
});
