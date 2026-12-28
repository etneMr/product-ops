import type { BugSignal, ConversationBatch, IncomingMessage, Incident, ThreadEntry } from "./contracts";
import { batchKey, hashOf, ingestionKey } from "./idempotency";
import type { IncidentStore } from "./incident-store";
import { chronological, type LarkRawMessage, normalizeLarkMessage, threadIdPattern } from "./lark-normalize";
import { extractFeatures, flatFeatures, isMaterial, type ProjectKeywords } from "./signal-features";
import { DEFAULT_THREAD_POLL, type FetchThreadPage, isThreadActive, pollThread, type ThreadPollConfig, type ThreadPollResult } from "./thread-poll";

/**
 * Phase 2 host pipeline for one subscribed chat and one poll cycle:
 *
 *   chat page + active threads -> normalize -> persist (dedup by revision)
 *   -> one batch per conversation -> deterministic decision -> persist batch
 *
 * Nothing here calls a model. Batches that need one come back `pending`
 * and the caller dispatches them; a crash before dispatch leaves them
 * pending for the next start.
 */
export type ChatPollInput = {
  store: IncidentStore;
  chatId: string;
  /** Messages from `+chat-messages-list`, possibly with `thread_replies` attached. */
  chatMessages: LarkRawMessage[];
  fetchThreadPage: FetchThreadPage;
  projects: readonly ProjectKeywords[];
  now: Date;
  /** First read of a chat: persist and register threads, decide nothing. */
  baseline?: boolean;
  sourceCursor?: string;
  config?: ThreadPollConfig;
};

export type ChatPollResult = {
  ingested: number;
  fresh: number;
  threadsPolled: number;
  threadErrors: string[];
  /** Batches created or still owed this cycle, oldest first. */
  batches: ConversationBatch[];
};

const PRIOR_TEXT_LIMIT = 200;
/**
 * Top-level messages from one sender that follow each other this closely
 * form one batch (a forward and the question about it). Each gap must be
 * within MERGE_GAP_MS and the whole run within MERGE_SPAN_MS.
 */
export const MERGE_GAP_MS = 5 * 60_000;
export const MERGE_SPAN_MS = 10 * 60_000;
/** Deterministic open needs this many error signals plus exactly one known project. */
const STRONG_ERROR_SIGNALS = 1;

/** Threads read at the same time. Each read is one lark-cli process, so this also caps processes. */
export const THREAD_READ_CONCURRENCY = 8;

/** `Promise.allSettled` with at most `limit` calls in flight; results keep the input order. */
async function settleLimited<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const out: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      [out[i]] = (await Promise.allSettled([run(items[i] as T)])) as [PromiseSettledResult<R>];
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export async function processChatPoll(input: ChatPollInput): Promise<ChatPollResult> {
  const { store, chatId, now } = input;
  const config = input.config ?? DEFAULT_THREAD_POLL;
  const ingestedAt = now.toISOString();
  const base = { chatId, ingestedAt, ...(input.sourceCursor ? { sourceCursor: input.sourceCursor } : {}) };
  const normalized: IncomingMessage[] = [];
  const discovered = new Map<string, string | undefined>();

  for (const raw of input.chatMessages) {
    const msg = normalizeLarkMessage(raw, base);
    if (msg) normalized.push(msg);
    const threadId = typeof raw.thread_id === "string" && threadIdPattern.test(raw.thread_id) ? raw.thread_id : undefined;
    if (!threadId) continue;
    discovered.set(threadId, msg?.messageId);
    for (const reply of raw.thread_replies ?? []) {
      const r = normalizeLarkMessage(reply, { ...base, threadId, ...(msg ? { rootMessageId: msg.messageId } : {}) });
      if (r) normalized.push(r);
    }
  }

  // Register threads found on this page (plan §7.1 steps 3–4).
  for (const [threadId, root] of discovered) {
    await store.updateThread(chatId, threadId, (cur) => {
      if (cur) {
        if (cur.active && (cur.rootMessageId || !root)) return undefined;
        return { ...cur, active: true, rootMessageId: cur.rootMessageId ?? root, retainUntil: later(cur.retainUntil, now, config) };
      }
      return {
        schemaVersion: 1,
        chatId,
        threadId,
        ...(root ? { rootMessageId: root } : {}),
        aliases: root ? [`msg:${chatId}:${root}`] : [],
        discoveredAt: ingestedAt,
        lastActivityAt: ingestedAt,
        seenReplyIds: [],
        snapshotVersion: 0,
        contentHash: "",
        pagination: { complete: true },
        active: true,
        retainUntil: new Date(now.getTime() + config.retentionMs).toISOString(),
      } satisfies ThreadEntry;
    });
  }

  // Poll every active thread (step 5–7). One failing thread does not stop the others.
  const threads = await store.listThreads(chatId);
  const priorSeen = new Map<string, string[]>();
  const pollState = new Map<string, ThreadEntry["pagination"]>();
  const threadErrors: string[] = [];
  let threadsPolled = 0;
  const active: ThreadEntry[] = [];
  for (const entry of threads) {
    priorSeen.set(entry.threadId, entry.seenReplyIds);
    if (!isThreadActive(entry, now)) {
      if (entry.active) await store.updateThread(chatId, entry.threadId, (cur) => (cur ? { ...cur, active: false } : undefined));
      continue;
    }
    active.push(entry);
  }
  // Only the reads overlap; results are handled in thread order, so the outcome does not depend on which read ends first.
  const reads = await settleLimited(active, THREAD_READ_CONCURRENCY, (entry) => pollThread(entry, input.fetchThreadPage, config));
  for (const [i, entry] of active.entries()) {
    const read = reads[i] as PromiseSettledResult<ThreadPollResult>;
    if (read.status === "fulfilled") {
      const polled = read.value;
      threadsPolled += 1;
      pollState.set(entry.threadId, polled.pagination);
      // Pages come newest first; reverse so ties keep the thread's own order.
      for (const raw of [...polled.messages].reverse()) {
        const msg = normalizeLarkMessage(raw, { ...base, threadId: entry.threadId, ...(entry.rootMessageId ? { rootMessageId: entry.rootMessageId } : {}) });
        if (msg) normalized.push(msg);
      }
    } else {
      threadErrors.push(`${entry.threadId}: ${read.reason instanceof Error ? read.reason.message : String(read.reason)}`);
    }
  }

  // Persist before any model work (step 8). Same revision twice in one cycle counts once.
  const unique = new Map<string, IncomingMessage>();
  for (const msg of chronological(normalized)) unique.set(ingestionKey(msg), msg);
  const owed = new Map<string, { msg: IncomingMessage; key: string; incidentId?: string }[]>();
  let fresh = 0;
  const byThread = new Map<string, IncomingMessage[]>();
  for (const [key, msg] of unique) {
    const res = await store.ingest(msg);
    if (res.fresh) fresh += 1;
    if (msg.threadId) byThread.set(msg.threadId, [...(byThread.get(msg.threadId) ?? []), msg]);
    if (res.fresh || !res.batched) {
      const list = owed.get(res.conversationKey) ?? [];
      list.push({ msg, key, incidentId: res.incidentId });
      owed.set(res.conversationKey, list);
    }
  }

  // Thread snapshots: seen ids, last activity, paging state.
  for (const entry of threads) {
    const msgs = byThread.get(entry.threadId) ?? [];
    const pagination = pollState.get(entry.threadId);
    if (msgs.length === 0 && !pagination) continue;
    await store.updateThread(chatId, entry.threadId, (cur) => {
      if (!cur) return undefined;
      const ids = [...cur.seenReplyIds];
      for (const m of msgs) if (!ids.includes(m.messageId)) ids.push(m.messageId);
      const kept = ids.slice(-config.maxSeen);
      const last = msgs.reduce((acc, m) => (m.createdAt > acc ? m.createdAt : acc), cur.lastActivityAt);
      const changed = kept.length !== cur.seenReplyIds.length || kept.some((id, i) => id !== cur.seenReplyIds[i]);
      return {
        ...cur,
        seenReplyIds: kept,
        lastActivityAt: last,
        retainUntil: later(cur.retainUntil, new Date(last), config),
        pagination: pagination ?? cur.pagination,
        snapshotVersion: changed ? cur.snapshotVersion + 1 : cur.snapshotVersion,
        contentHash: changed ? hashOf(kept) : cur.contentHash,
      };
    });
  }

  // One batch per conversation (plan §7.4), with consecutive top-level runs folded together.
  const batches: ConversationBatch[] = [];
  for (const { conversationKey, mergedKeys, items } of groupOwed(owed)) {
    const messages = items.map((i) => i.msg);
    const keys = items.map((i) => i.key);
    const key = batchKey(conversationKey, keys);
    const existing = await store.getBatch(key);
    if (existing) {
      if (existing.status === "pending" || existing.status === "dispatching") batches.push(existing);
      continue;
    }
    const incidentId = items.at(-1)?.incidentId;
    const threadId = messages.find((m) => m.threadId)?.threadId;
    const prior = threadId ? await priorTexts(store, chatId, priorSeen.get(threadId) ?? [], new Set(messages.map((m) => m.messageId))) : [];
    const decided = decide({ messages, prior, incidentId, projects: input.projects, baseline: input.baseline === true });
    const stamp = now.toISOString();
    const { batch } = await store.saveBatch({
      schemaVersion: 1,
      batchKey: key,
      conversationKey,
      mergedKeys,
      chatId,
      messageIds: messages.map((m) => m.messageId),
      ingestionKeys: keys,
      ...(incidentId ? { incidentId } : {}),
      decision: decided.decision,
      reason: decided.reason,
      material: decided.material,
      features: decided.features,
      status: decided.decision === "snapshot_only" ? "done" : "pending",
      createdAt: stamp,
      updatedAt: stamp,
    });
    if (batch.status === "pending" || batch.status === "dispatching") batches.push(batch);
  }

  return {
    ingested: unique.size,
    fresh,
    threadsPolled,
    threadErrors,
    batches: batches.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.batchKey.localeCompare(b.batchKey)),
  };
}

type Owed = { msg: IncomingMessage; key: string; incidentId?: string };

/**
 * Thread conversations stay one group each. Top-level messages without an
 * incident are walked in time order; a message joins the open run when it
 * has the same sender and fits the gap and span limits. Any other
 * top-level message ends the run, so runs never skip over someone else.
 */
export function groupOwed(owed: Map<string, Owed[]>): { conversationKey: string; mergedKeys: string[]; items: Owed[] }[] {
  const groups: { conversationKey: string; mergedKeys: string[]; items: Owed[] }[] = [];
  const singles: { key: string; items: Owed[] }[] = [];
  for (const [key, items] of owed) {
    const mergeable = key.startsWith("msg:") && items.every((i) => !i.incidentId && i.msg.sender.type === "user");
    if (mergeable) singles.push({ key, items });
    else groups.push({ conversationKey: key, mergedKeys: [], items });
  }
  singles.sort((a, b) => first(a.items).createdAt.localeCompare(first(b.items).createdAt));
  let run: { conversationKey: string; mergedKeys: string[]; items: Owed[]; sender: string; start: number; last: number } | undefined;
  for (const single of singles) {
    const msg = first(single.items);
    const at = Date.parse(msg.createdAt);
    if (run && run.sender === msg.sender.id && at - run.last <= MERGE_GAP_MS && at - run.start <= MERGE_SPAN_MS) {
      run.mergedKeys.push(single.key);
      run.items.push(...single.items);
      run.last = at;
      continue;
    }
    if (run) groups.push({ conversationKey: run.conversationKey, mergedKeys: run.mergedKeys, items: run.items });
    run = { conversationKey: single.key, mergedKeys: [], items: [...single.items], sender: msg.sender.id, start: at, last: at };
  }
  if (run) groups.push({ conversationKey: run.conversationKey, mergedKeys: run.mergedKeys, items: run.items });
  return groups;
}

function first(items: Owed[]): IncomingMessage {
  return (items[0] as Owed).msg;
}

function later(current: string, from: Date, config: ThreadPollConfig): string {
  const next = new Date(from.getTime() + config.retentionMs).toISOString();
  return next > current ? next : current;
}

async function priorTexts(store: IncidentStore, chatId: string, seenIds: readonly string[], exclude: Set<string>): Promise<string[]> {
  const out: string[] = [];
  for (const id of seenIds.slice(-PRIOR_TEXT_LIMIT)) {
    if (exclude.has(id)) continue;
    const msg = await store.getMessage(chatId, id);
    if (msg && !msg.deleted) out.push(msg.content);
  }
  return out;
}

type Decision = {
  decision: ConversationBatch["decision"];
  reason: string;
  material: boolean;
  features: Record<string, string | number | boolean>;
};

/**
 * Deterministic routing for one batch. Precision before recall: only an
 * explicit error signal plus exactly one known project opens an incident
 * without a model; a bug hint goes to `classify`; nothing else is
 * reported.
 */
export function decide(args: {
  messages: readonly IncomingMessage[];
  prior: readonly string[];
  incidentId?: string;
  projects: readonly ProjectKeywords[];
  baseline: boolean;
}): Decision {
  const human = args.messages.filter((m) => m.sender.type === "user");
  const features = extractFeatures(human, args.projects);
  const flat = flatFeatures(features);
  const material = isMaterial(human, args.prior);
  if (args.baseline) return { decision: "snapshot_only", reason: "baseline read", material, features: flat };
  if (human.length === 0) return { decision: "snapshot_only", reason: "no message from a person", material: false, features: flat };
  if (args.incidentId) {
    return material
      ? { decision: "update_incident", reason: "material reply on a conversation with an incident", material, features: flat }
      : { decision: "snapshot_only", reason: "acknowledgement, repeat or delete only", material, features: flat };
  }
  if (!material) return { decision: "snapshot_only", reason: "acknowledgement, repeat or delete only", material, features: flat };
  if (features.errorSignals.length >= STRONG_ERROR_SIGNALS && features.projects.length === 1) {
    return { decision: "open_incident", reason: `error signal (${features.errorSignals.join(", ")}) in project ${features.projects[0]}`, material, features: flat };
  }
  if (features.bugHint) return { decision: "classify", reason: "bug hint without a deterministic match", material, features: flat };
  return { decision: "snapshot_only", reason: "no bug feature", material, features: flat };
}

/**
 * Host side of `open_incident` and `update_incident`. Idempotent per batch:
 * every transition carries a key derived from the batch.
 */
export async function applyBatch(store: IncidentStore, batch: ConversationBatch, actor = "host:ingest"): Promise<Incident | undefined> {
  if (batch.decision === "open_incident") {
    const projects = String(batch.features.projects ?? "").split(",").filter(Boolean);
    await store.recordSignal(batch.batchKey, {
      schemaVersion: 1,
      conversationKey: batch.conversationKey,
      classification: "bug",
      projectCandidates: projects.map((project) => ({ project, score: 1 })),
      features: batch.features,
      confidence: 0.9,
      missing: [],
    } satisfies BugSignal);
    return openTriaged(store, batch, actor, projects.length === 1 ? projects[0] : undefined, false);
  }
  if (batch.decision === "update_incident") {
    const id = batch.incidentId ?? (await store.incidentFor(batch.conversationKey));
    if (!id) return undefined;
    const inc = await store.getIncident(id);
    if (!inc) return undefined;
    if (inc.state === "reported" || inc.state === "needs_input") {
      return (
        await store.transition(id, {
          to: "investigating",
          actor,
          reason: `material reply: ${batch.reason}`,
          expectedVersion: inc.stateVersion,
          inputIds: batch.messageIds,
          idempotencyKey: `${batch.batchKey}:reopen`,
        })
      ).incident;
    }
    // new/triaged/investigating pick the reply up from the thread; terminal states stay closed.
    return inc;
  }
  return undefined;
}

export const CONFIDENT_BUG = 0.7;

/**
 * Result of the model `classify` step for one batch, recorded once.
 * Non-bug opens nothing. A confident bug with exactly one project is
 * triaged; anything less certain is opened and parked in `needs_input`.
 * With `investigateUnresolved`, a confident bug without exactly one project
 * is triaged too, because the investigation can find the repository itself.
 */
export async function applyClassification(store: IncidentStore, batch: ConversationBatch, signalInput: unknown, actor = "classify", opts: { investigateUnresolved?: boolean } = {}): Promise<Incident | undefined> {
  const { signal } = await store.recordSignal(batch.batchKey, signalInput);
  if (signal.conversationKey !== batch.conversationKey) throw new Error("signal is for another conversation");
  if (signal.classification === "non_bug") return undefined;
  const projects = signal.projectCandidates.filter((p) => p.score >= 0.5);
  const sureBug = signal.classification === "bug" && signal.confidence >= CONFIDENT_BUG;
  const confident = sureBug && projects.length === 1;
  return openTriaged(store, batch, actor, confident ? projects[0]?.project : undefined, !confident && !(sureBug && opts.investigateUnresolved));
}

async function openTriaged(store: IncidentStore, batch: ConversationBatch, actor: string, project: string | undefined, park: boolean): Promise<Incident> {
  let { incident } = await store.openIncident(batch.conversationKey, { actor, reason: batch.reason, inputIds: batch.messageIds });
  if (incident.state === "new") {
    incident = (
      await store.transition(incident.incidentId, {
        to: "triaged",
        actor,
        reason: project ? `project ${project}` : "project unresolved",
        expectedVersion: incident.stateVersion,
        inputIds: batch.messageIds,
        idempotencyKey: `${batch.batchKey}:triaged`,
      })
    ).incident;
  }
  if (batch.mergedKeys.length > 0) {
    for (const key of batch.mergedKeys) await store.attachConversation(incident.incidentId, key);
    incident = (await store.getIncident(incident.incidentId)) ?? incident;
  }
  if (project && incident.project.status !== "resolved") {
    incident = await store.setProject(incident.incidentId, { status: "resolved", project }, incident.stateVersion);
  }
  if (park && incident.state === "triaged") {
    incident = (
      await store.transition(incident.incidentId, {
        to: "needs_input",
        actor,
        reason: "low confidence or unresolved project",
        expectedVersion: incident.stateVersion,
        inputIds: batch.messageIds,
        idempotencyKey: `${batch.batchKey}:needs_input`,
      })
    ).incident;
  }
  return incident;
}
