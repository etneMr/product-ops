// Bot ổn định: chạy từ thư mục riêng, ghim ở một commit, nên sửa code ở đây không ảnh hưởng tới nó.
// usage: npm run stable                     chạy bot ổn định (lần đầu tự tạo thư mục và chép dữ liệu)
//        npm run stable:update [-- <ref>]   đưa bot ổn định lên <ref> (mặc định: commit mới nhất của master)
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dev = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
// Tên thư mục cuối phải là product-ops: SDK lấy nó làm đường dẫn API, web gọi /product-ops.
const stable = path.resolve(process.env.PRODUCT_OPS_STABLE_DIR || path.join(homedir(), ".product-ops", "stable", "product-ops"));
const agentPort = Number(process.env.PRODUCT_OPS_STABLE_PORT || 3100);
const webPort = Number(process.env.PRODUCT_OPS_STABLE_WEB_PORT || 5180);

const fail = (message) => {
  console.error(message);
  process.exit(2);
};
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const run = (command, args) => spawnSync(command, args, { cwd: stable, stdio: "inherit" }).status === 0;
const busy = (port) =>
  new Promise((resolve) => {
    const probe = createServer().once("error", () => resolve(true)).once("listening", () => probe.close(() => resolve(false)));
    probe.listen(port, "127.0.0.1");
  });
const label = () => git(stable, "log", "-1", "--format=%h %s");

function install() {
  return run("npm", ["ci", "--prefer-offline", "--no-audit", "--no-fund"]) && run("npm", ["ci", "--prefix", "web", "--prefer-offline", "--no-audit", "--no-fund"]);
}

/** Kiểm tra không gọi model, chạy song song; chỉ in chi tiết của bước lỗi. */
async function checks() {
  const steps = [["typecheck", ["run", "-s", "check"]], ["validate", ["run", "-s", "validate"]], ["unit test", ["test"]]];
  const results = await Promise.all(steps.map(([name, args]) => new Promise((resolve) => {
    let output = "";
    const child = spawn("npm", args, { cwd: stable, stdio: ["ignore", "pipe", "pipe"] });
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (output += chunk));
    child.on("error", (error) => (output += error.message));
    child.on("close", (code) => {
      console.log(`${name}: ${code === 0 ? "đạt" : "LỖI"}`);
      if (code !== 0) console.error(output);
      resolve(code === 0);
    });
  })));
  return results.every(Boolean);
}

function resolveRef(ref) {
  try {
    return git(dev, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
  } catch {
    return fail(`Không thấy commit: ${ref}`);
  }
}

function requireStableScripts(commit) {
  try {
    git(dev, "cat-file", "-e", `${commit}:scripts/stable.mjs`);
  } catch {
    fail(`Commit ${commit.slice(0, 7)} chưa có scripts/stable.mjs. Commit phần này trước, hoặc chọn commit mới hơn.`);
  }
}

function setup() {
  if (!existsSync(path.join(stable, ".git"))) {
    const commit = resolveRef("master");
    requireStableScripts(commit);
    console.log(`Tạo thư mục bot ổn định: ${stable}`);
    mkdirSync(path.dirname(stable), { recursive: true });
    git(dev, "worktree", "add", "--detach", stable, commit);
  }
  const env = path.join(stable, ".env.local");
  if (!existsSync(env) && existsSync(path.join(dev, ".env.local"))) symlinkSync(path.join(dev, ".env.local"), env);
  // Git bỏ qua các file này. Thiếu bản của classify thì listener không phân loại tin nhóm, không điều tra, không gửi thẻ báo cáo.
  for (const agent of readdirSync(path.join(dev, "bot", "subagents"))) {
    const config = path.join("bot", "subagents", agent, "model.dev.local.json");
    if (existsSync(path.join(dev, config)) && existsSync(path.dirname(path.join(stable, config))) && !existsSync(path.join(stable, config))) symlinkSync(path.join(dev, config), path.join(stable, config));
  }
  if (!existsSync(path.join(stable, "bot", "subagents", "classify", "model.dev.local.json"))) {
    console.error("CẢNH BÁO: thiếu bot/subagents/classify/model.dev.local.json, nên bug trong nhóm sẽ không được điều tra và không có thẻ báo cáo.");
  }
  // web được cài sau cùng, nên có nó nghĩa là đã cài đủ.
  if (!existsSync(path.join(stable, "web", "node_modules", ".package-lock.json")) && !install()) fail("npm ci lỗi. Chạy lại lệnh này để thử tiếp.");
  const state = path.join(stable, ".agent-serve");
  const source = path.join(dev, ".agent-serve");
  if (!existsSync(state) && existsSync(source)) {
    console.log("Chép hội thoại, nhóm đang theo dõi và mốc đã đọc sang bot ổn định (chỉ lần đầu)…");
    // Chép vào tên tạm rồi đổi tên: bị ngắt giữa chừng thì lần sau chép lại từ đầu.
    const partial = `${state}.partial`;
    rmSync(partial, { recursive: true, force: true });
    // -c: APFS clone, không tốn thêm ổ đĩa.
    const copied = spawnSync("cp", [process.platform === "darwin" ? "-Rpc" : "-Rp", source, partial], { stdio: "inherit" });
    if (copied.status !== 0) fail("Chép dữ liệu lỗi.");
    renameSync(partial, state);
  }
}

async function update(ref) {
  if (!existsSync(path.join(stable, ".git"))) fail("Chưa có bot ổn định. Chạy npm run stable trước.");
  if (await busy(agentPort)) fail("Bot ổn định đang chạy. Bấm Ctrl+C ở cửa sổ của nó, rồi chạy lại lệnh này.");
  if (git(stable, "status", "--porcelain", "--untracked-files=no")) fail(`Có file bị sửa trong ${stable}. Bỏ các sửa đổi đó trước.`);
  const before = git(stable, "rev-parse", "HEAD");
  const target = resolveRef(ref);
  requireStableScripts(target);
  if (before === target) return console.log(`Bot ổn định đã ở ${label()}`);
  const lockChanged = git(dev, "diff", "--name-only", before, target, "--", "package-lock.json", "web/package-lock.json") !== "";
  git(stable, "checkout", "--detach", "--quiet", target);
  if ((!lockChanged || install()) && (await checks())) {
    console.log(`\nBot ổn định đã lên ${label()}\nQuay lại bản trước: npm run stable:update -- ${before.slice(0, 7)}\nBật: npm run stable`);
    return;
  }
  git(stable, "checkout", "--detach", "--quiet", before);
  if (lockChanged && !install()) fail("Kiểm tra lỗi, đã quay về code cũ nhưng npm ci lỗi. Chạy npm ci trong thư mục bot ổn định.");
  console.error(`\nKiểm tra lỗi nên không cập nhật. Bot ổn định vẫn ở ${label()}`);
  process.exit(1);
}

async function start() {
  // Lần đầu phải chép dữ liệu, nên bot cũ ở port 3000 phải tắt: chép lúc nó đang ghi thì hỏng, và bản cũ chưa có khóa nghe Lark.
  if (!existsSync(path.join(stable, ".agent-serve")) && (await busy(3000))) {
    fail("Lần đầu cần chép dữ liệu, nhưng bot ở port 3000 còn chạy. Bấm Ctrl+C ở cửa sổ của nó, rồi chạy lại npm run stable.");
  }
  for (const port of [agentPort, webPort]) if (await busy(port)) fail(`Port ${port} đang bận, có thể bot ổn định đã chạy rồi.`);
  setup();
  if (!run("npm", ["run", "-s", "patch"])) fail("Không vá được SDK.");
  console.log(`Bot ổn định: ${label()}\nGiao diện: http://127.0.0.1:${webPort}/`);

  let stopping = false;
  let child;
  let timer;
  let quickExits = 0;
  const launch = () => {
    const startedAt = Date.now();
    child = spawn(process.execPath, ["scripts/day.mjs"], {
      cwd: stable,
      stdio: "inherit",
      env: { ...process.env, PRODUCT_OPS_AGENT_PORT: String(agentPort), PRODUCT_OPS_WEB_PORT: String(webPort) },
    });
    child.on("exit", (code) => {
      if (stopping) process.exit(0);
      quickExits = Date.now() - startedAt < 60_000 ? quickExits + 1 : 0;
      if (quickExits >= 4) {
        console.error("Bot ổn định dừng ngay sau khi bật 4 lần liền. Xem lỗi ở trên.");
        process.exit(code || 1);
      }
      const delay = [5, 5, 15, 60][quickExits];
      console.error(`Bot ổn định vừa dừng (mã ${code ?? "-"}), bật lại sau ${delay} giây.`);
      timer = setTimeout(launch, delay * 1000);
    });
  };
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      stopping = true;
      clearTimeout(timer);
      if (!child || child.exitCode !== null || child.signalCode !== null) process.exit(0);
      child.kill("SIGTERM");
    });
  }
  launch();
}

const [command = "start", ref = "master"] = process.argv.slice(2);
if (command === "start") await start();
else if (command === "update") await update(ref);
else fail("usage: node scripts/stable.mjs [start | update [<ref>]]");
