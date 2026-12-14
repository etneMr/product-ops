// Chạy một tin qua đường Claude: cửa ngõ và agent con dùng quota gói Claude.
// usage: npm run claude-room -- [--url http://127.0.0.1:3000/product-ops] [--json] "tin nhắn"
//    or: printf %s "$TIN" | npm run claude-room
import { mkdir, writeFile } from "node:fs/promises";
import { checkServer, DEFAULT_URL, runClaudeRoom } from "./lib/claude-runtime.mjs";

const args = process.argv.slice(2);
const words = [];
let url = process.env.PRODUCT_OPS_URL ?? DEFAULT_URL;
let json = false;
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === "--url") url = args[++index];
  else if (args[index] === "--json") json = true;
  else words.push(args[index]);
}
let message = words.join(" ").trim();
if (message === "" && !process.stdin.isTTY) {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  message = Buffer.concat(chunks).toString("utf8").trim();
}
if (message === "") {
  console.error('usage: npm run claude-room -- [--url <base>] [--json] "tin nhắn"');
  process.exit(2);
}

await checkServer(url);
const { run, trajectory, events } = await runClaudeRoom({ message, url });
const trace = `.agent-serve/claude/${run}.ndjson`;
await mkdir(".agent-serve/claude", { recursive: true });
await writeFile(trace, events.map((event) => JSON.stringify(event)).join("\n") + "\n", { mode: 0o600 });

if (json) {
  console.log(JSON.stringify({ run, trace, ...trajectory }, null, 2));
} else {
  for (const sub of trajectory.subagents) {
    const tools = trajectory.toolCalls.filter((call) => call.agent === sub.name).map((call) => call.tool);
    console.error(`→ ${sub.name}${sub.known ? "" : " (không thuộc product-ops)"}${tools.length ? ` [${tools.join(", ")}]` : ""}`);
  }
  if (trajectory.ok) console.log(trajectory.finalText);
  else console.error(`Lỗi: ${trajectory.error}`);
  console.error(`${trajectory.models.join(", ")} · ${trajectory.durationMs ?? "?"} ms · ${trajectory.numTurns ?? "?"} lượt · token ${trajectory.usage.input}/${trajectory.usage.output} · trace: ${trace}`);
}
if (!trajectory.ok) process.exitCode = 1;
