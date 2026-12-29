import type { EvidenceItem, PersonalReport } from "../contracts";
import type { IncidentStore } from "../incident-store";
import { codeTraceLines } from "../source-trace/report";
import { draftReport, judgeReport } from "./draft";
import { gateReport } from "./claim-gate";
import { sanitizeOutbound } from "./render";
import type { JudgeVerdict, ReportBody, ReportModel } from "./types";

export type ProduceResult =
  | { status: "ready"; report: PersonalReport; created: boolean }
  | { status: "blocked"; reasons: string[] }
  | { status: "skipped"; reason: string };

/** Tối đa hai góp ý, ngắn để không đẩy phần còn thiếu ra ngoài, và lọc như mọi chữ gửi đi vì gate đã chạy trước đó. */
function remarks(issues: readonly string[]): string[] {
  return issues.map((issue) => sanitizeOutbound(issue).trim()).filter(Boolean).slice(0, 2).map((issue) => `Judge lưu ý: ${issue.length > 160 ? `${issue.slice(0, 159)}…` : issue}`);
}

/** Why something was cut. Kept short, and filtered like everything that leaves the machine. */
function cutNoteOf(issues: readonly string[]): string {
  const reasons = [...new Set(issues)].map((issue) => sanitizeOutbound(issue).trim()).filter(Boolean).slice(0, 2);
  return `Kiểm duyệt đã bỏ một phần báo cáo${reasons.length ? `, lý do: ${reasons.join(" | ")}` : ""}`;
}

const LISTS = ["facts", "missing", "hypotheses", "codeAreas", "approvalActions"] as const;
export const REMOVED_SUMMARY = "(Đã bỏ phần tóm tắt vì kiểm duyệt bắt lỗi. Xem bằng chứng bên dưới và tin gốc.)";

/** The body without the places the judge named; undefined when it named none that exist. */
export function withoutFlagged(body: ReportBody, remove: readonly string[]): ReportBody | undefined {
  const next: ReportBody = { ...body };
  let hit = 0;
  if (remove.includes("title")) (next.title = ""), (hit += 1);
  if (remove.includes("outcome")) hit += 1;
  if (remove.includes("summary")) (next.summary = REMOVED_SUMMARY), (hit += 1);
  if (remove.includes("nextAction")) (next.nextAction = ""), (hit += 1);
  const drop = <T>(name: (typeof LISTS)[number], items: T[]): T[] => {
    const kept = items.filter((_, i) => !remove.includes(`${name}[${i}]`));
    hit += items.length - kept.length;
    return kept;
  };
  next.facts = drop("facts", body.facts);
  next.missing = drop("missing", body.missing);
  next.hypotheses = drop("hypotheses", body.hypotheses);
  next.codeAreas = drop("codeAreas", body.codeAreas);
  next.approvalActions = drop("approvalActions", body.approvalActions);
  // A conclusion that lost its headline claim is no longer a conclusion.
  if (["title", "outcome", "summary"].some((p) => remove.includes(p)) || next.hypotheses.length < body.hypotheses.length) next.outcome = "need_data";
  return hit > 0 ? next : undefined;
}

/** How many times flagged claims may be cut before giving up. Each cut is judged again. */
const MAX_CUTS = 2;

/**
 * evidence -> draft -> claim gate -> judge (one revision) -> saved report.
 * Still flagged after the rewrite: the named claims are cut and the rest is
 * judged again, so one bad sentence does not hide the bug from the owner.
 * The report is saved only after both gates pass. Reads and writes the
 * store; sends nothing.
 */
export async function produceReport(incidentId: string, deps: { store: IncidentStore; model: ReportModel | undefined; log?: (l: string) => void }): Promise<ProduceResult> {
  const { store, model } = deps;
  const log = deps.log ?? (() => undefined);
  const incident = await store.getIncident(incidentId);
  if (!incident) return { status: "skipped", reason: "unknown incident" };
  if (incident.state !== "reported") return { status: "skipped", reason: `incident is ${incident.state}` };
  if (incident.reportVersion > 0) {
    const existing = await store.getReport(incidentId, incident.reportVersion);
    if (existing && existing.investigationVersion === incident.investigationVersion) return { status: "ready", report: existing, created: false };
  }
  if (!model) return { status: "skipped", reason: "chưa có model cho report" };

  const evidence = new Map<string, EvidenceItem>();
  for (const id of incident.evidenceIds) {
    const item = await store.getEvidence(id);
    if (item) evidence.set(id, item);
  }
  const list = [...evidence.values()];
  const project = incident.project.status === "resolved" ? incident.project.project : undefined;

  const save = async (body: ReportBody, notes: string[], cutNote?: string): Promise<ProduceResult> => {
    const messages = await store.incidentMessages(incidentId);
    const uniq = (xs: (string | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))];
    const saved = await store.saveReport(
      incidentId,
      {
        investigationVersion: Math.max(1, incident.investigationVersion),
        ...(body.title ? { title: body.title } : {}),
        outcome: body.outcome,
        summary: body.summary,
        facts: body.facts,
        ...(cutNote ? { cutNote } : {}),
        ...(notes.length ? { notes } : {}),
        missing: body.missing,
        hypotheses: body.hypotheses,
        codeAreas: body.codeAreas,
        codeTrace: codeTraceLines(list),
        nextAction: body.nextAction,
        approvalActions: body.approvalActions,
        refs: {
          chatIds: uniq(messages.map((m) => m.chatId)),
          threadIds: uniq(messages.map((m) => m.threadId)),
          rootMessageIds: uniq(messages.map((m) => m.rootMessageId)),
          messageIds: uniq(messages.map((m) => m.messageId)),
        },
      },
      incident.stateVersion,
    );
    return { status: "ready", report: saved.report, created: saved.created };
  };

  /** Second "revise": cut what the judge named, then let the judge read the shorter report. */
  const cutAndSave = async (first: ReportBody, flagged: JudgeVerdict): Promise<ProduceResult> => {
    const reasons = [...flagged.issues];
    let body = first;
    let verdict = flagged;
    for (let cut = 0; cut < MAX_CUTS; cut += 1) {
      const shorter = withoutFlagged(body, verdict.remove);
      if (!shorter) break;
      const gated = gateReport(shorter, evidence, project);
      if (gated.blocks.length) return { status: "blocked", reasons: [...gated.blocks, ...reasons] };
      log(`report ${incidentId}: bỏ ${verdict.remove.join(", ")} rồi kiểm lại`);
      body = gated.body;
      verdict = await judgeReport(model, incident, list, body);
      if (verdict.verdict === "pass") return save(body, remarks(verdict.issues), cutNoteOf(reasons));
      if (verdict.verdict === "block") return { status: "blocked", reasons: verdict.issues.length ? verdict.issues : ["judge chặn"] };
      reasons.push(...verdict.issues);
    }
    return { status: "blocked", reasons: ["judge vẫn yêu cầu sửa sau một lần viết lại", ...reasons] };
  };

  let issues: string[] = [];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const body = await draftReport(model, incident, list, issues);
    const gated = gateReport(body, evidence, project);
    if (gated.dropped.length) log(`report ${incidentId}: gate ${gated.dropped.join("; ")}`);
    if (gated.blocks.length) return { status: "blocked", reasons: gated.blocks };
    const verdict = await judgeReport(model, incident, list, gated.body);
    if (verdict.verdict === "block") return { status: "blocked", reasons: verdict.issues.length ? verdict.issues : ["judge chặn"] };
    if (verdict.verdict === "revise") {
      if (attempt === 1) return cutAndSave(gated.body, verdict);
      issues = verdict.issues;
      continue;
    }
    return save(gated.body, remarks(verdict.issues));
  }
  return { status: "blocked", reasons: ["không đạt sau hai lần viết"] };
}
