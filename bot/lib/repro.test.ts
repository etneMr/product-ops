import assert from "node:assert/strict";
import test from "node:test";
import { judgeFixed, judgeRepro, parseReproClaim, runTest, signInFailure, testCommand, testEnv, type ReproRun } from "./repro";

const ANSWER = [
  "trạng thái: xong",
  "kết luận: đã tái hiện",
  "lý do: store giữ trạng thái cũ sau khi đổi site",
  "lệnh tái hiện: `pnpm --filter workbench exec vitest run src/a.test.ts`",
  "dấu hiệu: `expected 'locked' to be 'ready'`",
].join("\n");
const FAIL = " ❯ src/a.test.ts (1 test | 1 failed)\n FAIL  src/a.test.ts > draft survives\nAssertionError: \u001b[31mexpected 'locked' to be 'ready'\u001b[39m\n";
const run = (output: string, exitCode: number | null = 1, timedOut = false): ReproRun => ({ output, exitCode, timedOut });
const judge = (over: Partial<Parameters<typeof judgeRepro>[0]> = {}) =>
  judgeRepro({ claim: parseReproClaim(ANSWER), runs: [run(FAIL), run(FAIL)], changed: ["apps/workbench/src/a.test.ts"], head: "abc1234", ...over });

test("đọc lời khai của AI repo; 'không tái hiện được ở đây' khác 'không tái hiện'", () => {
  assert.deepEqual(parseReproClaim(ANSWER), {
    verdict: "reproduced",
    reason: "store giữ trạng thái cũ sau khi đổi site",
    command: "pnpm --filter workbench exec vitest run src/a.test.ts",
    sign: "expected 'locked' to be 'ready'",
  });
  assert.equal(parseReproClaim("kết luận: không tái hiện được ở đây").verdict, "cannot_reproduce_here");
  assert.equal(parseReproClaim("kết luận: không tái hiện\nlệnh tái hiện: không").verdict, "not_reproduced");
  assert.equal(parseReproClaim("mọi thứ ổn").verdict, undefined);
});

test("chỉ nhận một lệnh chạy test, không shell", () => {
  assert.deepEqual(testCommand(`pnpm --filter web exec vitest run "src/a b.test.ts" -t 'giữ nháp'`), {
    ok: true, file: "pnpm", args: ["--filter", "web", "exec", "vitest", "run", "src/a b.test.ts", "-t", "giữ nháp"],
  });
  for (const good of ["go test ./internal/... -run TestX", "npx vitest run a", "make test-unit", "node --test a.test.js", "pnpm test -- a"]) assert.equal(testCommand(good).ok, true, good);
  for (const bad of [
    "", "pnpm test && git push", "pnpm test; rm -rf x", "pnpm test > out", "pnpm test $(whoami)", "git push", "rm -rf test", "CI=1 pnpm test",
    "node -e 'test()'", "node --eval=test", "pnpm exec sh test.sh", "npm publish --tag test", "go run ./test", "pnpm install", "pnpm test 'a",
  ]) assert.equal(testCommand(bad).ok, false, bad);
});

test("dấu hiệu phải ở thông điệp fail, không phải ở tên test", () => {
  assert.equal(signInFailure(FAIL, "expected 'locked' to be 'ready'"), true);
  assert.equal(signInFailure(FAIL, "draft survives"), false);
  assert.equal(signInFailure(FAIL, "abc"), false);
});

test("đã tái hiện chỉ khi host thấy fail đúng dấu hiệu ở mọi lần chạy và chỉ có file test đổi", () => {
  const ok = judge();
  assert.equal(ok.repro.verdict, "reproduced");
  assert.equal(ok.gate.ok, true);
  assert.deepEqual(ok.repro.before?.exitCodes, [1, 1]);

  const rejected: [string, ReturnType<typeof judge>, RegExp][] = [
    ["test pass", judge({ runs: [run("ok", 0), run("ok", 0)] }), /thấy pass/],
    ["chập chờn", judge({ runs: [run(FAIL), run("ok", 0)] }), /chập chờn/],
    ["fail vì import", judge({ runs: [run(`${FAIL}Error: Cannot find module './x'`), run(FAIL)] }), /không chạy được/],
    ["fail vì chuyện khác", judge({ runs: [run("AssertionError: expected 1 to be 2"), run("AssertionError: expected 1 to be 2")] }), /không có dấu hiệu/],
    ["quá giờ", judge({ runs: [run("", null, true)] }), /quá giờ/],
    ["chưa chạy", judge({ runs: [] }), /chưa chạy/],
    ["sửa cả code", judge({ changed: ["src/a.test.ts", "src/store.ts"] }), /src\/store\.ts/],
    ["không commit test", judge({ changed: [] }), /không có test/],
    ["dấu hiệu là lỗi môi trường", judge({ claim: { ...parseReproClaim(ANSWER), sign: "Test timed out in 5000ms" } }), /không phải triệu chứng/],
  ];
  for (const [name, got, why] of rejected) {
    assert.equal(got.repro.verdict, "not_reproduced", name);
    assert.equal(got.gate.ok, false, name);
    assert.match(got.gate.note, why, name);
  }
});

test("pnpm báo lại mã thoát của test fail không phải là lỗi môi trường; thiếu lệnh thì có", () => {
  const wrapped = `${FAIL}\n/repo/apps/workbench:\n ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL  Command failed with exit code 1: vitest run src/a.test.ts`;
  assert.equal(judge({ runs: [run(wrapped), run(wrapped)] }).repro.verdict, "reproduced");
  for (const broken of [
    `${FAIL}\n ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL  Command "vitest" not found`,
    `${FAIL}\n ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND  No package.json was found`,
  ]) {
    assert.equal(judge({ runs: [run(broken), run(broken)] }).repro.verdict, "not_reproduced", broken);
  }
});

test("không tái hiện được ở đây là kết quả hợp lệ khi có lý do", () => {
  const claim = { verdict: "cannot_reproduce_here" as const, reason: "cần backend thật", command: "", sign: "" };
  const got = judge({ claim, runs: [], changed: [] });
  assert.equal(got.gate.ok, true);
  assert.equal(got.repro.verdict, "cannot_reproduce_here");
  assert.equal(judge({ claim: { ...claim, reason: "" }, runs: [], changed: [] }).gate.ok, false);
});

test("đã sửa chỉ khi cùng test đó pass và không bị đổi", () => {
  const { repro } = judge();
  assert.deepEqual(judgeFixed(repro, run("ok", 0), []).gates.map((g) => g.ok), [true, true]);
  assert.deepEqual(judgeFixed(repro, run(FAIL), []).gates.map((g) => g.ok), [false, true]);
  assert.deepEqual(judgeFixed(repro, run("ok", 0), ["src/a.test.ts"]).gates.map((g) => g.ok), [true, false]);
});

test("test của repo đích không nhận token và biến tiến trình của product-ops", () => {
  const env = testEnv({ PATH: "/bin", PRD_TOKEN: "x", LARK_OWNER_OPEN_ID: "ou", BIFROST_API_KEY: "y", CLAUDE_CONFIG_DIR: "z", NODE_ENV: "production", NODE_TEST_CONTEXT: "child-v8", npm_config_x: "1" });
  assert.deepEqual(env, { PATH: "/bin", CI: "1", NO_COLOR: "1", FORCE_COLOR: "0", VITEST_MAX_WORKERS: "2" });
});

test("runTest: lấy mã thoát, báo thiếu lệnh, và dừng cả tiến trình con khi quá giờ", async () => {
  assert.equal((await runTest({ file: "node", args: ["-e", "process.exit(3)"] }, process.cwd())).exitCode, 3);
  assert.match((await runTest({ file: "khong-co-lenh-nay", args: [] }, process.cwd())).output, /command not found/);
  const nested = "const c=require('child_process').spawn('sleep',['30'],{stdio:'inherit'});console.log(c.pid);setInterval(()=>{},1000)";
  const slow = await runTest({ file: "node", args: ["-e", nested] }, process.cwd(), 700);
  assert.equal(slow.timedOut, true);
  await new Promise((done) => setTimeout(done, 100));
  assert.throws(() => process.kill(Number(slow.output.trim()), 0), "tiến trình con phải dừng theo");
});
