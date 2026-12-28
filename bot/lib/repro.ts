// Tái hiện lỗi: AI repo viết test, host tự chạy test đó và kết luận. Chỉ báo "đã tái hiện" khi host thấy test
// fail đúng dấu hiệu; chỉ báo "đã sửa" khi host thấy cùng test đó pass mà không bị đổi. Lời của AI repo không tính.
import { spawn } from "node:child_process";
import type { Gate } from "./repo-agent";

export type ReproVerdict = "reproduced" | "not_reproduced" | "cannot_reproduce_here";

export type ReproRun = { exitCode: number | null; timedOut: boolean; output: string };

export type Repro = {
  verdict: ReproVerdict;
  /** Vì sao có kết luận này, do host viết từ kết quả chạy; hoặc lý do AI repo nêu khi không tái hiện được. */
  reason: string;
  command: string;
  /** Đoạn thông điệp fail chứng tỏ đúng triệu chứng. */
  sign: string;
  /** Commit có test tái hiện, trước khi sửa. */
  head: string;
  files: string[];
  before?: { exitCodes: (number | null)[]; tail: string };
  after?: { exitCode: number | null; tail: string };
};

/** Điều AI repo khai trong câu cuối. Chỉ là lời khai, host phải kiểm. */
export type ReproClaim = { verdict?: ReproVerdict; reason: string; command: string; sign: string };

const OUTPUT_TAIL = 2_000;
const OUTPUT_KEEP = 2_000_000;
const RUN_TIMEOUT_MS = 10 * 60 * 1000;
/** Chạy hai lần: test lúc fail lúc pass thì chưa phải bằng chứng. */
const REPRO_RUNS = 2;
const RUNNERS = new Set(["npm", "npx", "pnpm", "yarn", "node", "go", "make"]);
const RUNS_TESTS = /(?:^|[^a-z])(?:test|tests|spec|vitest|jest|playwright)(?:[^a-z]|$)/i;
/** Lệnh gọi sang shell, git, hoặc phát hành thì không phải lệnh chạy test. */
const NOT_A_TEST_WORD = new Set(["sh", "bash", "zsh", "git", "publish", "dlx", "deploy"]);
const NODE_INLINE = /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/;
/** Test fail vì không chạy được, không phải vì lỗi đang tìm. `…_FIRST_FAIL` chỉ là pnpm báo lại rằng lệnh con thoát khác 0. */
const BROKEN_RUN =
  /cannot find (?:module|package)|failed to (?:resolve import|load (?:url|config))|ERR_MODULE_NOT_FOUND|no test(?:s| files?| suite)? found|command not found|transform failed|error TS\d+|\[build failed\]|\[setup failed\]|ERR_PNPM(?!_RECURSIVE_(?:EXEC|RUN)_FIRST_FAIL)|command "[^"]+" not found|missing script/i;
/** Dấu hiệu kiểu này không nói gì về triệu chứng. */
const BROKEN_SIGN = /\bSyntaxError\b|timed out|ENOENT|ECONNREFUSED/i;
const TEST_FILE = /(?:^|\/)(?:__tests__|__mocks__|__fixtures__|tests?|testdata|fixtures|mocks|e2e)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|_test\.go$/;

const field = (answer: string, name: string): string => {
  const found = [...answer.matchAll(new RegExp(`^\\s*${name}\\s*:[ \\t]*(.*)$`, "gim"))].at(-1)?.[1]?.trim() ?? "";
  const bare = found.replace(/^`+|`+$/g, "").trim();
  return /^(?:không|không có|chưa|-)$/i.test(bare) ? "" : bare;
};

export function parseReproClaim(answer: string): ReproClaim {
  const said = field(answer, "kết luận").toLowerCase();
  const verdict: ReproVerdict | undefined = said.startsWith("đã tái hiện")
    ? "reproduced"
    : /không tái hiện được ở đây/.test(said)
      ? "cannot_reproduce_here"
      : said.startsWith("không tái hiện")
        ? "not_reproduced"
        : undefined;
  return { verdict, reason: field(answer, "lý do"), command: field(answer, "lệnh tái hiện"), sign: field(answer, "dấu hiệu") };
}

/**
 * Tách lệnh thành tham số để chạy không qua shell: chỉ nhận một lệnh chạy test, không nối lệnh, không chuyển
 * hướng. Đây không phải sandbox: bản thân test là code AI repo viết và nó đã chạy được từ trước.
 */
export function testCommand(command: string): { ok: true; file: string; args: string[] } | { ok: false; error: string } {
  const words: string[] = [];
  let word = "";
  let open: string | undefined;
  let started = false;
  for (const ch of command.trim()) {
    if (open) {
      if (ch === open) open = undefined;
      else word += ch;
    } else if (ch === "'" || ch === '"') {
      open = ch;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started || word) words.push(word);
      word = "";
      started = false;
    } else if (/[;&|<>`$\\()]/.test(ch)) {
      return { ok: false, error: `lệnh tái hiện chỉ được là một lệnh chạy test, không có '${ch}'` };
    } else word += ch;
  }
  if (open) return { ok: false, error: "lệnh tái hiện thiếu dấu nháy đóng" };
  if (started || word) words.push(word);
  const [file, ...args] = words;
  if (!file) return { ok: false, error: "không có lệnh tái hiện" };
  if (!RUNNERS.has(file)) return { ok: false, error: `lệnh tái hiện phải bắt đầu bằng ${[...RUNNERS].join(", ")}` };
  const bad = args.find((arg) => NOT_A_TEST_WORD.has(arg) || (file === "node" && NODE_INLINE.test(arg)));
  if (bad) return { ok: false, error: `lệnh tái hiện không được có '${bad}'` };
  if (file === "go" ? args[0] !== "test" : !args.some((arg) => RUNS_TESTS.test(arg))) return { ok: false, error: "lệnh tái hiện không phải lệnh chạy test" };
  return { ok: true, file, args };
}

const plain = (text: string) => text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "");
const flat = (text: string) => text.replace(/\s+/g, " ").trim();

/** Dấu hiệu phải nằm trong thông điệp fail, không phải ở dòng tên test: tên test hiện ra dù fail vì lý do gì. */
export function signInFailure(output: string, sign: string): boolean {
  const wanted = flat(sign);
  if (wanted.length < 6) return false;
  const body = plain(output)
    .split("\n")
    .filter((line) => !/^\s*(?:FAIL\b|--- FAIL|=== RUN|[×✗✕✘●❯✓✔]|⎯)/.test(line))
    .join("\n");
  return flat(body).includes(wanted);
}

export type ReproInput = {
  claim: ReproClaim;
  runs: ReproRun[];
  commandError?: string;
  /** File đổi so với nhánh gốc. */
  changed: string[];
  head: string;
};

/** Thuần: lời khai của AI repo + kết quả host chạy → kết luận và cổng. */
export function judgeRepro(input: ReproInput): { repro: Repro; gate: Gate } {
  const { claim, runs } = input;
  const base = {
    command: claim.command,
    sign: claim.sign,
    head: input.head,
    files: input.changed,
    ...(runs.length ? { before: { exitCodes: runs.map((r) => r.exitCode), tail: plain(runs[0]!.output).trim().slice(-OUTPUT_TAIL) } } : {}),
  };
  const done = (verdict: ReproVerdict, ok: boolean, reason: string) => ({
    repro: { ...base, verdict, reason },
    gate: { name: "tái hiện", ok, note: reason },
  });
  if (claim.verdict === undefined) return done("not_reproduced", false, "AI repo không ghi kết luận tái hiện");
  if (claim.verdict !== "reproduced") {
    if (claim.reason === "") return done(claim.verdict, false, "AI repo nói không tái hiện được nhưng không ghi lý do");
    return done(claim.verdict, true, claim.reason);
  }
  const product = input.changed.filter((file) => !TEST_FILE.test(file));
  if (product.length > 0) return done("not_reproduced", false, `đã đổi file không phải test: ${product.slice(0, 5).join(", ")}`);
  if (input.changed.length === 0) return done("not_reproduced", false, "không có test nào được commit");
  if (input.commandError) return done("not_reproduced", false, input.commandError);
  if (claim.sign.length < 6) return done("not_reproduced", false, "không ghi dấu hiệu của triệu chứng trong thông điệp fail");
  if (runs.length === 0) return done("not_reproduced", false, "host chưa chạy được test");
  if (runs.some((r) => r.timedOut)) return done("not_reproduced", false, "test chạy quá giờ");
  const failed = runs.filter((r) => r.exitCode !== 0);
  if (failed.length === 0) return done("not_reproduced", false, "host chạy test thấy pass, chưa tái hiện được lỗi");
  if (failed.length < runs.length) return done("not_reproduced", false, `test chập chờn: fail ${failed.length}/${runs.length} lần host chạy`);
  if (BROKEN_SIGN.test(claim.sign)) return done("not_reproduced", false, "dấu hiệu là lỗi chạy test, không phải triệu chứng");
  const broken = runs.map((r) => BROKEN_RUN.exec(plain(r.output))?.[0]).find((hit) => hit !== undefined);
  if (broken) return done("not_reproduced", false, `test fail vì không chạy được (${broken}), không phải vì lỗi đang tìm`);
  if (!runs.every((r) => signInFailure(r.output, claim.sign))) return done("not_reproduced", false, "test fail nhưng thông điệp không có dấu hiệu của triệu chứng");
  return done("reproduced", true, `host chạy ${runs.length} lần, đều fail đúng dấu hiệu`);
}

/** Sau khi sửa: cùng test đó phải pass, và không bị đổi so với lúc tái hiện. */
export function judgeFixed(repro: Repro, run: ReproRun, changedTests: string[]): { repro: Repro; gates: Gate[] } {
  const after = { exitCode: run.exitCode, tail: plain(run.output).trim().slice(-OUTPUT_TAIL) };
  return {
    repro: { ...repro, after },
    gates: [
      {
        name: "test tái hiện",
        ok: run.exitCode === 0,
        note: run.exitCode === 0 ? "fail trước khi sửa, pass sau khi sửa" : `sau khi sửa vẫn không pass (${run.timedOut ? "quá giờ" : `exit ${run.exitCode}`})`,
      },
      {
        name: "giữ nguyên test",
        ok: changedTests.length === 0,
        note: changedTests.length === 0 ? "test tái hiện không bị đổi khi sửa" : `test tái hiện đã bị đổi khi sửa: ${changedTests.join(", ")}`,
      },
    ],
  };
}

/**
 * Môi trường cho lệnh của repo đích: không đưa token của product-ops vào, không bật chế độ watch hay màu. Biến của
 * tiến trình server (NODE_ENV, NODE_OPTIONS, npm_*, NODE_TEST_CONTEXT) làm test runner chạy khác hoặc bỏ qua test.
 * Hai worker: bot chạy trên máy đang dùng của owner; để vitest mở hết số nhân thì máy hết RAM và test fail chập chờn.
 */
export function testEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const kept = Object.entries(env).filter(([key]) => !/TOKEN|SECRET|PASSWORD|API_KEY|CREDENTIAL|^CLAUDE|^LARK|^npm_|^NODE_(?:ENV|OPTIONS|TEST_CONTEXT)$/i.test(key));
  return { ...Object.fromEntries(kept), CI: "1", NO_COLOR: "1", FORCE_COLOR: "0", VITEST_MAX_WORKERS: "2" };
}

export function runTest(command: { file: string; args: string[] }, cwd: string, timeoutMs = RUN_TIMEOUT_MS): Promise<ReproRun> {
  return new Promise((resolve) => {
    let output = "";
    let timedOut = false;
    // Nhóm tiến trình riêng: quá giờ thì dừng cả worker của test runner, không chỉ lệnh ngoài cùng.
    const child = spawn(command.file, command.args, { cwd, env: testEnv(), detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const collect = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-OUTPUT_KEEP);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        // đã tự dừng
      }
    }, timeoutMs);
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      resolve({ exitCode: null, timedOut, output: error.code === "ENOENT" ? `command not found: ${command.file}` : error.message });
    });
    child.on("close", (exitCode) => {
      clearTimeout(timer);
      resolve({ exitCode, timedOut, output });
    });
  });
}

/** Chạy test tái hiện của AI repo rồi kết luận. Chỉ chạy khi nó khai đã tái hiện. */
export async function verifyRepro(input: { answer: string; cwd: string; changed: string[]; head: string; run?: typeof runTest }): Promise<{ repro: Repro; gate: Gate }> {
  const claim = parseReproClaim(input.answer);
  const command = testCommand(claim.command);
  const runs: ReproRun[] = [];
  // Đổi file sản phẩm hoặc thiếu test thì đã trượt cổng, không cần chạy.
  if (claim.verdict === "reproduced" && command.ok && input.changed.length > 0 && input.changed.every((file) => TEST_FILE.test(file))) {
    for (let i = 0; i < REPRO_RUNS && !runs.at(-1)?.timedOut; i += 1) runs.push(await (input.run ?? runTest)(command, input.cwd));
  }
  return judgeRepro({ claim, runs, commandError: command.ok ? undefined : command.error, changed: input.changed, head: input.head });
}
