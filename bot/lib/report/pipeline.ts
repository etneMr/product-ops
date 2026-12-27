import type { EvidenceItem, PersonalReport } from "../contracts";
import type { IncidentStore } from "../incident-store";
import { codeTraceLines } from "../source-trace/report";
import { draftReport, judgeReport } from "./draft";
import { gateReport } from "./claim-gate";
import { sanitizeOutbound } from "./render";
import type { ReportModel } from "./types";

export type ProduceResult =
  | { status: "ready"; report: PersonalReport; created: boolean }
  | { status: "blocked"; reasons: string[] }
  | { status: "skipped"; reason: string };

/** Tối đa hai góp ý, ngắn để không đẩy phần còn thiếu ra ngoài, và lọc như mọi chữ gửi đi vì gate đã chạy trước đó. */
function remarks(issues: readonly string[]): string[] {
  return issues.map((issue) => sanitizeOutbound(issue).trim()).filter(Boolean).slice(0, 2).map((issue) => `Judge lưu ý: ${issue.length > 160 ? `${issue.slice(0, 159)}…` : issue}`);
}

/**
 * evidence -> draft -> claim gate -> judge (one revision) -> saved report.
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

  let issues: string[] = [];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const body = await draftReport(model, incident, list, issues);
    const gated = gateReport(body, evidence, project);
    if (gated.dropped.length) log(`report ${incidentId}: gate ${gated.dropped.join("; ")}`);
    if (gated.blocks.length) return { status: "blocked", reasons: gated.blocks };
    const verdict = await judgeReport(model, incident, list, gated.body);
    if (verdict.verdict === "block") return { status: "blocked", reasons: verdict.issues.length ? verdict.issues : ["judge chặn"] };
    if (verdict.verdict === "revise") {
      if (attempt === 1) return { status: "blocked", reasons: ["judge vẫn yêu cầu sửa sau một lần viết lại", ...verdict.issues] };
      issues = verdict.issues;
      continue;
    }
    const messages = await store.incidentMessages(incidentId);
    const uniq = (xs: (string | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))];
    const saved = await store.saveReport(
      incidentId,
      {
        investigationVersion: Math.max(1, incident.investigationVersion),
        summary: gated.body.summary,
        facts: gated.body.facts,
        // Judge cho qua nhưng còn góp ý nhỏ: đứng đầu mục để không bị cắt khi gửi.
        missing: [...remarks(verdict.issues), ...gated.body.missing],
        hypotheses: gated.body.hypotheses,
        codeAreas: gated.body.codeAreas,
        codeTrace: codeTraceLines(list),
        nextAction: gated.body.nextAction,
        approvalActions: gated.body.approvalActions,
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
  }
  return { status: "blocked", reasons: ["không đạt sau hai lần viết"] };
}
