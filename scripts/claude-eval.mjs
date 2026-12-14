// Chạy case Phase 0 qua đường Claude (quota gói Claude, không cần Cursor).
// usage: npm run claude-eval -- [--url <base>] [--only id,prefix/] [--attempts 1] [--concurrency 2]
import { mkdir, writeFile } from "node:fs/promises";
import { checkServer, DEFAULT_URL, loadRuntime, runClaudeRoom } from "./lib/claude-runtime.mjs";

const { tsImport } = await import("tsx/esm/api");
const { CLAUDE_CASES, ClaudeCheck } = await tsImport("../evals/claude-cases.ts", import.meta.url);

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1];
};
const url = option("--url", process.env.PRODUCT_OPS_URL ?? DEFAULT_URL);
const attempts = Number(option("--attempts", "1"));
const concurrency = Number(option("--concurrency", "2"));
const only = (option("--only", "") ?? "").split(",").filter(Boolean);
const cases = only.length === 0 ? CLAUDE_CASES : CLAUDE_CASES.filter((item) => only.some((key) => item.id === key || (key.endsWith("/") && item.id.startsWith(key))));
if (cases.length === 0) {
  console.error(`Không có case nào khớp --only ${only.join(",")}.`);
  process.exit(2);
}

await checkServer(url);
const runtime = await loadRuntime();
const stamp = new Date().toISOString().replaceAll(":", "-");
const dir = `.agent-serve/claude-evals/${stamp}`;
await mkdir(dir, { recursive: true });

const jobs = cases.flatMap((item) => Array.from({ length: attempts }, (_, attempt) => ({ item, attempt: attempt + 1 })));
const results = [];
let next = 0;
async function worker() {
  while (next < jobs.length) {
    const { item, attempt } = jobs[next++];
    const run = `eval-${item.id.replaceAll("/", "_")}-${attempt}-${Math.random().toString(36).slice(2, 7)}`;
    const started = Date.now();
    let failures;
    let trajectory;
    try {
      let events;
      ({ trajectory, events } = await runClaudeRoom({ message: item.message, url, run }));
      await writeFile(`${dir}/${run}.events.ndjson`, events.map((event) => JSON.stringify(event)).join("\n") + "\n");
      const check = new ClaudeCheck(trajectory);
      item.check(check);
      failures = check.failures;
    } catch (error) {
      failures = [`runner lỗi: ${error instanceof Error ? error.message : String(error)}`];
    }
    const ms = Date.now() - started;
    const flow = trajectory ? trajectory.subagents.map((sub) => sub.name).join(" → ") : "";
    const result = {
      id: item.id, attempt, ok: failures.length === 0, failures, ms, flow,
      modelCalls: trajectory ? 1 + trajectory.subagents.length : 0,
      tokens: trajectory?.usage, final: trajectory?.finalText, run,
    };
    results.push(result);
    await writeFile(`${dir}/${run}.json`, JSON.stringify({ case: item.id, ...result, trajectory }, null, 2));
    console.log(`${result.ok ? "PASS" : "FAIL"}  ${item.id} #${attempt}  ${(ms / 1000).toFixed(1)}s  ${flow}${result.ok ? "" : `\n      ${failures.join("\n      ")}`}`);
  }
}
await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));

const passed = results.filter((result) => result.ok).length;
const times = results.map((result) => result.ms).sort((a, b) => a - b);
const summary = {
  url, models: { gateway: runtime.gateway.model, agents: Object.fromEntries(Object.entries(runtime.agents).map(([id, spec]) => [id, spec.model])) },
  attempts, concurrency, passed, total: results.length,
  failed: [...new Set(results.filter((result) => !result.ok).map((result) => result.id))],
  medianMs: times[Math.floor(times.length / 2)], results,
};
await writeFile(`${dir}/summary.json`, JSON.stringify(summary, null, 2));
console.log(`\n${passed}/${results.length} đạt · ${cases.length} case × ${attempts} · median ${(summary.medianMs / 1000).toFixed(1)}s · cửa ngõ ${runtime.gateway.model}\nartifact: ${dir}`);
if (passed !== results.length) process.exitCode = 1;
