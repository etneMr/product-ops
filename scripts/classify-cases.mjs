// Chạy bộ case classify thẳng qua model riêng (plan-model), không cần quota Cursor.
// usage: npm run cases:classify -- [--attempts 3] [--concurrency 3] [--only id,id]
import { mkdir, writeFile } from "node:fs/promises";

const { tsImport } = await import("tsx/esm/api");
const { CLASSIFY_CASES } = await tsImport("../evals/classify-cases.ts", import.meta.url);
const { loadPlanModel, planModelLabel, requestPlanModel } = await tsImport("../bot/lib/plan-model.ts", import.meta.url);

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1];
};
const attempts = Number(option("--attempts", "3"));
const concurrency = Number(option("--concurrency", "3"));
const only = option("--only", "")?.split(",").filter(Boolean) ?? [];
if (!Number.isInteger(attempts) || attempts < 1 || !Number.isInteger(concurrency) || concurrency < 1) {
  console.error("--attempts và --concurrency phải là số nguyên dương.");
  process.exit(2);
}

const config = loadPlanModel("classify");
if (config === undefined) {
  console.error("classify chưa bật model riêng (bot/subagents/classify/model.dev.local.json).");
  process.exit(2);
}
const model = planModelLabel(config);
const cases = only.length === 0 ? CLASSIFY_CASES : CLASSIFY_CASES.filter((item) => only.includes(item.id));
if (cases.length === 0) {
  console.error(`Không có case nào khớp --only ${only.join(",")}.`);
  process.exit(2);
}

/** Lỗi theo contract, rỗng là đạt. */
function grade(item, text) {
  const lines = text.split("\n");
  const route = lines[0].replace(/^route: /, "");
  if (route !== item.route) return `route ${route}, cần ${item.route}`;
  const missing = lines[4].replace(/^missing: /, "").trim();
  if (item.route === "need-input" && /^không\.?$/i.test(missing)) return "need-input mà missing là không";
  return "";
}

const jobs = cases.flatMap((item) => Array.from({ length: attempts }, (_, attempt) => ({ item, attempt: attempt + 1 })));
const results = [];
let next = 0;
async function worker() {
  while (next < jobs.length) {
    const { item, attempt } = jobs[next++];
    const started = Date.now();
    let text = "";
    let error = "";
    try {
      text = await requestPlanModel("classify", config, item.input);
      error = grade(item, text);
    } catch (cause) {
      error = cause instanceof Error ? cause.message : "Model classify gặp lỗi.";
    }
    const result = { id: item.id, attempt, expected: item.route, ok: error === "", error, ms: Date.now() - started, text };
    results.push(result);
    console.log(`${result.ok ? "PASS" : "FAIL"}  ${item.id} #${attempt}  ${result.ms} ms${error ? `  — ${error}` : ""}`);
  }
}

const startedAt = new Date();
await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));

const passed = results.filter((result) => result.ok).length;
const flaky = cases.filter((item) => {
  const runs = results.filter((result) => result.id === item.id);
  return runs.some((result) => result.ok) && runs.some((result) => !result.ok);
}).map((item) => item.id);
const failed = cases.filter((item) => results.filter((result) => result.id === item.id).every((result) => !result.ok)).map((item) => item.id);
const times = results.map((result) => result.ms).sort((a, b) => a - b);
const median = times[Math.floor(times.length / 2)];

const file = `.agent-serve/cases/classify-${startedAt.toISOString().replaceAll(":", "-")}.json`;
await mkdir(".agent-serve/cases", { recursive: true });
await writeFile(file, JSON.stringify({ model, attempts, concurrency, startedAt, passed, total: results.length, flaky, failed, medianMs: median, results }, null, 2));

console.log(`\n${model} · ${passed}/${results.length} lượt đạt · ${cases.length} case × ${attempts} lần · median ${median} ms`);
if (flaky.length) console.log(`flaky: ${flaky.join(", ")}`);
if (failed.length) console.log(`fail mọi lần: ${failed.join(", ")}`);
console.log(`report: ${file}`);
if (passed !== results.length) process.exitCode = 1;
