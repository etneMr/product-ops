import type { EvidenceItem } from "../contracts";
import { redactSecrets } from "../investigate/redact";
import type { ReportBody } from "./types";

export type GateResult = {
  /** Body with unsupported facts removed and confidence capped. Only use when `blocks` is empty. */
  body: ReportBody;
  /** Things the gate fixed (informational). */
  dropped: string[];
  /** Reasons the report must not be sent. */
  blocks: string[];
};

const USABLE = new Set(["success", "conflict"]);

function strings(body: ReportBody): string[] {
  return [
    body.title, body.summary, body.nextAction,
    ...body.facts.map((f) => f.text), ...body.missing, ...body.hypotheses.map((h) => h.text),
    ...body.codeAreas, ...body.approvalActions,
  ];
}

/**
 * Pure provenance check. Every fact must cite stored evidence that was
 * actually collected (success or conflict). Missing/error evidence cannot
 * support a fact; the fact moves to `missing`. Confidence is capped by how
 * much supported evidence exists. The gate checks provenance, not meaning.
 */
export function gateReport(body: ReportBody, evidence: ReadonlyMap<string, EvidenceItem>, incidentProject: string | undefined): GateResult {
  const dropped: string[] = [];
  const blocks: string[] = [];
  const missing = [...body.missing];
  const facts: ReportBody["facts"] = [];

  for (const fact of body.facts) {
    const valid: string[] = [];
    for (const id of fact.evidenceIds) {
      const item = evidence.get(id);
      if (!item) dropped.push(`evidence ${id} không tồn tại`);
      else if (!USABLE.has(item.status)) dropped.push(`evidence ${id} là ${item.status}, không đỡ được fact`);
      else {
        const scope = item.scope.project;
        if (scope && incidentProject && scope !== incidentProject) blocks.push(`evidence ${id} thuộc project ${scope}, incident là ${incidentProject}`);
        valid.push(id);
      }
    }
    if (valid.length > 0) facts.push({ text: fact.text, evidenceIds: valid });
    else {
      dropped.push(`bỏ fact không có bằng chứng: ${fact.text.slice(0, 80)}`);
      missing.push(`chưa xác minh: ${fact.text}`.slice(0, 300));
    }
  }

  const anySupported = [...evidence.values()].some((e) => USABLE.has(e.status));
  const cap = !anySupported ? 0.3 : facts.length === 0 ? 0.3 : 0.9;
  const hypotheses = body.hypotheses.map((h) => (h.confidence > cap ? { ...h, confidence: cap } : h));
  if (hypotheses.some((h, i) => h.confidence !== body.hypotheses[i]!.confidence)) dropped.push("hạ confidence của hypothesis vì thiếu bằng chứng");

  if (facts.length === 0) blocks.push("không còn fact nào có bằng chứng");
  const next: ReportBody = { ...body, facts, missing, hypotheses };
  if (strings(next).some((t) => redactSecrets(t) !== t)) blocks.push("report còn dòng giống credential");
  return { body: next, dropped, blocks };
}
