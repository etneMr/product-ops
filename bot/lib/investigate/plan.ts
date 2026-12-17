import type { Incident, IncomingMessage } from "../contracts";
import type { BranchId } from "./branch";
import { identifiers, isSpecificId, reportedCid, reportedTimes } from "./grafana-query";

/** Facts the host knows; none of them comes from a model. */
export type PlanInput = {
  incident: Incident;
  messages: readonly IncomingMessage[];
  /** The resolved project has a saved PRD mapping. */
  prdMapped: boolean;
  /** The resolved project resolves to exactly one repository checkout that exists on this machine. */
  sourceReady: boolean;
};

export type PlannedBranch = { branch: BranchId; reason: string };

export const MEEGLE_LINK = /(?:project\.larksuite\.com|meegle\.com)\/[\w-]+\/(?:story|issue|bug|workitem)\/detail\/\d+/i;
const LOG_URL = /https?:\/\/[^\s]*(?:grafana|loki|tempo|kibana|sentry|datadog)[^\s]*/i;
const STACK_FRAME = /^\s*at\s+[\w.$<>]+\s*\(|^\s*File ".+", line \d+|\bTraceback \(most recent call last\)/m;
const LOG_LINES = /^\s*\[?\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}[^\n]*\b(?:ERROR|WARN|FATAL|Exception)\b/m;

function text(messages: readonly IncomingMessage[]): string {
  return messages.filter((m) => !m.deleted).map((m) => m.content).join("\n");
}

/** Pure. Picks branches that the data in hand can justify, in run order. */
export function planBranches(input: PlanInput): PlannedBranch[] {
  const body = text(input.messages);
  const out: PlannedBranch[] = [{ branch: "lark", reason: "thread context is always collected" }];
  const resolved = input.incident.project.status === "resolved" && input.incident.project.project;
  if (MEEGLE_LINK.test(body)) out.push({ branch: "meegle", reason: "message links a Meegle work item" });
  if (input.messages.some((m) => !m.deleted && m.resources.some((r) => r.kind === "image" || r.kind === "video" || r.kind === "media"))) {
    out.push({ branch: "image", reason: "thread has screenshots or screen recordings that carry the symptom" });
  }
  if (resolved && input.prdMapped) out.push({ branch: "prd", reason: `project ${input.incident.project.project} has a PRD mapping` });
  if (resolved && input.sourceReady) out.push({ branch: "source", reason: `project ${input.incident.project.project} resolves to one repository checkout` });
  if (LOG_URL.test(body) || STACK_FRAME.test(body) || LOG_LINES.test(body)) {
    out.push({ branch: "log", reason: "thread contains log lines, a stack trace or a log link" });
  }
  if (identifiers(input.messages).some(isSpecificId)) out.push({ branch: "grafana", reason: "thread names an id that production logs can be searched for" });
  else if (reportedCid(input.messages) && reportedTimes(input.messages).length) out.push({ branch: "grafana", reason: "thread names a company id and a time, so its requests can be searched" });
  return out;
}
