// npm run bench -- trace [repo-id ...] [--limit N] [--rev main]
// Hai lượt mỗi repo: "message" (mốc chỉ từ message commit) và "message+literal" (thêm chuỗi trong dòng bị fix xóa; cận trên).
// Benchmark truy vết trên lịch sử git của chính repo (xem bot/lib/source-trace/bench.ts). Không gọi model, không đổi repo.
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const args = process.argv.slice(3);
const ids = [];
let limit = 20;
let rev = "main";
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "--limit") limit = Number(args[++i]);
  else if (args[i] === "--rev") rev = args[++i];
  else ids.push(args[i]);
}
if (!Number.isInteger(limit) || limit < 1) { console.error("--limit phải là số nguyên dương"); process.exit(2); }

const { tsImport } = await import("tsx/esm/api");
const { loadRepoMap } = await tsImport("../bot/lib/investigate/pick-repos.ts", import.meta.url);
const { benchRepo, summarize, formatSummary } = await tsImport("../bot/lib/source-trace/bench.ts", import.meta.url);
const { resolveRef } = await tsImport("../bot/lib/source-trace/pin.ts", import.meta.url);

const map = loadRepoMap();
if (!map) { console.error("không đọc được repo-map.json"); process.exit(1); }
const repos = (ids.length ? ids : ["cs-chat-rpc"]).map((id) => {
  const r = map.repos.find((x) => x.id === id);
  if (!r) { console.error(`repo không có trong repo-map: ${id}`); process.exit(2); }
  return r;
});

const history = new URL("../cases/trace-bench/history.ndjson", import.meta.url).pathname;
mkdirSync(dirname(history), { recursive: true });
for (const repo of repos) {
  const ref = await resolveRef(repo.path, [rev]).catch(() => undefined);
  if (!ref) { console.error(`${repo.id}: không có ref ${rev}`); continue; }
  for (const mode of ["message", "message+literal"]) {
    const cases = await benchRepo(repo.path, { limit, rev, mode, log: (l) => console.error(l) });
    const summary = summarize(cases);
    console.log(formatSummary(repo.id, summary, mode));
    for (const c of cases) console.log(`  ${c.sha7} ${c.top1 ? "top1" : c.hitFile ? "hit " : c.hits ? "miss" : c.needles ? "none" : "n/a "} ${c.introduced.padEnd(6)} ${c.subject}`);
    appendFileSync(history, `${JSON.stringify({ at: new Date().toISOString(), repo: repo.id, ref: `${ref.name}@${ref.sha.slice(0, 7)}`, mode, limit, summary, cases })}\n`);
  }
}
console.log(`\nLịch sử số liệu: cases/trace-bench/history.ndjson`);
