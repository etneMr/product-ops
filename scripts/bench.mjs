import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const AGENTS = new Set([
  "classify",
  "find-bug",
  "check-bug",
  "prd-digest",
  "summarize-report",
  "clarify",
  "coding",
  "judge",
  "output",
  "lark-relay",
  "tuner",
]);

function usage() {
  console.error("usage: npm run bench -- <agent> [--json] [--trace file] [input...]");
  console.error("   or: printf %s \"$INPUT\" | npm run bench -- <agent> [--json]");
  process.exit(2);
}

async function readStdin() {
  if (process.stdin.isTTY) return "";
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

async function runPlanModel(agent, body, flags, values) {
  const { tsImport } = await import("tsx/esm/api");
  const { loadPlanModel, planModelLabel, requestPlanModel, DEFAULT_PLAN_TIMEOUT_MS } =
    await tsImport("../bot/lib/plan-model.ts", import.meta.url);
  const config = loadPlanModel(agent);
  if (config === undefined) return false;

  const timeoutMs = Number(values.get("--timeout-ms") ?? DEFAULT_PLAN_TIMEOUT_MS);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new Error("--timeout-ms phải là số nguyên từ 1 đến 2147483647.");
  }

  const model = planModelLabel(config);
  const sessionId = `${agent}-bench-${randomUUID()}`;
  const trace = values.get("--trace") ?? `.agent-serve/traces/${sessionId}.ndjson`;
  const events = [];
  const record = (type, data) => events.push({ type, data, sessionId, at: new Date().toISOString() });
  record("turn.started", { agent, mode: "plan-model" });
  record("model_call.started", { agent, model });

  const started = Date.now();
  let finalText = "";
  let error;
  try {
    finalText = await requestPlanModel(agent, config, body, timeoutMs);
    record("model_call.completed", { agent, model, ms: Date.now() - started });
    record("message.completed", { text: finalText });
    record("turn.completed", {});
  } catch (cause) {
    error = cause instanceof Error ? cause.message : `Model ${agent} gặp lỗi.`;
    record("turn.failed", { error });
    process.exitCode = 1;
  }

  await mkdir(dirname(trace), { recursive: true });
  await writeFile(trace, events.map((event) => JSON.stringify(event)).join("\n") + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  if (flags.includes("--json")) {
    console.log(JSON.stringify({ ok: error === undefined, mode: "plan-model", model, sessionId, trace, trajectory: { finalText }, error }));
  } else {
    if (error === undefined) console.log(finalText);
    else console.error(`Lỗi ${agent}: ${error}`);
    console.error(`model: ${model} · ${Date.now() - started} ms · trace: ${trace}`);
  }
  return true;
}

if (process.argv[2] === "trace") {
  await import("./trace-bench.mjs");
  process.exit(process.exitCode ?? 0);
}

const agent = process.argv[2]?.trim() ?? "";
if (agent === "" || agent === "--help" || agent === "-h") usage();
if (!AGENTS.has(agent)) {
  console.error(`unknown agent: ${agent}`);
  usage();
}

const flags = [];
const values = new Map();
const words = [];
const rest = process.argv.slice(3);
for (let index = 0; index < rest.length; index += 1) {
  const value = rest[index];
  if (value === "--json" || value === "--no-stream") {
    flags.push(value);
    continue;
  }
  if (value === "--trace" || value === "--timeout-ms") {
    const next = rest[index + 1];
    if (next === undefined) usage();
    flags.push(value, next);
    values.set(value, next);
    index += 1;
    continue;
  }
  words.push(value);
}

const fromArgs = words.join(" ").trim();
const body = fromArgs !== "" ? fromArgs : (await readStdin()).trim();
if (body === "") usage();

async function main() {
  if (await runPlanModel(agent, body, flags, values)) return;

  const message = `[product-ops bench]\nagent: ${agent}\n---\n${body}`;
  const child = spawn(
    "./node_modules/.bin/agent-sdk",
    ["run", "--dir", ".", "--timeout-ms", "180000", "--message", message, ...flags],
    { stdio: "inherit", env: process.env },
  );

  child.on("exit", (code, signal) => {
    process.exitCode = signal ? 1 : (code ?? 1);
  });
}

await main().catch((error) => {
  console.error(`Lỗi bench: ${error instanceof Error ? error.message : "Không thể chạy bench."}`);
  process.exitCode = 1;
});
