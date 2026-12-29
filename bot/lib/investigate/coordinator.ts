import type { IncidentStore } from "../incident-store";
import type { Incident, IncomingMessage, EvidenceItem } from "../contracts";
import { BranchUnavailable, evidencePrefix, runBranch, type Branch, type BranchId } from "./branch";
import { planBranches, type PlanInput, type PlannedBranch } from "./plan";

export type CoordinatorDeps = {
  store: IncidentStore;
  branches: Partial<Record<BranchId, Branch>>;
  loadMessages: (incidentId: string) => Promise<IncomingMessage[]>;
  prdMapped: (project: string) => boolean | Promise<boolean>;
  sourceReady: (project: string) => boolean | Promise<boolean>;
  /**
   * Name the project from what the first branches found (images often show the product). Called once, only when the
   * incident has none; the answer is checked against the catalog by the caller. Without it the project stays unresolved.
   */
  resolveProject?: (input: { incident: Incident; messages: readonly IncomingMessage[]; evidence: readonly EvidenceItem[] }) => Promise<string | undefined>;
  /** The source branch can choose repositories itself (repo map), so it also runs when no project could be named. */
  sourceWithoutProject?: boolean;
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
  const loaded = await store.getIncident(incidentId);
  if (!loaded) throw new Error(`unknown incident ${incidentId}`);
  let incident: Incident = loaded;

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
    let project = incident.project.status === "resolved" ? incident.project.project : undefined;
    const planFor = async (): Promise<PlannedBranch[]> =>
      planBranches({
        incident,
        messages,
        prdMapped: project ? await deps.prdMapped(project) : false,
        sourceReady: project ? await deps.sourceReady(project) : false,
      } satisfies PlanInput);
    const runStep = async (step: PlannedBranch): Promise<void> => {
      const prefix = evidencePrefix(incidentId, incident.investigationVersion, step.branch);
      if (incident.evidenceIds.some((e) => e.startsWith(prefix))) {
        skipped.push(step.branch);
        return;
      }
      const branch = deps.branches[step.branch];
      const evidence: EvidenceItem[] = [];
      for (const e of incident.evidenceIds) {
        const item = await store.getEvidence(e);
        if (item) evidence.push(item);
      }
      const items = branch
        ? await runBranch({ branch, incident, messages, project, evidence, now, abort: deps.abort })
        : await runBranch({
            branch: { id: step.branch, retries: 0, run: async () => { throw new BranchUnavailable(`${step.branch} is not available in this runtime`); } },
            incident, messages, project, now, abort: deps.abort,
          });
      for (const item of items) await store.saveEvidence(item);
      incident = await store.attachEvidence(incidentId, items.map((i) => i.evidenceId), incident.stateVersion);
      ran.push(step.branch);
      if (!items.some((i) => i.status === "success" || i.status === "conflict")) gaps.push(step.branch);
      log(`investigate ${incidentId}: ${step.branch} -> ${items.map((i) => i.status).join(",")} (${step.reason})`);
    };
    const done = new Set<BranchId>();
    let plan = await planFor();
    let resolvedLate = false;

    for (;;) {
      for (const step of plan) {
        if (done.has(step.branch)) continue;
        done.add(step.branch);
        await runStep(step);
      }
      if (project) break;
      if (!resolvedLate && deps.resolveProject) {
        resolvedLate = true;
        const evidence: EvidenceItem[] = [];
        for (const e of incident.evidenceIds) {
          const item = await store.getEvidence(e);
          if (item) evidence.push(item);
        }
        const guess = await deps.resolveProject({ incident, messages, evidence }).catch((error) => {
          log(`investigate ${incidentId}: resolve project lỗi: ${error instanceof Error ? error.message : error}`);
          return undefined;
        });
        if (guess) {
          incident = await store.setProject(incidentId, { status: "resolved", project: guess }, incident.stateVersion);
          project = guess;
          log(`investigate ${incidentId}: project ${guess} (từ bằng chứng đã thu)`);
          plan = await planFor();
          continue;
        }
      }
      if (!deps.sourceWithoutProject || done.has("source")) break;
      plan = [{ branch: "source", reason: "project chưa rõ; chọn repo theo repo map" }];
    }

    const needsProject = incident.project.status !== "resolved";
    const has = async (branch: BranchId) => {
      for (const e of incident.evidenceIds) {
        if (!e.includes(`:${branch}:`)) continue;
        const item = await store.getEvidence(e);
        if (item && (item.status === "success" || item.status === "conflict")) return true;
      }
      return false;
    };
    const hasLark = await has("lark");
    // Code found through the repo map is worth reporting even when the catalog project is unknown.
    const blocked = needsProject && !(await has("source"));
    const to = blocked || !hasLark ? "needs_input" : "reported";
    const reason = blocked ? "project unresolved; owner must name it" : !hasLark ? "no thread evidence" : needsProject ? "evidence collected; project unresolved" : "evidence collected";
    // Runs last because it argues against what the other branches found; pointless when no report will be written.
    if (to === "reported" && deps.branches.challenge) await runStep({ branch: "challenge", reason: "thử bác kết luận bug trước khi viết báo cáo" });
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
