import { readFileSync } from "node:fs";

const file = process.argv[2];
if (!file) {
  console.error("usage: npm run trace -- <events.ndjson>");
  process.exit(2);
}

const events = [];
for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
  if (line.trim() === "") continue;
  try {
    events.push(JSON.parse(line));
  } catch {
    /* skip a broken line */
  }
}

if (events.length === 0) {
  console.error("trace is empty");
  process.exit(1);
}

const agents = [];
const tools = [];
const finds = [];
const memory = [];
let mode = "";
let modelCalls = 0;
let inputTokens = 0;
let outputTokens = 0;
let reasoningTokens = 0;
let cacheReadTokens = 0;
const finals = [];

for (const event of events) {
  const data = event.data ?? {};
  if (event.type === "turn.started" && data.mode === "classify-provider") {
    mode = data.mode;
    agents.push(data.agent);
  }
  if (event.type === "subagent.called" && typeof data.name === "string") agents.push(data.name);
  if (event.type === "actions.requested") {
    for (const call of data.calls ?? []) {
      const name = call.toolName ?? call.name ?? "";
      const args = call.args ?? call.input ?? {};
      tools.push(name);
      if (name === "prd-table") finds.push(args.action ?? "");
      const path = String(args.path ?? args.pattern ?? args.globPattern ?? args.targetDirectory ?? "");
      if (path.includes("memory/") || path.includes("journal.jsonl")) memory.push(`${name} ${path}`);
      if (name === "task") tools[tools.length - 1] = `task:${args.subagentType ?? ""}`;
    }
  }
  if (event.type === "model_call.completed") {
    modelCalls += 1;
    const usage = data.usage ?? {};
    inputTokens += usage.inputTokens ?? 0;
    outputTokens += usage.outputTokens ?? 0;
    reasoningTokens += usage.reasoningTokens ?? 0;
    cacheReadTokens += usage.cacheReadTokens ?? 0;
  }
  if (event.type === "message.completed" && typeof data.text === "string" && data.text.trim() !== "") {
    finals.push(data.text.trim());
  }
}

const start = events[0]?.at ?? "";
const end = events.at(-1)?.at ?? "";
const seconds = start && end ? ((Date.parse(end) - Date.parse(start)) / 1000).toFixed(1) : "";

console.log(`session: ${events[0]?.sessionId ?? ""}`);
if (mode !== "") console.log(`mode: ${mode}`);
console.log(`events: ${events.length}`);
console.log(`time: ${start} -> ${end}${seconds === "" ? "" : ` (${seconds}s)`}`);
console.log(`agents: ${agents.join(" -> ") || "(none)"}`);
console.log(`tools: ${tools.join(", ") || "(none)"}`);
console.log(`prd-table: ${finds.join(", ") || "(none)"}`);
console.log(`memory: ${memory.join("; ") || "(none)"}`);
console.log(`model calls: ${modelCalls}`);
console.log(`tokens: input ${inputTokens}, output ${outputTokens}, reasoning ${reasoningTokens}, cacheRead ${cacheReadTokens}`);
console.log(`status: ${events.at(-1)?.type ?? ""}`);
if (finals.length > 0) {
  console.log("--- last message ---");
  console.log(finals.at(-1));
}
