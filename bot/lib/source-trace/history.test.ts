import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { formatHistory, inDeploy, latestRelease, parseCommits, ticketCommits, traceRegion, verifyCommits } from "./history";

const base = { GIT_AUTHOR_NAME: "Dev A", GIT_AUTHOR_EMAIL: "a@example.com", GIT_COMMITTER_NAME: "Dev A", GIT_COMMITTER_EMAIL: "a@example.com" };
function commit(repo: string, msg: string, date: string): string {
  execFileSync("git", ["-C", repo, "commit", "-qam", msg], { env: { ...process.env, ...base, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  return execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
}

function fixture() {
  const repo = path.join(realpathSync(mkdtempSync(path.join(tmpdir(), "hist-"))), "r");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  const f = path.join(repo, "close.go");
  writeFileSync(f, "package x\n\nfunc Close(c Conv) error {\n\tif c.Status == 3 {\n\t\treturn ErrClosed\n\t}\n\treturn nil\n}\n");
  execFileSync("git", ["-C", repo, "add", "."]);
  const c1 = commit(repo, "feat: block closed conv (#12)", "2026-10-01T10:00:00Z");
  writeFileSync(f, "package x\n\nfunc Close(c Conv) error {\n    if c.Status == 3 {\n        return ErrClosed\n    }\n    return nil\n}\n");
  const c2 = commit(repo, "chore: reformat", "2026-11-01T10:00:00Z");
  writeFileSync(f, "package x\n\nfunc Close(c Conv) error {\n    if c.Status == 3 {\n        return ErrClosed\n    }\n    log()\n    return nil\n}\n");
  const c3 = commit(repo, "fix: add log !77", "2026-12-10T10:00:00Z");
  return { repo, c1, c2, c3 };
}

test("traceRegion: pickaxe ra commit đưa vào, blame -w bỏ qua commit chỉ format", async () => {
  const { repo, c1 } = fixture();
  const h = await traceRegion(repo, { file: "close.go", line: 5, needle: "ErrClosed", reportedAt: new Date("2026-12-12T00:00:00Z") });
  assert.equal(h.introducedBy?.sha, c1);
  assert.equal(h.introducedBy?.pr, "12");
  assert.equal(h.lastChangedBy?.sha, c1, "blame -w không dừng ở commit reformat");
  assert.equal(h.confidence, "commit-đưa-vào");
  assert.deepEqual(h.windowCommits.map((c) => c.subject), ["fix: add log !77"]);
  assert.equal(h.windowCommits[0]!.pr, "77");
  assert.equal(h.inDeployRef, "unknown");
});

test("traceRegion: chỉ có blame thì ghi nghi vấn; không lộ email", async () => {
  const { repo } = fixture();
  const h = await traceRegion(repo, { file: "close.go", line: 6 });
  assert.equal(h.confidence, "nghi-vấn");
  assert.ok(!JSON.stringify(h).includes("example.com"));
});

test("inDeploy: yes/no/unknown theo deployRef", async () => {
  const { repo, c1, c3 } = fixture();
  execFileSync("git", ["-C", repo, "tag", "release-v1", c1]);
  assert.equal(await inDeploy(repo, c1, "release-v1"), "yes");
  assert.equal(await inDeploy(repo, c3, "release-v1"), "no");
  assert.equal(await inDeploy(repo, c3, undefined), "unknown");
  assert.equal(await inDeploy(repo, c3, "ref-khong-co"), "unknown");
});

test("bản phát hành: tag mới nhất trước lúc báo, bỏ tag lạ; kết quả ghi rõ là suy từ tag", async () => {
  const { repo, c1, c3 } = fixture();
  const tag = (name: string, sha: string, date: string) => execFileSync("git", ["-C", repo, "tag", "-a", "-m", name, name, sha], { env: { ...process.env, ...base, GIT_COMMITTER_DATE: date } });
  assert.equal(await latestRelease(repo), undefined);
  tag("release-v1.0.0", c1, "2026-10-02T00:00:00Z");
  tag("release-v1.1.0", c3, "2026-12-11T00:00:00Z");
  tag("release-v1.4-ai-ops-app", c1, "2026-12-20T00:00:00Z");
  assert.equal((await latestRelease(repo))?.name, "release-v1.1.0");
  assert.equal((await latestRelease(repo, new Date("2026-12-10T12:00:00Z")))?.name, "release-v1.0.0");
  const early = await traceRegion(repo, { file: "close.go", line: 7, reportedAt: new Date("2026-12-10T12:00:00Z") });
  assert.deepEqual([early.lastChangedBy?.sha, early.inDeployRef, early.release?.name], [c3, "no", "release-v1.0.0"]);
  const late = await traceRegion(repo, { file: "close.go", line: 7 });
  assert.equal(late.inDeployRef, "yes");
  assert.match(formatHistory(late), /đã vào bản deploy: yes \(so với release-v1\.1\.0, 2026-12-11; suy từ tag trên máy, chưa chứng minh/);
});

test("parseCommits: bỏ dòng hỏng", () => {
  assert.deepEqual(parseCommits("rác\n\n"), []);
});

test("verifyCommits: hash bịa chỉ gồm chữ hex vẫn bị đánh dấu", async () => {
  const { repo } = fixture();
  const checked = await verifyCommits("commit deadbee và abc1234", repo);
  assert.equal(checked.text, "commit [không thấy commit: deadbee] và [không thấy commit: abc1234]");
  assert.deepEqual(checked.missing, ["deadbee", "abc1234"]);
});

test("ticketCommits: commit nhắc đúng mã, bỏ file test, có bản phát hành đầu tiên và lý do; số dài hơn không khớp", async () => {
  const { repo, c3 } = fixture();
  const tag = (name: string, date: string) => execFileSync("git", ["-C", repo, "tag", "-a", "-m", name, name], { env: { ...process.env, ...base, GIT_COMMITTER_DATE: date } });
  tag("release-v1.0.0", "2026-12-11T00:00:00Z");
  writeFileSync(path.join(repo, "close.go"), "package x // giữ nháp\n");
  writeFileSync(path.join(repo, "close_test.go"), "package x\n");
  execFileSync("git", ["-C", repo, "add", "."]);
  const sha = commit(repo, "fix(chat): keep draft\n\nTrước đây xóa theo thiết kế.\nCloses Meegle 16847317\n\nCo-Authored-By: X <x@example.com>", "2026-12-18T10:00:00Z");
  tag("release-v1.1.0", "2026-12-18T12:00:00Z");
  tag("release-v1.2.0", "2026-12-19T12:00:00Z");
  const [hit, ...rest] = await ticketCommits(repo, "16847317");
  assert.equal(rest.length, 0);
  assert.deepEqual([hit!.commit.sha, hit!.files, hit!.since?.name, hit!.why], [sha, ["close.go"], "release-v1.1.0", "Trước đây xóa theo thiết kế."]);
  assert.deepEqual(await ticketCommits(repo, "1684731"), []);
  assert.deepEqual(await ticketCommits(repo, "--all"), []);
  assert.equal((await traceRegion(repo, { file: "close.go", line: 1 })).since?.name, "release-v1.1.0");
  writeFileSync(path.join(repo, "close.go"), "package x // chưa phát hành\n");
  commit(repo, "fix: later\n\nCloses the popup first. Meegle 16999999", "2026-12-20T10:00:00Z");
  const [unreleased] = await ticketCommits(repo, "16999999");
  assert.deepEqual([unreleased!.since, unreleased!.why], [null, "Closes the popup first. Meegle 16999999"]);
  assert.match(formatHistory(await traceRegion(repo, { file: "close.go", line: 1 })), /Có từ bản: chưa bản phát hành nào/);
  const broken = await traceRegion(repo, { file: "close.go", line: 999 });
  assert.ok(!broken.notes.join(" ").includes(repo), "ghi chú lỗi không lộ đường dẫn trên máy");
  assert.notEqual(sha, c3);
});

test("verifyCommits: mã hội thoại và mã ticket toàn chữ số không bị coi là hash", async () => {
  const { repo } = fixture();
  const text = "conv_id 2130816563169955840, ticket 16810262";
  assert.deepEqual(await verifyCommits(text, repo), { text, missing: [] });
  assert.deepEqual((await verifyCommits("commit abcdef1", repo)).missing, ["abcdef1"]);
});
