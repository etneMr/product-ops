// Cổng của phòng: chạy bốn lệnh kiểm tra rồi mỗi tuyến 3 lần liên tiếp trên cùng một commit, bằng model thật.
// usage: npm run route-gate -- [--times 3] [--only intake/chat,lark-relay] [--skip-checks] [--resume]
//   --resume: đọc các lần chạy trước trên đúng commit này và bỏ qua tuyến đã đạt đủ (dùng khi hết hạn mức giữa chừng).
// Một lần hỏng thì tuyến đó dừng, vì không còn đủ số lần liên tiếp. Hết hạn mức hoặc chưa đăng nhập thì dừng cả lệnh.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const ROUTES = [
  ["thiếu dữ kiện", "intake/need-input"],
  ["tóm tắt", "intake/chat"],
  ["làm rõ", "intake/clarify-analysis"],
  ["làm rõ", "intake/clarify-asks-prd"],
  ["làm rõ", "intake/clarify-room"],
  ["PRD", "intake/prd"],
  ["PRD", "prd-lookup/quote"],
  ["PRD", "prd-lookup/off-other-route"],
  ["sửa code, hỏi repo", "intake/coding-asks-repo"],
  ["tìm bug từ log", "intake/find-bug"],
  ["tin listener", "lark-relay"],
  ["điều tra bug", "check-bug-widget-link"],
].map(([route, id]) => ({ route, id }));
const CHECKS = [["npm", "run", "check"], ["npm", "test"], ["npm", "run", "validate"], ["npm", "--prefix", "web", "run", "build"]];
const ROOT = ".agent-serve/route-gate";
const STOP = /hit your [\w -]*limit|claude_limit|claude_auth|Gói Claude hết hạn mức|Claude CLI cần đăng nhập|không thấy lệnh claude/;

const args = process.argv.slice(2);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const times = Number(option("--times", "3"));
const only = option("--only", "")?.split(",").filter(Boolean) ?? [];
const routes = ROUTES.filter((item) => only.length === 0 || only.includes(item.id));
if (!Number.isInteger(times) || times < 1 || routes.length === 0 || only.some((id) => !ROUTES.some((item) => item.id === id))) {
  console.error(`Tham số không hợp lệ. Tuyến hợp lệ: ${ROUTES.map((item) => item.id).join(", ")}`);
  process.exit(2);
}

const git = (...rest) => {
  const run = spawnSync("git", rest, { encoding: "utf8" });
  if (run.status !== 0) throw new Error(run.stderr || "git lỗi");
  return run.stdout.trim();
};
// Kết quả chỉ có nghĩa khi code đang chạy đúng là commit được ghi. PDF ở gốc repo và .DS_Store của Finder không ảnh hưởng.
const dirty = () => git("status", "--porcelain", "--", ".", ":(exclude,glob)*.pdf", ":(exclude,glob)**/.DS_Store");
const commit = git("rev-parse", "HEAD");
const sameCode = () => git("rev-parse", "HEAD") === commit && dirty() === "";
if (dirty() !== "") {
  console.error(`Còn thay đổi chưa commit, kết quả sẽ không gắn được với một commit:\n${dirty()}`);
  process.exit(2);
}

const dir = path.join(ROOT, new Date().toISOString().replaceAll(":", "-"));
const previous = args.includes("--resume") ? earlierRoutes() : [];
mkdirSync(dir, { recursive: true });
const report = { commit, times, startedAt: new Date().toISOString(), checks: [], routes: [], stopped: "" };

if (!args.includes("--skip-checks")) {
  for (const command of CHECKS) {
    console.log(`\n$ ${command.join(" ")}`);
    const status = spawnSync(command[0], command.slice(1), { stdio: "inherit" }).status ?? 1;
    console.log(`exit ${status}`);
    report.checks.push({ command: command.join(" "), exit: status });
  }
  save();
  if (report.checks.some((item) => item.exit !== 0)) finish("lệnh kiểm tra không đạt, chưa chạy tuyến nào");
}

for (const item of routes) {
  const done = previous.find((row) => row.id === item.id);
  // Chỉ xét lần gần nhất của tuyến: lần đạt cũ không che lần hỏng mới hơn.
  if (done?.ok && done.attempts.length >= times) {
    console.log(`GIỮ   ${item.id}: đã đạt ${done.attempts.length} lần trên commit này`);
    report.routes.push(done);
    save();
    continue;
  }
  const row = { ...item, ok: false, attempts: [] };
  report.routes.push(row);
  for (let n = 1; n <= times; n += 1) {
    if (!sameCode()) finish("commit hoặc file đã đổi giữa chừng");
    const result = attempt(item.id, n);
    // File đổi trong lúc chạy thì kết quả không thuộc về commit này, kể cả khi eval đạt.
    if (!sameCode()) Object.assign(result, { ok: false, stop: "commit hoặc file đã đổi giữa chừng", failures: [...result.failures, "commit hoặc file đã đổi trong lúc chạy"] });
    row.attempts.push(result);
    row.ok = row.attempts.length === times && row.attempts.every((entry) => entry.ok);
    save();
    console.log(`${result.ok ? "PASS" : "FAIL"}  ${item.id} ${n}/${times}  ${(result.ms / 1000).toFixed(1)}s  ${result.flows.join(" | ")}${result.failures.length ? `\n      ${result.failures.join("\n      ")}` : ""}`);
    if (result.stop) finish(result.stop);
    if (!result.ok) break;
  }
}
finish("");

function attempt(id, n) {
  const artifact = path.join(dir, `${id.replaceAll("/", "_")}-${n}`);
  const state = mkdtempSync(path.join(tmpdir(), "route-gate-"));
  const flags = ["--no-stream", "--artifacts", artifact, "--state-root", state];
  const prd = id.startsWith("prd-lookup/");
  const command = prd
    ? ["scripts/prd-eval.mjs", "--only", id.slice("prd-lookup/".length), "--", ...flags]
    : ["agent-sdk", "eval", "--dir", ".", ...flags, id];
  const started = Date.now();
  const run = spawnSync(prd ? "node" : "npx", command, { encoding: "utf8", maxBuffer: 1 << 28 });
  const ms = Date.now() - started;
  mkdirSync(artifact, { recursive: true });
  const log = `${run.stdout ?? ""}\n${run.stderr ?? ""}${run.error ? `\n${run.error.message}` : ""}`;
  writeFileSync(path.join(artifact, "output.log"), log);
  const sessions = readSessions(state, path.join(artifact, "events"));
  rmSync(state, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const results = lines(path.join(artifact, "results.jsonl"));
  const failures = readFailures(artifact);
  // Case bị bỏ qua vẫn thoát mã 0, nên phải thấy đúng case này đã chạy và đạt.
  const ran = results.filter((entry) => entry.id === id || entry.id.startsWith(`${id}/`));
  const ok = run.status === 0 && ran.length > 0 && ran.every((entry) => entry.verdict === "passed");
  if (!ok && failures.length === 0) failures.push(`exit ${run.status}; ${ran.map((entry) => `${entry.id}: ${entry.verdict}`).join(", ") || "không có kết quả"}; xem output.log`);
  const stop = ok ? "" : ([log, ...sessions.map((item) => item.error)].join("\n").match(STOP)?.[0] ?? "");
  return {
    ok, ms, failures, artifact, stop,
    flows: sessions.map((item) => item.agents.join(" → ") || "cửa ngõ tự trả"),
    inputTokens: sum(sessions, "inputTokens"), cacheReadTokens: sum(sessions, "cacheReadTokens"), outputTokens: sum(sessions, "outputTokens"),
  };
}

/** Chép event của từng phiên vào artifact và lấy agent đã chạy, token (gồm cả agent con). */
function readSessions(state, target) {
  const found = readdirSync(state, { recursive: true }).map(String).filter((file) => path.basename(file) === "events.ndjson");
  return found.map((file) => {
    const id = path.basename(path.dirname(file));
    mkdirSync(target, { recursive: true });
    cpSync(path.join(state, file), path.join(target, `${id}.ndjson`));
    const events = lines(path.join(state, file));
    const data = (type) => events.filter((event) => event.type === type).map((event) => event.data ?? {});
    // usage của turn.completed cộng dồn theo phiên, nên lấy lượt cuối.
    const usage = data("turn.completed").map((item) => item.usage).filter(Boolean).at(-1) ?? {};
    return { ...usage, agents: data("subagent.called").map((item) => item.name), error: JSON.stringify([...data("turn.failed"), ...data("action.result")]) };
  });
}

function readFailures(artifact) {
  const evals = path.join(artifact, "evals");
  if (!existsSync(evals)) return [];
  return readdirSync(evals, { recursive: true }).map(String).filter((file) => file.endsWith(".json")).flatMap((file) => {
    const data = JSON.parse(readFileSync(path.join(evals, file), "utf8"));
    if (data.ok !== false) return [];
    const failed = (data.assertions ?? []).filter((item) => !item.passed).map((item) => `${data.id}: ${item.name}${item.detail ? ` — ${String(item.detail).slice(0, 300)}` : ""}`);
    return failed.length ? failed : [`${data.id}: ${data.error ?? "hỏng"}`];
  });
}

function lines(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
}

function sum(items, key) {
  return items.reduce((total, item) => total + (item[key] ?? 0), 0);
}

function earlierRoutes() {
  if (!existsSync(ROOT)) return [];
  const runs = readdirSync(ROOT).sort().reverse().map((name) => path.join(ROOT, name, "summary.json")).filter(existsSync);
  return runs.map((file) => JSON.parse(readFileSync(file, "utf8"))).filter((run) => run.commit === commit).flatMap((run) => run.routes);
}

function save() {
  writeFileSync(path.join(dir, "summary.json"), JSON.stringify(report, null, 2));
  const rows = routes.map((item) => {
    const row = report.routes.find((entry) => entry.id === item.id);
    if (!row) return `| ${item.route} | ${item.id} | | chưa chạy | | | |`;
    const all = row.attempts;
    const each = (fn) => all.map(fn).join("<br>");
    return `| ${item.route} | ${item.id} | ${[...new Set(all.flatMap((entry) => entry.flows))].join("<br>")} | ${row.ok ? "ĐẠT" : "CHƯA"}: ${all.map((entry) => (entry.ok ? "đạt" : "hỏng")).join(", ")} | ${each((entry) => `${(entry.ms / 1000).toFixed(1)}s`)} | ${each((entry) => (entry.inputTokens ? `${entry.inputTokens} (cache ${entry.cacheReadTokens}) / ${entry.outputTokens}` : "không rõ"))} | ${each((entry) => entry.artifact)} |`;
  });
  const failures = report.routes.flatMap((row) => row.attempts.flatMap((entry, index) => entry.failures.map((line) => `- ${row.id} lần ${index + 1}: ${line}`)));
  writeFileSync(path.join(dir, "summary.md"), [
    `# Cổng phòng product-ops`, "", `Commit: \`${commit}\`. Bắt đầu: ${report.startedAt}.${report.stopped ? ` Dừng sớm: ${report.stopped}.` : ""}`, "",
    ...(args.includes("--skip-checks") || routes.length < ROUTES.length || times < 3 ? [`**Chạy một phần, chưa đủ làm bằng chứng cuối:** ${routes.length}/${ROUTES.length} tuyến, ${times} lần mỗi tuyến${args.includes("--skip-checks") ? ", bỏ qua bốn lệnh kiểm tra" : ""}.`, ""] : []),
    ...(report.checks.length ? ["| Lệnh | Exit |", "| --- | --- |", ...report.checks.map((item) => `| \`${item.command}\` | ${item.exit} |`), ""] : []),
    "| Tuyến | Eval | Agent đã chạy | Kết quả | Thời gian | Token vào / ra | Artifact |", "| --- | --- | --- | --- | --- | --- | --- |", ...rows, "",
    ...(failures.length ? ["## Lỗi", "", ...failures, ""] : []),
  ].join("\n"));
}

function finish(stopped) {
  report.stopped = stopped;
  save();
  console.log(`\n${readFileSync(path.join(dir, "summary.md"), "utf8")}\nBảng: ${path.join(dir, "summary.md")}`);
  const ok = stopped === "" && report.checks.every((item) => item.exit === 0) && report.routes.length === routes.length && report.routes.every((row) => row.ok);
  process.exit(ok ? 0 : 1);
}
