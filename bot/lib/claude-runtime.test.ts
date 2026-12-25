import assert from "node:assert/strict";
import test from "node:test";
import { FAKE_TOKEN, startFakePrd } from "../../evals/fake-prd";

const { buildRun, loadRuntime, parseStream } = await import(new URL("../../scripts/lib/claude-runtime.mjs", import.meta.url).href);
const PRD_TOOLS = ["search_requirements", "get_requirement", "get_outline", "list_sources", "list_changes"];

async function run(env: { PRD_TOKEN?: string; PRD_SERVICE_URL?: string }) {
  const saved = { PRD_TOKEN: process.env.PRD_TOKEN, PRD_SERVICE_URL: process.env.PRD_SERVICE_URL };
  const apply = (values: Record<string, string | undefined>) => {
    for (const [key, value] of Object.entries(values)) value === undefined ? delete process.env[key] : (process.env[key] = value);
  };
  apply({ PRD_TOKEN: undefined, PRD_SERVICE_URL: undefined, ...env });
  try {
    const { args } = await buildRun({ runtime: await loadRuntime(), url: "http://127.0.0.1:1/product-ops", run: "test" });
    const after = (flag: string) => args[args.indexOf(flag) + 1] as string;
    return { args, system: after("--system-prompt"), allowed: after("--allowedTools").split(","), servers: JSON.parse(after("--mcp-config")).mcpServers };
  } finally {
    apply(saved);
  }
}

test("claude path opens the five read tools of the PRD service and keeps the token out of the arguments", async () => {
  const fake = await startFakePrd();
  try {
    const { args, system, allowed, servers } = await run({ PRD_TOKEN: FAKE_TOKEN, PRD_SERVICE_URL: `${fake.url}/` });
    assert.deepEqual(allowed.filter((name) => name.startsWith("mcp__prd__")), PRD_TOOLS.map((tool) => `mcp__prd__${tool}`));
    assert.deepEqual(servers.prd, { type: "http", url: `${fake.url}/mcp`, headers: { Authorization: "Bearer ${PRD_TOKEN}" } });
    assert.match(system, /`mcp__prd__search_requirements`/);
    assert.doesNotMatch(system, /Kho PRD không dùng được:/);
    assert.ok(!args.join("\n").includes(FAKE_TOKEN));
  } finally {
    await fake.close();
  }
});

test("claude path without a usable PRD service names the reason and keeps prd-table", async () => {
  const fake = await startFakePrd();
  const denied = await run({ PRD_TOKEN: "wrong", PRD_SERVICE_URL: fake.url });
  await fake.close();
  const cases = [[denied, /Kho PRD không dùng được: kho trả HTTP 401/], [await run({ PRD_TOKEN: FAKE_TOKEN, PRD_SERVICE_URL: fake.url }), /không kết nối được/], [await run({}), /thiếu PRD_TOKEN/]] as const;
  for (const [{ system, allowed, servers }, reason] of cases) {
    assert.match(system, reason);
    assert.equal(servers.prd, undefined);
    assert.ok(!allowed.some((name) => name.startsWith("mcp__prd__")));
    assert.ok(allowed.includes("mcp__po-gateway__prd-table"));
  }
});

test("claude path reports PRD tool calls under their plain names", () => {
  const events = [{ message: { content: [{ type: "tool_use", id: "t1", name: "mcp__prd__search_requirements", input: { query: "x" } }] } }];
  assert.equal(parseStream(events, []).toolCalls[0].tool, "search_requirements");
});
