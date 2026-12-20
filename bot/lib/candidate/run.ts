import { createMemoryKv } from "@grok/agent-sdk/kv";
import { dispatchOpenBatches } from "../batch-dispatch";
import type { BugSignal, EvidenceItem, PersonalReport } from "../contracts";
import { createIncidentStore } from "../incident-store";
import { decide, processChatPoll } from "../ingest-pipeline";
import { normalizeLarkMessage } from "../lark-normalize";
import type { Branch, BranchId } from "../investigate/branch";
import { investigate } from "../investigate/coordinator";
import type { ProjectKeywords } from "../signal-features";
import { produceReport } from "../report/pipeline";
import type { ReportModel } from "../report/types";
import type { TriageModel, TriageProject } from "../triage";
import { assertBlind, type CandidateCase } from "./parse";

export type RunDeps = {
  chatId: string;
  /** Projects this chat may be triaged into, as production sees them. */
  projects: readonly (ProjectKeywords & TriageProject)[];
  triage: TriageModel;
  reportModel: ReportModel;
  branches: Partial<Record<BranchId, Branch>>;
  repoReady: (project: string) => Promise<boolean>;
  prdMapped?: (project: string) => Promise<boolean>;
  resolveProject?: Parameters<typeof investigate>[1]["resolveProject"];
  /** Same as production: investigate a confident bug even when no project is known. */
  sourceWithoutProject?: boolean;
  now?: () => Date;
  log?: (line: string) => void;
};

/** What the system produced on its own. The expected conclusion is not an input to anything here. */
export type ActualResult = {
  triage?: { classification: BugSignal["classification"]; confidence: number; projects: BugSignal["projectCandidates"]; explanation?: string };
  /** `natural`: production would have investigated this. `forced`: production would have stopped (not a bug / project unknown); run anyway to get an analysis. */
  mode: "natural" | "forced" | "stopped";
  /** What the deterministic gate decided before any model ran. `snapshot_only` means production would never have looked at this message. */
  productionDecision?: { decision: string; reason: string };
  stoppedBecause?: string;
  project?: string;
  state?: string;
  evidence: { id: string; type: EvidenceItem["type"]; status: EvidenceItem["status"]; source: string; excerpt: string; provenance: string }[];
  report?: Pick<PersonalReport, "summary" | "facts" | "missing" | "hypotheses" | "codeAreas" | "codeTrace" | "nextAction" | "approvalActions">;
  reportBlocked?: string[];
};

/**
 * Run the real pipeline on one forwarded message: ingest, triage (model), investigate (real branches),
 * report (model). A fresh in-memory store per case. Nothing is sent to Lark and nothing is written outside the store.
 */
export async function runBlind(c: CandidateCase, deps: RunDeps): Promise<ActualResult> {
  assertBlind(c);
  const log = deps.log ?? (() => undefined);
  const now = deps.now ?? (() => new Date());
  const store = createIncidentStore({ kv: createMemoryKv(), now });
  const chatId = c.forward.chat_id ?? deps.chatId;
  const forward = { ...c.forward, chat_id: chatId };

  await processChatPoll({
    store, chatId, chatMessages: [forward], fetchThreadPage: async () => ({ messages: [], hasMore: false }),
    projects: deps.projects, now: now(), baseline: false,
  });
  let batches = (await store.listOpenBatches()).filter((b) => b.chatId === chatId);
  let productionDecision: { decision: string; reason: string } | undefined = batches[0] ? { decision: batches[0].decision, reason: batches[0].reason } : undefined;
  if (batches.length === 0) {
    // The deterministic gate found no bug feature, so production would stay silent. Candidates are things the owner
    // looked into anyway, so queue a classify batch and let the model triage decide, as it would for a bug hint.
    const msg = normalizeLarkMessage(forward, { chatId, ingestedAt: now().toISOString() });
    if (!msg) throw new Error(`tin ${c.messageId} không chuẩn hóa được`);
    const { conversationKey } = await store.ingest(msg);
    const decided = decide({ messages: [msg], prior: [], projects: deps.projects, baseline: false });
    productionDecision = { decision: decided.decision, reason: decided.reason };
    const stamp = now().toISOString();
    await store.saveBatch({
      schemaVersion: 1, batchKey: `candidate:${c.messageId}`, conversationKey, mergedKeys: [], chatId, messageIds: [msg.messageId], ingestionKeys: [`candidate:${msg.messageId}`],
      decision: "classify", reason: `candidate: ${decided.reason}`, material: true, features: decided.features, status: "pending", createdAt: stamp, updatedAt: stamp,
    });
    batches = (await store.listOpenBatches()).filter((b) => b.chatId === chatId);
  }
  const batchKey = batches[0]?.batchKey;
  const conversationKey = batches[0]?.conversationKey;

  const run = (incidentId: string) =>
    investigate(incidentId, {
      store, branches: deps.branches, loadMessages: (id) => store.incidentMessages(id), now,
      prdMapped: (p) => deps.prdMapped?.(p) ?? false, sourceReady: deps.repoReady, resolveProject: deps.resolveProject, sourceWithoutProject: deps.sourceWithoutProject, log,
    });
  const summary = await dispatchOpenBatches({
    store, chatId, send: async () => ({ id: "candidate-no-send" }), triage: deps.triage, projects: deps.projects,
    buildPrompt: () => "", investigate: run, investigateUnresolved: deps.sourceWithoutProject, log,
  });

  const signal = batchKey ? await store.getSignal(batchKey) : undefined;
  const result: ActualResult = {
    mode: "natural", evidence: [], ...(productionDecision ? { productionDecision } : {}),
    ...(signal ? { triage: { classification: signal.classification, confidence: signal.confidence, projects: signal.projectCandidates, ...(signal.explanation ? { explanation: signal.explanation } : {}) } } : {}),
  };

  let incidentId = summary.incidents[0] ?? (conversationKey ? await store.incidentFor(conversationKey) : undefined);
  let incident = incidentId ? await store.getIncident(incidentId) : undefined;

  // Production stops at "not a bug" and at "project unknown". For comparison the owner still wants an analysis, so run it anyway and say so.
  if (!incident || incident.state === "needs_input") {
    const top = [...(signal?.projectCandidates ?? [])].sort((a, b) => b.score - a.score)[0];
    const project = incident?.project.status === "resolved" ? incident.project.project : top?.project ?? (deps.projects.length === 1 ? deps.projects[0]!.id : undefined);
    result.mode = "forced";
    result.stoppedBecause = !incident ? `triage: ${signal?.classification ?? "không có"}` : "needs_input (project chưa rõ)";
    if (!conversationKey) return { ...result, mode: "stopped", stoppedBecause: "không có batch" };
    if (!incident) {
      incident = (await store.openIncident(conversationKey, { actor: "candidate", reason: "candidate run, forced", inputIds: batches[0]!.messageIds })).incident;
      incident = (await store.transition(incident.incidentId, { to: "triaged", actor: "candidate", reason: "forced for comparison", expectedVersion: incident.stateVersion })).incident;
      await store.addIncidentMessages(incident.incidentId, chatId, batches[0]!.messageIds);
    } else {
      incident = (await store.transition(incident.incidentId, { to: "investigating", actor: "candidate", reason: "forced for comparison", expectedVersion: incident.stateVersion })).incident;
    }
    if (project && incident.project.status !== "resolved") incident = await store.setProject(incident.incidentId, { status: "resolved", project }, incident.stateVersion);
    incidentId = incident.incidentId;
    await run(incidentId);
    incident = await store.getIncident(incidentId);
  }
  if (!incident || !incidentId) return { ...result, mode: "stopped", stoppedBecause: "không có incident" };

  if (productionDecision?.decision === "snapshot_only") {
    result.mode = "forced";
    result.stoppedBecause = `production bỏ qua tin này (${productionDecision.reason})${result.stoppedBecause ? `; ${result.stoppedBecause}` : ""}`;
  }
  result.state = incident.state;
  if (incident.project.status === "resolved") result.project = incident.project.project;
  for (const id of incident.evidenceIds) {
    const e = await store.getEvidence(id);
    if (e) result.evidence.push({ id, type: e.type, status: e.status, source: e.source, excerpt: e.excerpt, provenance: e.provenance });
  }
  if (incident.state === "reported") {
    const produced = await produceReport(incidentId, { store, model: deps.reportModel, log });
    if (produced.status === "ready") {
      const r = produced.report;
      result.report = { summary: r.summary, facts: r.facts, missing: r.missing, hypotheses: r.hypotheses, codeAreas: r.codeAreas, codeTrace: r.codeTrace, nextAction: r.nextAction, approvalActions: r.approvalActions };
    } else {
      result.reportBlocked = produced.status === "blocked" ? produced.reasons : [produced.reason];
    }
  }
  return result;
}
