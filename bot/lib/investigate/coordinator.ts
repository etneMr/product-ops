import type { IncidentStore } from "../incident-store";
import type { IncomingMessage } from "../contracts";
import { BranchUnavailable, evidencePrefix, runBranch, type Branch, type BranchId } from "./branch";
import { planBranches, type PlanInput, type PlannedBranch } from "./plan";

export type CoordinatorDeps = {
  store: IncidentStore;
  branches: Partial<Record<BranchId, Branch>>;
  loadMessages: (incidentId: string) => Promise<IncomingMessage[]>;
  prdMapped: (project: string) => boolean | Promise<boolean>;
  sourceReady: (project: string) => boolean | Promise<boolean>;
  now?: () => Date;
  leaseMs?: number;
  abort?: AbortSignal;
  log?: (line: string) => void;
};

export type InvestigationOutcome = {
  incidentId: string;
  ran: BranchId[];
  skipped: BranchId[];
  evidenceIds: string[];
  /** Branches with no usable evidence (missing or error). */
  gaps: BranchId[];
  state: string;
};

const ACTOR = "investigate-coordinator";

/**
 * Run the planned branches one after another. Evidence is saved after
 * each branch, so a restart continues with the branches that have none.
 * Nothing here sends, writes to Lark/Meegle, or edits code.
 */
export async function investigate(incidentId: string, deps: CoordinatorDeps): Promise<InvestigationOutcome> {
  const { store } = deps;
  const log = deps.log ?? (() => undefined);
  const now = deps.now ?? (() => new Date());
  let incident = await store.getIncident(incidentId);
  if (!incident) throw new Error(`unknown incident ${incidentId}`);

  if (incident.state === "triaged" || incident.state === "failed_retryable") {
    incident = (await store.transition(incidentId, { to: "investigating", actor: ACTOR, reason: "coordinator started", expectedVersion: incident.stateVersion })).incident;
  }
  if (incident.state !== "investigating") throw new Error(`incident ${incidentId} is ${incident.state}; nothing to investigate`);
  incident = await store.claimInvestigation(incidentId, incident.stateVersion, deps.leaseMs ?? 15 * 60_000);

  const ran: BranchId[] = [];
  const skipped: BranchId[] = [];
  const gaps: BranchId[] = [];
  try {
    const messages = await deps.loadMessages(incidentId);
    const project = incident.project.status === "resolved" ? incident.project.project : undefined;
    const input: PlanInput = {
      incident,
      messages,
      prdMapped: project ? await deps.prdMapped(project) : false,
      sourceReady: project ? await deps.sourceReady(project) : false,
    };
    const plan: PlannedBranch[] = planBranches(input);

    for (const step of plan) {
      const prefix = evidencePrefix(incidentId, incident.investigationVersion, step.branch);
      if (incident.evidenceIds.some((e) => e.startsWith(prefix))) {
        skipped.push(step.branch);
        continue;
      }
      const branch = deps.branches[step.branch];
      const items = branch
        ? await runBranch({ branch, incident, messages, project, now, abort: deps.abort })
        : await runBranch({
            branch: { id: step.branch, retries: 0, run: async () => { throw new BranchUnavailable(`${step.branch} is not available in this runtime`); } },
            incident, messages, project, now, abort: deps.abort,
          });
      for (const item of items) await store.saveEvidence(item);
      incident = await store.attachEvidence(incidentId, items.map((i) => i.evidenceId), incident.stateVersion);
      ran.push(step.branch);
      if (!items.some((i) => i.status === "success" || i.status === "conflict")) gaps.push(step.branch);
      log(`investigate ${incidentId}: ${step.branch} -> ${items.map((i) => i.status).join(",")} (${step.reason})`);
    }

    const needsProject = incident.project.status !== "resolved";
    let hasLark = false;
    for (const e of incident.evidenceIds) {
      if (!e.includes(":lark:")) continue;
      const item = await store.getEvidence(e);
      if (item && (item.status === "success" || item.status === "conflict")) hasLark = true;
    }
    const to = needsProject || !hasLark ? "needs_input" : "reported";
    const reason = needsProject ? "project unresolved; owner must name it" : !hasLark ? "no thread evidence" : "evidence collected";
    incident = (await store.transition(incidentId, { to, actor: ACTOR, reason, expectedVersion: incident.stateVersion, outputIds: incident.evidenceIds })).incident;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const cur = (await store.getIncident(incidentId))!;
    incident = (await store.transition(incidentId, {
      to: cur.retryCount >= 3 ? "failed_terminal" : "failed_retryable",
      actor: ACTOR, reason: "coordinator failed", failure: message, expectedVersion: cur.stateVersion,
    })).incident;
  }
  return { incidentId, ran, skipped, evidenceIds: incident.evidenceIds, gaps, state: incident.state };
}
