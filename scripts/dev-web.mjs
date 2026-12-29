import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const bin = path.join(root, "node_modules", ".bin");
const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` };
// Bản phát triển không nghe Lark; day.mjs bật các biến này cho bot thật.
if (process.argv.includes("--quiet")) {
  for (const name of ["LARK_RELAY_LISTEN", "LARK_DM_LISTEN", "MEEGLE_CHAT_LISTEN"]) env[name] = "0";
}
const agentPort = process.env.PRODUCT_OPS_AGENT_PORT || "3000";
const webPort = process.env.PRODUCT_OPS_WEB_PORT || "5173";
env.VITE_API_ORIGIN = `http://127.0.0.1:${agentPort}`;
env.PRODUCT_OPS_WEB_PORT = webPort;

console.log(`Giao diện: http://127.0.0.1:${webPort}/`);

const agent = spawn("agent-sdk", ["dev", "--dir", root, "--port", agentPort, "--no-playground"], {
  cwd: root,
  env,
  stdio: "inherit",
});
const web = spawn("npm", ["run", "dev", "--prefix", "web"], { cwd: root, env, stdio: "inherit" });

let closed = false;
function stop() {
  if (closed) return;
  closed = true;
  agent.kill("SIGTERM");
  web.kill("SIGTERM");
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
agent.on("exit", (code) => {
  web.kill("SIGTERM");
  process.exit(code ?? 0);
});
web.on("exit", (code) => {
  if (closed) return;
  agent.kill("SIGTERM");
  process.exit(code ?? 0);
});
