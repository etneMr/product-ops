import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { loadPlanModel, planModelFile, requestPlanModel, runCli } from "./plan-model";

const CLASSIFIED = "route: need-input\ntitle: Lỗi đăng nhập\nask: Tìm lỗi\nknown: không\nmissing: Log";

const openai = {
  provider: "openai-api",
  endpoint: "https://provider.example/v1/chat/completions",
  model: "test-model",
  apiKey: "mock-classify-key",
} as const;

function tempDir(t: { after(fn: () => unknown): void }): string {
  const folder = mkdtempSync(join(tmpdir(), "product-ops-plan-"));
  t.after(() => rm(folder, { recursive: true }));
  return folder;
}

test("plan model config: absent or disabled falls back to Cursor, providers parse", (t) => {
  const file = pathToFileURL(join(tempDir(t), "model.dev.local.json"));
  const write = (value: unknown) => writeFileSync(file, JSON.stringify(value));

  assert.equal(loadPlanModel("classify", file), undefined);
  write({ enabled: false, provider: "claude-plan", model: "haiku" });
  assert.equal(loadPlanModel("classify", file), undefined);
  write({ provider: "claude-plan", model: "haiku" });
  assert.deepEqual(loadPlanModel("classify", file), { provider: "claude-plan", model: "haiku" });
  write({ provider: "codex-plan" });
  assert.deepEqual(loadPlanModel("classify", file), { provider: "codex-plan" });
  write(openai);
  assert.deepEqual(loadPlanModel("classify", file), openai);

  const { provider: _provider, ...legacy } = openai;
  write({ enabled: true, ...legacy });
  assert.deepEqual(loadPlanModel("classify", file), { enabled: true, ...openai });

  write({ provider: "claude-plan" });
  assert.throws(() => loadPlanModel("classify", file), /provider là claude-plan/);
  write({ provider: "grok", model: "x" });
  assert.throws(() => loadPlanModel("classify", file), /provider là claude-plan/);
  write({ ...openai, endpoint: "http://provider.example" });
  assert.throws(() => loadPlanModel("classify", file), /provider là claude-plan/);
  assert.throws(() => planModelFile("../classify"), /không hợp lệ/);
});

test("openai-api sends model and bearer key and validates the classify reply", async (t) => {
  const replies = [
    Response.json({ choices: [{ message: { content: CLASSIFIED } }] }),
    Response.json({ choices: [{ message: { content: CLASSIFIED.replace("need-input", "unknown") } }] }),
    new Response(openai.apiKey, { status: 401 }),
  ];
  const fetch = t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(url, openai.endpoint);
    assert.ok(init);
    assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${openai.apiKey}`);
    assert.equal(init.redirect, "error");
    assert.ok(typeof init.body === "string");
    const body = JSON.parse(init.body);
    assert.equal(body.model, openai.model);
    assert.match(body.messages[0].content, /need-input/);
    assert.deepEqual(body.messages[1], { role: "user", content: "Tìm lỗi đăng nhập" });
    return replies.shift()!;
  });

  assert.equal(await requestPlanModel("classify", openai, "Tìm lỗi đăng nhập"), CLASSIFIED);
  await assert.rejects(requestPlanModel("classify", openai, "Tìm lỗi đăng nhập"), /sai định dạng/);
  await assert.rejects(requestPlanModel("classify", openai, "Tìm lỗi đăng nhập"), { message: "Endpoint trả HTTP 401." });
  assert.equal(fetch.mock.callCount(), 3);
});

test("claude-plan runs claude -p with no tools, an empty cwd and no Anthropic env", async (t) => {
  const bin = tempDir(t);
  const log = join(bin, "call.json");
  const reply = join(bin, "reply.json");
  writeFileSync(join(bin, "claude"), `#!/usr/bin/env node
const fs = require("node:fs");
const input = fs.readFileSync(0, "utf8");
fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({
  args: process.argv.slice(2), input, cwd: process.cwd(),
  anthropic: Object.keys(process.env).filter((key) => key.startsWith("ANTHROPIC_")),
}));
process.stdout.write(fs.readFileSync(${JSON.stringify(reply)}, "utf8"));
`);
  chmodSync(join(bin, "claude"), 0o755);

  const saved = { PATH: process.env.PATH, KEY: process.env.ANTHROPIC_API_KEY, URL: process.env.ANTHROPIC_BASE_URL };
  process.env.PATH = `${bin}:${saved.PATH}`;
  process.env.ANTHROPIC_API_KEY = "must-not-leak";
  process.env.ANTHROPIC_BASE_URL = "https://proxy.example";
  t.after(() => {
    process.env.PATH = saved.PATH;
    if (saved.KEY === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = saved.KEY;
    if (saved.URL === undefined) delete process.env.ANTHROPIC_BASE_URL; else process.env.ANTHROPIC_BASE_URL = saved.URL;
  });

  const config = { provider: "claude-plan", model: "haiku" } as const;
  writeFileSync(reply, JSON.stringify({ type: "result", is_error: false, result: `${CLASSIFIED}\n` }));
  assert.equal(await requestPlanModel("classify", config, "Tìm lỗi đăng nhập"), CLASSIFIED);

  const call = JSON.parse(readFileSync(log, "utf8"));
  assert.equal(call.input, "Tìm lỗi đăng nhập");
  assert.deepEqual(call.anthropic, []);
  assert.match(call.cwd, /product-ops-classify-/);
  assert.equal(call.args[0], "-p");
  assert.equal(call.args[call.args.indexOf("--model") + 1], "haiku");
  assert.equal(call.args[call.args.indexOf("--tools") + 1], "");
  assert.match(call.args[call.args.indexOf("--system-prompt") + 1], /# classify/);
  assert.ok(call.args.includes("--no-session-persistence"));

  writeFileSync(reply, JSON.stringify({ type: "result", is_error: true, result: "Usage limit reached" }));
  await assert.rejects(requestPlanModel("classify", config, "x"), /^ClaudeLimitError: Gói Claude hết hạn mức: Usage limit reached/);
  writeFileSync(reply, JSON.stringify({ type: "result", is_error: true, result: "Overloaded" }));
  await assert.rejects(requestPlanModel("classify", config, "x"), /claude báo lỗi: Overloaded/);
  writeFileSync(reply, "not json");
  await assert.rejects(requestPlanModel("classify", config, "x"), /không trả JSON/);
});

test("claude thoát mã 1 vì hết hạn mức: báo đúng câu của CLI, không đổ cả JSON ra", async () => {
  const run = (result: string) => runCli({
    command: process.execPath, args: ["-e", `console.log(${JSON.stringify(JSON.stringify({ usage: {}, is_error: true, result }))}); process.exit(1)`],
    input: "", cwd: tmpdir(), env: process.env, timeoutMs: 10_000,
  });
  await assert.rejects(run("You've hit your 5-hour limit · resets 8:40pm"), /^ClaudeLimitError: Gói Claude hết hạn mức: You've hit your 5-hour limit/);
  await assert.rejects(run("Overloaded"), /thoát mã 1: Overloaded\.$/);
});
