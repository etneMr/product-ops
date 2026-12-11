import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const bin = path.join(root, "node_modules", ".bin");
const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` };
if (process.argv.includes("--quiet")) delete env.LARK_RELAY_LISTEN;
else env.LARK_RELAY_LISTEN = "1";

console.log("Giao diện: http://127.0.0.1:5173/");

const agent = spawn("agent-sdk", ["dev", "--dir", root, "--port", "3000", "--no-playground"], {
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
