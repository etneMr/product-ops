import type { ConversationBatch, Incident, IncomingMessage } from "./contracts";
import { ClaudeLimitError } from "./claude-limit";
import { applyBatch, applyClassification } from "./ingest-pipeline";
import type { IncidentStore } from "./incident-store";
import { hasHardEvidence, triageBatch, type TriageModel, type TriageProject } from "./triage";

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
  /** Investigations still allowed (per poll and per day). Out of budget, a bug waits as `pending`; triage still runs. */
  budget?: { left: () => Promise<number>; use: () => Promise<void> };
  /** Replies to an incident investigated less than this long ago wait, then go into one investigation together. */
  cooldownMs?: number;
  /** Did people already settle this thread? Asked before a reply reopens a finished investigation; yes means no new one. */
  answered?: (messages: readonly IncomingMessage[]) => Promise<{ answered: boolean; reason: string }>;
  /** Told once when a thread is closed that way. */
  onAnswered?: (incidentId: string, reason: string) => Promise<void>;
  /** A batch whose newest message is older than this ends without a model call. */
  maxAgeMs?: number;
  now?: () => number;
  onSent?: (batch: ConversationBatch, sessionId: string, incidentId: string | undefined) => void;
  log?: (line: string) => void;
};

export type DispatchSummary = {
  sent: number;
  /** Triaged as not a bug: finished without a session. */
  nonBug: number;
  /** Triaged as unclear, with no evidence of a failure: finished without asking the owner (investigate mode only). */
  unclear: number;
  /** Returned to pending after a failure; will be tried again. */
  retried: number;
  /** Reached the retry cap. Needs a look. */
  failed: number;
  /** Investigated by the coordinator instead of sent to the room. */
  investigated: number;
  /** Left for a later poll: maxPerPoll, no budget, or the incident was investigated just now. */
  deferred: number;
  /** Too old to be worth a model call. */
  stale: number;
  /** Replies folded into an investigation another batch started. */
  merged: number;
  /** Replies on a thread people already settled: no new investigation. */
  answered: number;
  /** The Claude plan ran out: the rest waits, no attempt is used up. */
  limited: boolean;
  incidents: string[];
};

export const MAX_BATCHES_PER_POLL = 8;

/** When the last investigation of this incident ended, 0 if none did. */
function lastInvestigated(incident: Incident): number {
  const ends = incident.history.filter((h) => h.from === "investigating").map((h) => Date.parse(h.at));
  return Math.max(0, ...ends);
}

/** The incident a reply would reopen, if its investigation is finished. */
async function finishedIncident(store: IncidentStore, batch: ConversationBatch): Promise<Incident | undefined> {
  const id = batch.incidentId ?? (await store.incidentFor(batch.conversationKey));
  const incident = id ? await store.getIncident(id) : undefined;
  return incident && (incident.state === "reported" || incident.state === "needs_input") ? incident : undefined;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function dispatchOpenBatches(deps: DispatchDeps): Promise<DispatchSummary> {
  const { store, chatId } = deps;
  const cap = deps.maxPerPoll ?? MAX_BATCHES_PER_POLL;
  const log = deps.log ?? (() => undefined);
  const summary: DispatchSummary = { sent: 0, investigated: 0, nonBug: 0, unclear: 0, retried: 0, failed: 0, deferred: 0, stale: 0, merged: 0, answered: 0, limited: false, incidents: [] };
  const now = deps.now ?? Date.now;
  const affordable = async () => !deps.budget || (await deps.budget.left()) > 0;
  let used = 0;

  const folded = new Set<string>();
  /** Claim the other waiting replies of this incident and close them with it. */
  const fold = async (batch: ConversationBatch, incidentId: string, outcome: string): Promise<number> => {
    let n = 0;
    for (const other of open) {
      if (other.batchKey === batch.batchKey || other.decision !== "update_incident" || other.incidentId !== incidentId || folded.has(other.batchKey)) continue;
      if (!(await store.claimBatch(other.batchKey)).claimed) continue;
      folded.add(other.batchKey);
      await store.addIncidentMessages(incidentId, chatId, other.messageIds);
      await store.setBatchStatus(other.batchKey, "done", undefined, outcome);
      n += 1;
    }
    return n;
  };
  /**
   * The whole conversation as stored. Replies the keyword stage put aside
   * ("đã fix", "thanks", another bot's answer) never join the incident, but
   * they can be the ones that settle it, so the thread registry is read too.
   */
  const threadOf = async (incidentId: string, own: readonly IncomingMessage[]): Promise<IncomingMessage[]> => {
    const known = [...(await store.incidentMessages(incidentId)), ...own];
    const waiting = open.filter((b) => b.decision === "update_incident" && b.incidentId === incidentId).flatMap((b) => b.messageIds);
    const threads = [...new Set(known.map((m) => m.threadId).filter((x): x is string => !!x))];
    const replies = (await Promise.all(threads.map((id) => store.getThread(chatId, id)))).flatMap((t) => t?.seenReplyIds ?? []);
    const byId = new Map(known.filter((m) => m.messageId === m.rootMessageId).map((m) => [m.messageId, m]));
    // Registry order first: Lark times are per minute, so equal times keep this order.
    for (const id of [...replies, ...known.map((m) => m.messageId), ...waiting]) {
      const msg = byId.has(id) ? undefined : await store.getMessage(chatId, id);
      if (msg) byId.set(id, msg);
    }
    return [...byId.values()];
  };
  const open = (await store.listOpenBatches()).filter((b) => b.chatId === chatId);
  for (const listed of open) {
    if (folded.has(listed.batchKey)) continue;
    if (deps.isCurrent && !deps.isCurrent()) break;
    if (used >= cap) {
      summary.deferred += 1;
      continue;
    }
    if (deps.investigate && listed.decision !== "classify") {
      const known = listed.incidentId ? await store.getIncident(listed.incidentId) : undefined;
      const cooling = known !== undefined && deps.cooldownMs !== undefined && now() - lastInvestigated(known) < deps.cooldownMs;
      if (cooling || !(await affordable())) {
        summary.deferred += 1;
        continue;
      }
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

      const newest = Math.max(...messages.map((m) => Date.parse(m.createdAt)));
      if (deps.maxAgeMs !== undefined && messages.length > 0 && now() - newest > deps.maxAgeMs) {
        await store.setBatchStatus(batch.batchKey, "done", undefined, "stale");
        summary.stale += 1;
        used -= 1;
        continue;
      }

      let incident: Incident | undefined;
      let outcome = "session";
      if (batch.decision === "classify") {
        if (!deps.triage) {
          outcome = "no_triage";
        } else {
          const { signal, reused } = await triageBatch({ store, batch, messages, projects: deps.projects, model: deps.triage });
          if (deps.investigate && signal.classification === "uncertain" && !hasHardEvidence(batch)) {
            await store.setBatchStatus(batch.batchKey, "done", undefined, "uncertain");
            summary.unclear += 1;
            log(`triage ${batch.batchKey}: chưa chắc là lỗi, không báo`);
            continue;
          }
          incident = await applyClassification(store, batch, signal, "classify", { investigateUnresolved: !!deps.investigate && deps.investigateUnresolved });
          log(`triage ${batch.batchKey}: ${signal.classification} (${signal.confidence.toFixed(2)})${reused ? " [dùng lại]" : ""}`);
          if (!incident) {
            await store.setBatchStatus(batch.batchKey, "done", undefined, "non_bug");
            summary.nonBug += 1;
            continue;
          }
        }
      } else {
        const finished = deps.investigate && deps.answered && batch.decision === "update_incident" ? await finishedIncident(store, batch) : undefined;
        if (finished && deps.answered) {
          const verdict = await deps.answered(await threadOf(finished.incidentId, messages));
          if (verdict.answered) {
            await store.addIncidentMessages(finished.incidentId, chatId, batch.messageIds);
            summary.answered += 1 + (await fold(batch, finished.incidentId, `answered:${batch.batchKey}`));
            await store.setBatchStatus(batch.batchKey, "done", undefined, "answered");
            await deps.onAnswered?.(finished.incidentId, verdict.reason);
            log(`${finished.incidentId}: nhóm đã trả lời xong, không điều tra lại (${verdict.reason})`);
            continue;
          }
          log(`${finished.incidentId}: chưa trả lời xong, điều tra lại (${verdict.reason})`);
        }
        incident = await applyBatch(store, batch);
      }
      if (incident && !summary.incidents.includes(incident.incidentId)) summary.incidents.push(incident.incidentId);

      const incidentId = incident?.incidentId ?? batch.incidentId;
      if (deps.investigate && incidentId) {
        await store.addIncidentMessages(incidentId, chatId, messages.map((m) => m.messageId));
        const current = await store.getIncident(incidentId);
        const runnable = current && ["triaged", "investigating", "failed_retryable"].includes(current.state);
        if (runnable && !(await affordable())) {
          await store.releaseBatch(batch.batchKey, "chờ lượt điều tra", { uncounted: true });
          summary.deferred += 1;
          used -= 1;
          continue;
        }
        if (runnable) {
          summary.merged += await fold(batch, incidentId, `merged:${batch.batchKey}`);
          await deps.budget?.use();
        }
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
      if (error instanceof ClaudeLimitError) {
        await store.releaseBatch(batch.batchKey, describe(error), { uncounted: true });
        summary.limited = true;
        log(`${describe(error)}. Dừng, các tin còn lại chờ lần đọc sau`);
        break;
      }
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
