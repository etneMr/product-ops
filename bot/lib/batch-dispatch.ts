import type { ConversationBatch, Incident, IncomingMessage } from "./contracts";
import { applyBatch, applyClassification } from "./ingest-pipeline";
import type { IncidentStore } from "./incident-store";
import { triageBatch, type TriageModel, type TriageProject } from "./triage";

/**
 * Take the open batches of one chat and turn each into the right outcome:
 *
 *   open_incident / update_incident -> host opens or reopens the incident -> session
 *   classify -> triage (model, validated) -> non_bug: done, no session
 *                                          -> bug / uncertain: incident -> session
 *
 * Delivery policy (see HANDOVER 6c): a batch is claimed before work starts
 * and stays `dispatching` until the session is sent. A triage or send that
 * throws releases it to `pending` for the next poll, up to
 * MAX_BATCH_ATTEMPTS, then `failed` with the last error. A crash leaves it
 * `dispatching` under the old boot; the next boot claims it again. That is
 * at-least-once for sessions: a crash between send and the status write can
 * start a second session. The owner is not notified twice, because
 * relay-forward refuses a message id it already sent.
 */
export type DispatchDeps = {
  store: IncidentStore;
  chatId: string;
  send: (prompt: string) => Promise<{ id: string }>;
  /** Undefined means triage is not configured: classify batches go to the room without an incident. */
  triage?: TriageModel;
  projects: readonly TriageProject[];
  buildPrompt: (batch: ConversationBatch, lines: string[], incidentId: string | undefined) => string;
  /** Return false once the listener was stopped or restarted. */
  isCurrent?: () => boolean;
  /** Most batches claimed per call; the rest wait for the next poll. */
  maxPerPoll?: number;
  /**
   * Read-only investigation (INCIDENT_INVESTIGATE=1). When set, a batch that
   * has an incident is investigated instead of sent to the room; nothing is
   * sent to anyone. Without an incident the batch still goes to the room.
   */
  investigate?: (incidentId: string) => Promise<{ state: string }>;
  /** See `applyClassification`. Only meaningful together with `investigate`. */
  investigateUnresolved?: boolean;
  onSent?: (batch: ConversationBatch, sessionId: string, incidentId: string | undefined) => void;
  log?: (line: string) => void;
};

export type DispatchSummary = {
  sent: number;
  /** Triaged as not a bug: finished without a session. */
  nonBug: number;
  /** Returned to pending after a failure; will be tried again. */
  retried: number;
  /** Reached the retry cap. Needs a look. */
  failed: number;
  /** Investigated by the coordinator instead of sent to the room. */
  investigated: number;
  /** Not claimed this call because of maxPerPoll. */
  deferred: number;
  incidents: string[];
};

export const MAX_BATCHES_PER_POLL = 8;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function dispatchOpenBatches(deps: DispatchDeps): Promise<DispatchSummary> {
  const { store, chatId } = deps;
  const cap = deps.maxPerPoll ?? MAX_BATCHES_PER_POLL;
  const log = deps.log ?? (() => undefined);
  const summary: DispatchSummary = { sent: 0, investigated: 0, nonBug: 0, retried: 0, failed: 0, deferred: 0, incidents: [] };
  let used = 0;

  for (const listed of await store.listOpenBatches()) {
    if (listed.chatId !== chatId) continue;
    if (deps.isCurrent && !deps.isCurrent()) break;
    if (used >= cap) {
      summary.deferred += 1;
      continue;
    }
    const { batch, claimed } = await store.claimBatch(listed.batchKey);
    if (batch.status === "failed") {
      summary.failed += 1;
      log(`batch ${batch.batchKey} bỏ sau ${batch.attempts} lần: ${batch.lastError ?? "không rõ lỗi"}`);
      continue;
    }
    if (!claimed) continue;
    used += 1;

    try {
      const messages: IncomingMessage[] = [];
      for (const id of batch.messageIds) {
        const msg = await store.getMessage(chatId, id);
        if (msg) messages.push(msg);
      }

      let incident: Incident | undefined;
      let outcome = "session";
      if (batch.decision === "classify") {
        if (!deps.triage) {
          outcome = "no_triage";
        } else {
          const { signal, reused } = await triageBatch({ store, batch, messages, projects: deps.projects, model: deps.triage });
          incident = await applyClassification(store, batch, signal, "classify", { investigateUnresolved: !!deps.investigate && deps.investigateUnresolved });
          log(`triage ${batch.batchKey}: ${signal.classification} (${signal.confidence.toFixed(2)})${reused ? " [dùng lại]" : ""}`);
          if (!incident) {
            await store.setBatchStatus(batch.batchKey, "done", undefined, "non_bug");
            summary.nonBug += 1;
            continue;
          }
        }
      } else {
        incident = await applyBatch(store, batch);
      }
      if (incident && !summary.incidents.includes(incident.incidentId)) summary.incidents.push(incident.incidentId);

      const incidentId = incident?.incidentId ?? batch.incidentId;
      if (deps.investigate && incidentId) {
        await store.addIncidentMessages(incidentId, chatId, messages.map((m) => m.messageId));
        const current = await store.getIncident(incidentId);
        const runnable = current && ["triaged", "investigating", "failed_retryable"].includes(current.state);
        const state = runnable ? (await deps.investigate(incidentId)).state : (current?.state ?? "unknown");
        await store.setBatchStatus(batch.batchKey, "done", undefined, runnable ? `investigated:${state}` : `waiting:${state}`);
        summary.investigated += 1;
        log(`investigate ${incidentId}: ${runnable ? "đã chạy" : "chưa chạy"} -> ${state}`);
        continue;
      }
      const lines = messages.map(
        (m) => `[${m.createdAt}] ${m.sender.name || m.sender.id} (${m.messageId})${m.edited ? " (đã sửa)" : ""}: ${m.content.slice(0, 2_000)}`,
      );
      const session = await deps.send(deps.buildPrompt(batch, lines, incidentId));
      await store.setBatchStatus(batch.batchKey, "dispatched", session.id, outcome);
      summary.sent += 1;
      deps.onSent?.(batch, session.id, incidentId);
    } catch (error) {
      const released = await store.releaseBatch(batch.batchKey, describe(error));
      if (released.status === "failed") {
        summary.failed += 1;
        log(`batch ${batch.batchKey} lỗi lần ${released.attempts}, bỏ: ${released.lastError}`);
      } else {
        summary.retried += 1;
        log(`batch ${batch.batchKey} lỗi lần ${released.attempts}, thử lại ở lần poll sau: ${released.lastError}`);
      }
    }
  }
  return summary;
}
