// Xem phiên AI repo của một job repo-agent: in từng bước (lời, tool, lỗi) khi nó chạy, dừng khi job xong.
// usage: npm run watch-job -- <jobId> [--all]   (--all: in cả lịch sử từ đầu, không chỉ phần mới)
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const id = args.find((a) => !a.startsWith("--"));
const all = args.includes("--all");
if (!id || !/^ra_[a-z0-9]+$/.test(id)) {
  console.error("usage: npm run watch-job -- <jobId> [--all]");
  process.exit(2);
}
const jobFile = path.join(homedir(), ".product-ops", "repo-agent", "jobs", id, "job.json");
const readJob = () => JSON.parse(readFileSync(jobFile, "utf8"));
if (!existsSync(jobFile)) {
  console.error(`Không thấy job ${id}.`);
  process.exit(1);
}
let job = readJob();
console.log(`job ${job.id} · ${job.engine} · ${job.status} · ${job.worktree} · nhánh ${job.branch}`);
if (job.engine !== "claude") {
  console.log(`Engine ${job.engine} không có transcript từng bước. Log: ${path.dirname(jobFile)}/out-${job.run}.log`);
  process.exit(0);
}
const projectDir = path.join(homedir(), ".claude", "projects", job.worktree.replace(/[^a-zA-Z0-9]/g, "-"));
// Job cũ chưa đặt sẵn id phiên: lấy phiên mới nhất claude ghi cho thư mục đó.
const sessionId =
  job.sessionId ??
  (existsSync(projectDir)
    ? readdirSync(projectDir)
        .filter((name) => name.endsWith(".jsonl"))
        .map((name) => ({ name, at: statSync(path.join(projectDir, name)).mtimeMs }))
        .sort((a, b) => b.at - a.at)[0]?.name.slice(0, -6)
    : undefined);
if (!sessionId) {
  console.log(`Chưa thấy phiên claude trong ${projectDir}.`);
  process.exit(0);
}
const transcript = path.join(projectDir, `${sessionId}.jsonl`);
console.log(`phiên ${sessionId}\nmở lại: cd '${job.worktree}' && claude --resume ${sessionId}\n`);

const clip = (text, n = 220) => {
  const one = String(text ?? "").replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
};
const toolLine = (block) => {
  const input = block.input ?? {};
  const detail = input.command ?? input.file_path ?? input.pattern ?? input.path ?? input.description ?? "";
  return `→ ${block.name} ${clip(detail, 160)}`;
};
const time = (at) => (at ? new Date(at).toLocaleTimeString("vi-VN", { hour12: false }) : "--:--:--");

function print(line) {
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return;
  }
  const content = entry.message?.content;
  if (!Array.isArray(content)) return;
  for (const block of content) {
    if (entry.type === "assistant" && block.type === "text" && block.text.trim()) console.log(`${time(entry.timestamp)}  ${clip(block.text, 400)}`);
    if (entry.type === "assistant" && block.type === "tool_use") console.log(`${time(entry.timestamp)}  ${toolLine(block)}`);
    if (entry.type === "user" && block.type === "tool_result" && block.is_error) {
      const text = Array.isArray(block.content) ? block.content.map((c) => c.text ?? "").join(" ") : block.content;
      console.log(`${time(entry.timestamp)}    ✗ ${clip(text, 200)}`);
    }
  }
}

let offset = 0;
let rest = "";
let first = true;
function drain() {
  if (!existsSync(transcript)) return;
  const size = statSync(transcript).size;
  if (size <= offset) return;
  const chunk = readFileSync(transcript).subarray(offset, size).toString("utf8");
  offset = size;
  const lines = (rest + chunk).split("\n");
  rest = lines.pop() ?? "";
  const show = first && !all ? lines.slice(-40) : lines;
  if (first && !all && lines.length > show.length) console.log(`… bỏ ${lines.length - show.length} dòng cũ (thêm --all để xem hết)`);
  first = false;
  for (const line of show) print(line);
}

drain();
const timer = setInterval(() => {
  drain();
  job = readJob();
  if (job.status !== "running") {
    clearInterval(timer);
    drain();
    console.log(`\njob ${job.status}${job.error ? `: ${job.error}` : ""}`);
  }
}, 1500);
