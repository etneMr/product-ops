// Eval tra PRD với kho giả: một lượt kho đang chạy, một lượt kho không chạy. Không gọi rag-be thật.
// usage: node scripts/prd-eval.mjs [--claude [--url <base>] [--attempts 1]] [--only quote,off]
//   Cờ sau dấu -- chuyển nguyên cho agent-sdk eval, ví dụ: --only quote -- --artifacts <dir>
//   mặc định chạy agent-sdk eval. --claude chạy claude-eval (gói Claude), cần server product-ops đang chạy.
import { spawn } from "node:child_process";

const { tsImport } = await import("tsx/esm/api");
const { startFakePrd, FAKE_TOKEN } = await tsImport("../evals/fake-prd.ts", import.meta.url);
const { PRD_CASES, OTHER_ROUTE } = await tsImport("../evals/prd-cases.ts", import.meta.url);

const argv = process.argv.slice(2);
const split = argv.indexOf("--");
const args = split === -1 ? argv : argv.slice(0, split);
const extra = split === -1 ? [] : argv.slice(split + 1);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const claude = args.includes("--claude");
const only = option("--only")?.split(",");
const cases = [...PRD_CASES, OTHER_ROUTE].filter((item) => !only || only.includes(item.id));

const run = (phase, url) => new Promise((resolve) => {
  const ids = cases.filter((item) => item.phase === phase).map((item) => `prd-lookup/${item.id}`);
  if (ids.length === 0) return resolve(0);
  const command = claude
    ? ["node", "scripts/claude-eval.mjs", "--only", ids.join(","), "--concurrency", "3", ...["--url", "--attempts"].flatMap((name) => (option(name) ? [name, option(name)] : []))]
    : ["npx", "agent-sdk", "eval", "--dir", ".", ...extra, ...ids];
  const child = spawn(command[0], command.slice(1), { stdio: "inherit", env: { ...process.env, PRD_EVAL: phase, PRD_SERVICE_URL: url, PRD_TOKEN: FAKE_TOKEN } });
  child.on("exit", (code) => resolve(code ?? 1));
});

const fake = await startFakePrd();
const on = await run("on", fake.url);
await fake.close();
const off = await run("off", fake.url);
process.exit(on || off);
