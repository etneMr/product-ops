import { mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import path from "node:path";
import { loadChatProjects, projectsForChat } from "../chat-projects";
import { projectResolver } from "../investigate/resolve-project";
import { createAdapters, gitLocator } from "../investigate/adapters";
import { claudeImageDescriber, claudeSourceSearcher, claudeVideoDescriber, larkImageDownloader, larkVideoDownloader, swiftFrameExtractor } from "../investigate/image-reader";
import { combineReaders, createGrafanaReader, createMeegleReader } from "../meegle-reader";
import { planReportModel } from "../report/runtime";
import { loadSourceRepos } from "../source-repos";
import { loadRpcMethods, logQueryPicker } from "../investigate/pick-log-query";
import { loadRepoMap, repoPicker } from "../investigate/pick-repos";
import { planTriageModel } from "../triage";
import { aggregate, compare, type Comparison } from "./compare";
import { extractCases, parseConclusion, type CandidateCase } from "./parse";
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
  const o = { chat: "", only: [] as string[], limit: 0, list: false, noCompare: false, allForwards: false, expectFile: "", state: ".agent-serve/terminal-gate/kv.json", out: ".agent-serve/candidate" };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!;
    if (a === "--chat") o.chat = argv[++i] ?? "";
    else if (a === "--only") o.only = (argv[++i] ?? "").split(",").filter(Boolean);
    else if (a === "--limit") o.limit = Number(argv[++i] ?? 0);
    else if (a === "--list") o.list = true;
    else if (a === "--no-compare") o.noCompare = true;
    else if (a === "--all-forwards") o.allForwards = true;
    else if (a === "--expect-file") o.expectFile = argv[++i] ?? "";
    else if (a === "--state") o.state = argv[++i] ?? o.state;
    else if (a === "--out") o.out = argv[++i] ?? o.out;
    else throw new Error(`đối số không hợp lệ: ${a}`);
  }
  if (!/^oc_[A-Za-z0-9]+$/.test(o.chat)) throw new Error("cần --chat oc_xxx (group candidate)");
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
    // Conclusions kept in a file instead of replies: block i answers the i-th of the latest N forwards (oldest first).
    const blocks = readFileSync(o.expectFile, "utf8").split(/^## .*$/m).slice(1).flatMap((b) => parseConclusion(b) ?? []);
    const forwards = all.filter((m) => m.msg_type === "merge_forward" && m.message_id && !(m.root_id && m.root_id !== m.message_id)).slice(-blocks.length);
    cases = forwards.map((m, i) => {
      const { thread_replies: _r, thread_has_more: _h, thread_replies_error: _e, ...forward } = m;
      return { messageId: m.message_id as string, forward, expected: blocks[i]!, conclusionMessageIds: [] };
    });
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
  const branches = createAdapters({
    source: {
      repoPath: async (p) => byId.get(p)?.path,
      locate: gitLocator,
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
  const rows: { c: CandidateCase; actual: ActualResult; cmp?: Comparison }[] = [];

  for (const [i, c] of cases.entries()) {
    console.log(`\n[${i + 1}/${cases.length}] ${c.messageId} — chạy thật (không đưa kết luận vào)`);
    let actual: ActualResult;
    try {
      actual = await runBlind(c, {
        chatId: o.chat, projects, triage, reportModel, branches, resolveProject, sourceWithoutProject: !!loadRepoMap(),
        repoReady: async (p) => existsSync(path.join(byId.get(p)?.path ?? "/nonexistent", ".git")),
        log: (l) => console.log(`   ${l}`),
      });
    } catch (error) {
      console.log(`   lỗi khi chạy: ${error instanceof Error ? error.message : error}`);
      continue;
    }
    // The result is on disk before the expected conclusion is read for comparison.
    writeFileSync(path.join(dir, `${c.messageId}.actual.json`), JSON.stringify(actual, null, 2));
    console.log(`   kết quả: ${actual.mode}, project ${actual.project ?? "?"}, bằng chứng ${actual.evidence.map((e) => `${e.type}:${e.status}`).join(" ") || "-"}, báo cáo ${actual.report ? "có" : "không"}`);
    if (actual.report) console.log(`   tóm tắt: ${preview(actual.report.summary, 200)}`);
    const row: { c: CandidateCase; actual: ActualResult; cmp?: Comparison } = { c, actual };
    if (!o.noCompare && c.expected.conclusion) {
      try {
        row.cmp = await compare(c.expected, actual, { model: reportModel, repoNames: [actual.project ? byId.get(actual.project)?.name ?? actual.project : "", ...actual.evidence.filter((e) => e.source.startsWith("repo:")).map((e) => e.source.slice(5))].filter(Boolean) });
        writeFileSync(path.join(dir, `${c.messageId}.compare.json`), JSON.stringify({ expected: c.expected, ...row.cmp }, null, 2));
        console.log(`   so với kết luận: ${JSON.stringify(row.cmp.marks)}; thiếu nhánh: ${row.cmp.missingBranches.join(",") || "-"}\n   lệch: ${preview(row.cmp.deviation, 220)}`);
      } catch (error) {
        console.log(`   không so được: ${error instanceof Error ? error.message : error}`);
      }
    }
    rows.push(row);
  }

  const cmps = rows.flatMap((r) => (r.cmp ? [r.cmp] : []));
  const agg = aggregate(cmps);
  const lines = [
    `# Candidate run ${stamp}`, "", `Nhóm ${o.chat}: ${rows.length}/${cases.length} case chạy xong, ${cmps.length} đã so.`, "",
    "| Mục | Đúng | Một phần | Sai | Đã chấm |", "| --- | --- | --- | --- | --- |",
    ...Object.entries(agg.byField).map(([k, v]) => `| ${k} | ${v.right} | ${v.partial} | ${v.wrong} | ${v.graded} |`),
    "", `Nhánh evidence còn thiếu so với \`Cách tìm\` của owner: ${JSON.stringify(agg.missingBranches)}`, "",
    ...rows.flatMap((r) => [`## ${r.c.messageId}`, `Kỳ vọng: ${preview(r.c.expected.conclusion, 300)}`, `Lệch: ${r.cmp?.deviation ?? "(chưa so)"}`, ""]),
  ];
  writeFileSync(path.join(dir, "summary.md"), lines.join("\n"));
  appendFileSync(path.join(o.out, "history.jsonl"), `${JSON.stringify({ stamp, chat: o.chat, ...agg })}\n`);
  console.log(`\n${lines.slice(0, 12 + Object.keys(agg.byField).length).join("\n")}\nChi tiết: ${dir}`);
  return 0;
}
