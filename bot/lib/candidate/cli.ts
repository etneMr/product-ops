import { mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import path from "node:path";
import { loadChatProjects, projectsForChat } from "../chat-projects";
import { claudeLimitSeen } from "../claude-limit";
import { projectResolver } from "../investigate/resolve-project";
import { createAdapters, gitLocator } from "../investigate/adapters";
import { prdProjectKey, prdServiceFromEnv } from "../prd-service";
import { pinRepo } from "../source-trace/pin";
import { claudeImageDescriber, claudeSourceSearcher, claudeVideoDescriber, larkImageDownloader, larkVideoDownloader, swiftFrameExtractor } from "../investigate/image-reader";
import { combineReaders, createGrafanaReader, createMeegleReader } from "../meegle-reader";
import { planReportModel } from "../report/runtime";
import { loadSourceRepos } from "../source-repos";
import { loadRpcMethods, logQueryPicker } from "../investigate/pick-log-query";
import { loadRepoMap, repoPicker } from "../investigate/pick-repos";
import { planTriageModel } from "../triage";
import { aggregate, compare, noisyFields, type Comparison } from "./compare";
import { bindExpectations, extractCases, type CandidateCase } from "./parse";
import { readChat } from "./read";
import { runBlind, type ActualResult } from "./run";

type Catalog = { id: string; name: string; path: string; keywords: string[] };

function loadCatalog(stateFile: string): Catalog[] {
  const state = JSON.parse(readFileSync(stateFile, "utf8")) as Record<string, { value?: { projects?: Partial<Catalog>[] } }>;
  return (state["projects/catalog"]?.value?.projects ?? []).flatMap((p) =>
    typeof p.id === "string" && typeof p.path === "string" ? [{ id: p.id, name: p.name ?? p.id, path: p.path, keywords: [p.name ?? "", ...(p.keywords ?? [])].filter(Boolean) }] : [],
  );
}

function parseArgs(argv: string[]) {
  const o = { chat: "", only: [] as string[], limit: 0, list: false, noCompare: false, allForwards: false, expectFile: "", repeat: 1, jobs: 3, state: ".agent-serve/terminal-gate/kv.json", out: ".agent-serve/candidate" };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!;
    if (a === "--chat") o.chat = argv[++i] ?? "";
    else if (a === "--only") o.only = (argv[++i] ?? "").split(",").filter(Boolean);
    else if (a === "--limit") o.limit = Number(argv[++i] ?? 0);
    else if (a === "--repeat") o.repeat = Number(argv[++i] ?? 1);
    else if (a === "--jobs") o.jobs = Number(argv[++i] ?? 3);
    else if (a === "--list") o.list = true;
    else if (a === "--no-compare") o.noCompare = true;
    else if (a === "--all-forwards") o.allForwards = true;
    else if (a === "--expect-file") o.expectFile = argv[++i] ?? "";
    else if (a === "--state") o.state = argv[++i] ?? o.state;
    else if (a === "--out") o.out = argv[++i] ?? o.out;
    else throw new Error(`đối số không hợp lệ: ${a}`);
  }
  if (!/^oc_[A-Za-z0-9]+$/.test(o.chat)) throw new Error("cần --chat oc_xxx (group candidate)");
  for (const [name, n, max] of [["--repeat", o.repeat, 10], ["--jobs", o.jobs, 6]] as const) {
    if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`${name} phải là số từ 1 đến ${max}`);
  }
  return o;
}

const preview = (t: string, n = 90) => t.replace(/\s+/g, " ").slice(0, n);

export async function runCandidateCli(argv: string[]): Promise<number> {
  const o = parseArgs(argv);
  const all = await readChat(o.chat);
  let cases = extractCases(all);
  if (o.allForwards) {
    // Forwards without a conclusion yet: run them for real, nothing to compare against.
    const have = new Set(cases.map((c) => c.messageId));
    for (const m of all) {
      if (m.msg_type !== "merge_forward" || !m.message_id || have.has(m.message_id) || (m.root_id && m.root_id !== m.message_id)) continue;
      const { thread_replies: _r, thread_has_more: _h, thread_replies_error: _e, ...forward } = m;
      cases.push({ messageId: m.message_id, forward, expected: { conclusion: "", repo: [] }, conclusionMessageIds: [] });
    }
  }
  if (o.expectFile) {
    // Conclusions kept in a file instead of replies; `## om_xxx` headings bind by id.
    cases = bindExpectations(readFileSync(o.expectFile, "utf8"), all);
  }
  if (o.only.length) cases = cases.filter((c) => o.only.includes(c.messageId));
  if (o.limit > 0) cases = cases.slice(0, o.limit);
  console.log(`${all.length} tin trong nhóm, ${cases.length} case có kết luận.`);
  if (o.list) {
    for (const c of cases) console.log(`${c.messageId}  [${c.expected.type ?? "?"}]  ${preview(c.expected.conclusion)}`);
    return 0;
  }
  if (cases.length === 0) return 0;

  const triage = planTriageModel(120_000);
  const reportModel = planReportModel(240_000);
  if (!triage || !reportModel) throw new Error("thiếu model triage/report (bot/subagents/classify/model.dev.local.json)");
  const catalog = loadCatalog(o.state);
  const byId = new Map(catalog.map((p) => [p.id, p]));
  const projects = projectsForChat(catalog.map((p) => ({ id: p.id, name: p.name, keywords: p.keywords })), o.chat);
  const hints = new Map<string, string>();
  for (const list of Object.values(loadChatProjects())) for (const e of list) if (e.hint) hints.set(e.project.toLowerCase(), e.hint);
  const resolveProject = projectResolver(triage, async () => catalog.map((p) => ({ id: p.id, name: p.name, keywords: p.keywords, ...(hints.get(p.name.toLowerCase()) ?? hints.get(p.id.toLowerCase()) ? { hint: hints.get(p.name.toLowerCase()) ?? hints.get(p.id.toLowerCase()) } : {}) })));
  const prd = prdServiceFromEnv();
  const branches = createAdapters({
    ...(prd ? { prd: { loadRows: async () => [], projectName: async (p: string) => byId.get(p)?.name, service: prd } } : {}),
    source: {
      repoPath: async (p) => byId.get(p)?.path,
      locate: gitLocator,
      pin: (r) => pinRepo(r),
      repoByName: async (id) => loadRepoMap()?.repos.find((r) => r.id === id),
      search: claudeSourceSearcher(),
      extraRepos: async () => loadSourceRepos(),
      pickRepos: repoPicker(triage),
      projectName: async (p) => byId.get(p)?.name,
    },
    pickLogQuery: logQueryPicker(triage, loadRpcMethods()),
    mcp: combineReaders(createMeegleReader(process.env.MEEGLE_MCP_TOKEN), createGrafanaReader(process.env.BIFROST_API_KEY)),
    image: { download: larkImageDownloader(), describe: claudeImageDescriber(), video: { download: larkVideoDownloader(), frames: swiftFrameExtractor(), describe: claudeVideoDescriber() } },
  });

  const stamp = new Date().toISOString().replaceAll(":", "-");
  const dir = path.join(o.out, stamp);
  mkdirSync(dir, { recursive: true });
  type Row = { c: CandidateCase; attempt: number; actual: ActualResult; cmp?: Comparison };
  const tasks = cases.flatMap((c) => Array.from({ length: o.repeat }, (_, k) => ({ c, attempt: k + 1 })));
  const done: (Row | undefined)[] = tasks.map(() => undefined);

  const runOne = async ({ c, attempt }: (typeof tasks)[number]): Promise<Row | undefined> => {
    const tag = `${c.messageId.slice(-14)}${o.repeat > 1 ? ` lần ${attempt}` : ""}`;
    const say = (line: string) => console.log(`[${tag}] ${line}`);
    const file = (kind: string) => path.join(dir, `${c.messageId}${attempt > 1 ? `.r${attempt}` : ""}.${kind}.json`);
    say("chạy thật (không đưa kết luận vào)");
    let actual: ActualResult;
    try {
      actual = await runBlind(c, {
        chatId: o.chat, projects, triage, reportModel, branches, resolveProject, sourceWithoutProject: !!loadRepoMap(),
        prdMapped: async (p) => prd !== undefined && prdProjectKey(byId.get(p)?.name ?? "") !== undefined,
        repoReady: async (p) => existsSync(path.join(byId.get(p)?.path ?? "/nonexistent", ".git")),
        log: say,
      });
    } catch (error) {
      say(`lỗi khi chạy: ${error instanceof Error ? error.message : error}`);
      return undefined;
    }
    if (claudeLimitSeen()) {
      say("bỏ lượt này: gói Claude hết hạn mức giữa chừng");
      return undefined;
    }
    // The result is on disk before the expected conclusion is read for comparison.
    writeFileSync(file("actual"), JSON.stringify(actual, null, 2));
    say(`kết quả: ${actual.mode}, project ${actual.project ?? "?"}, bằng chứng ${actual.evidence.map((e) => `${e.type}:${e.status}`).join(" ") || "-"}, báo cáo ${actual.report ? "có" : "không"}`);
    if (actual.report) say(`tóm tắt: ${preview(actual.report.summary, 200)}`);
    const row: Row = { c, attempt, actual };
    if (o.noCompare || !c.expected.conclusion) return row;
    try {
      row.cmp = await compare(c.expected, actual, { model: reportModel, repoNames: [actual.project ? byId.get(actual.project)?.name ?? actual.project : "", ...actual.evidence.filter((e) => e.source.startsWith("repo:")).map((e) => e.source.slice(5))].filter(Boolean) });
      writeFileSync(file("compare"), JSON.stringify({ expected: c.expected, ...row.cmp }, null, 2));
      say(`so với kết luận: ${JSON.stringify(row.cmp.marks)}; thiếu nhánh: ${row.cmp.missingBranches.join(",") || "-"}; lệch: ${preview(row.cmp.deviation, 220)}`);
    } catch (error) {
      say(`không so được: ${error instanceof Error ? error.message : error}`);
    }
    return row;
  };
  // Mỗi case có store riêng; truy vấn Grafana vẫn đi lần lượt qua cổng chung của tiến trình.
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < tasks.length && !claudeLimitSeen(); i = next++) done[i] = await runOne(tasks[i]!);
  };
  await Promise.all(Array.from({ length: Math.min(o.jobs, tasks.length) }, worker));
  const rows = done.filter((r): r is Row => r !== undefined);
  const noisy = noisyFields(rows.flatMap((r) => (r.cmp ? [{ id: r.c.messageId, cmp: r.cmp }] : [])));

  const cmps = rows.flatMap((r) => (r.cmp ? [r.cmp] : []));
  const agg = aggregate(cmps);
  const limit = claudeLimitSeen();
  const lines = [
    `# Candidate run ${stamp}`, "", `Nhóm ${o.chat}: ${cases.length} case × ${o.repeat} lần, ${rows.length}/${tasks.length} lượt chạy xong, ${cmps.length} đã so.`, "",
    ...(limit ? [`**Dừng giữa chừng, không ghi vào history.** ${limit}`, ""] : []),
    "| Mục | Đúng | Một phần | Sai | Đã chấm |", "| --- | --- | --- | --- | --- |",
    ...Object.entries(agg.byField).map(([k, v]) => `| ${k} | ${v.right} | ${v.partial} | ${v.wrong} | ${v.graded} |`),
    "", `Nhánh evidence còn thiếu so với \`Cách tìm\` của owner: ${JSON.stringify(agg.missingBranches)}`, "",
    ...(o.repeat > 1 ? [`Điểm đổi giữa các lần chạy (nhiễu): ${noisy.length === 0 ? "không có" : ""}`, ...noisy.map((n) => `- ${n.id} · ${n.field}: ${n.marks.join(", ")}`), ""] : []),
    ...rows.flatMap((r) => [`## ${r.c.messageId}${o.repeat > 1 ? ` (lần ${r.attempt})` : ""}`, `Kỳ vọng: ${preview(r.c.expected.conclusion, 300)}`, `Lệch: ${r.cmp?.deviation ?? "(chưa so)"}`, ""]),
  ];
  writeFileSync(path.join(dir, "summary.md"), lines.join("\n"));
  if (!limit) appendFileSync(path.join(o.out, "history.jsonl"), `${JSON.stringify({ stamp, chat: o.chat, repeat: o.repeat, noisy: noisy.length, ...agg })}\n`);
  console.log(`\n${lines.slice(0, (limit ? 14 : 12) + Object.keys(agg.byField).length).join("\n")}\nChi tiết: ${dir}`);
  return limit ? 1 : 0;
}
