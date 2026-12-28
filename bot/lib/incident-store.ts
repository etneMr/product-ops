import { randomUUID } from "node:crypto";
import type { JsonValue } from "@grok/agent-sdk";
import { type HostKvApi, supportsKvCas } from "@grok/agent-sdk/kv";
import {
  type BugSignal,
  type ConversationBatch,
  type EvidenceItem,
  type Incident,
  type IncomingMessage,
  type KnowledgeProposal,
  MAX_BATCH_ATTEMPTS,
  type PersonalReport,
  type ThreadEntry,
  parseContract,
} from "./contracts";
import {
  conversationKey,
  conversationOf,
  deliveryKey,
  hashOf,
  incidentIdFor,
  ingestionKey,
} from "./idempotency";
import { applyTransition, RESUMABLE_STATES, StaleVersionError, type TransitionRequest } from "./incident-state";

/**
 * Durable operational state for proactive investigation (Phase 1).
 *
 * Everything lives in `host.kv` under `ops/`; proposed long-term knowledge
 * lives under `knowledge/` and is never read back as workflow state.
 * Writes are serialized per key in this process and use the backend's
 * conditional writes when it has them, so a second process cannot
 * silently overwrite a newer incident either.
 */
const OPS = "ops/";
const KNOWLEDGE = "knowledge/";
const k = {
  event: (key: string) => `${OPS}event/${key}`,
  message: (chatId: string, messageId: string) => `${OPS}message/${chatId}/${messageId}`,
  alias: (key: string) => `${OPS}alias/${key}`,
  conv: (key: string) => `${OPS}conv/${key}`,
  incident: (id: string) => `${OPS}incident/${id}`,
  index: () => `${OPS}incidents`,
  evidence: (id: string) => `${OPS}evidence/${id}`,
  incMessages: (id: string) => `${OPS}incident-messages/${id}`,
  report: (incidentId: string, v: number) => `${OPS}report/${incidentId}/${v}`,
  delivery: (key: string) => `${OPS}delivery/${key}`,
  thread: (chatId: string, threadId: string) => `${OPS}thread/${chatId}/${threadId}`,
  threads: (chatId: string) => `${OPS}threads/${chatId}`,
  batch: (key: string) => `${OPS}batch/${key}`,
  batches: () => `${OPS}batches`,
  signal: (key: string) => `${OPS}signal/${key}`,
  proposal: (id: string) => `${KNOWLEDGE}proposed/${id}`,
};

const MAX_ALIAS_HOPS = 8;
const CAS_ATTEMPTS = 5;

type Json = JsonValue;
const toJson = (value: unknown): Json => JSON.parse(JSON.stringify(value)) as Json;

/** Per-kv, per-key promise chain. Single-process serialization for plain kv backends. */
const locks = new WeakMap<object, Map<string, Promise<unknown>>>();
async function withLock<T>(kv: object, key: string, fn: () => Promise<T>): Promise<T> {
  let byKey = locks.get(kv);
  if (!byKey) locks.set(kv, (byKey = new Map()));
  const prev = byKey.get(key) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(fn);
  byKey.set(key, run);
  try {
    return await run;
  } finally {
    if (byKey.get(key) === run) byKey.delete(key);
  }
}

/**
 * Read-modify-write one key. `fn` returns `undefined` to leave the key
 * untouched. With a CAS backend a lost race re-reads and re-runs `fn`.
 */
export async function updateKey<T>(
  kv: HostKvApi,
  key: string,
  fn: (current: Json | undefined) => { write?: Json; result: T },
): Promise<T> {
  return withLock(kv, key, async () => {
    if (!supportsKvCas(kv)) {
      const out = fn(await kv.get(key));
      if (out.write !== undefined) await kv.put(key, out.write);
      return out.result;
    }
    for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt += 1) {
      const entry = await kv.getWithVersion(key);
      const out = fn(entry?.value);
      if (out.write === undefined) return out.result;
      const res = entry ? await kv.putIfVersion(key, out.write, entry.version) : await kv.putIfAbsent(key, out.write);
      if (res.ok) return out.result;
    }
    throw new Error(`kv contention on ${key}`);
  });
}

/** Create-only write. Returns false when the key already exists. */
async function create(kv: HostKvApi, key: string, value: Json): Promise<boolean> {
  return updateKey(kv, key, (cur) => (cur === undefined ? { write: value, result: true } : { result: false }));
}

export type IngestResult = {
  /** False when this exact message revision was already ingested. */
  fresh: boolean;
  /** True once the revision belongs to a persisted batch. Fresh-or-unbatched work is still owed. */
  batched: boolean;
  ingestionKey: string;
  /** Canonical conversation key after alias resolution. */
  conversationKey: string;
  incidentId?: string;
};

export type ReportDraft = Omit<PersonalReport, "schemaVersion" | "reportVersion" | "contentHash" | "createdAt" | "incidentId">;

export type IncidentStoreOptions = {
  kv: HostKvApi;
  now?: () => Date;
  /** Identity of this process run; leases held by another holder are resumable after expiry. */
  holder?: string;
};

export function createIncidentStore(options: IncidentStoreOptions) {
  const { kv } = options;
  const now = options.now ?? (() => new Date());
  const holder = options.holder ?? `boot_${randomUUID()}`;
  const at = () => now().toISOString();

  async function readIncident(id: string): Promise<Incident | undefined> {
    const raw = await kv.get(k.incident(id));
    return raw === undefined ? undefined : parseContract("Incident", raw);
  }

  /** Mutate one incident with a stale-version check. `expectedVersion: null` is reserved for idempotent host merges. */
  async function mutate(id: string, expectedVersion: number | null, fn: (inc: Incident) => Incident | undefined): Promise<Incident> {
    return updateKey(kv, k.incident(id), (raw) => {
      if (raw === undefined) throw new Error(`unknown incident ${id}`);
      const inc = parseContract("Incident", raw);
      if (expectedVersion !== null && inc.stateVersion !== expectedVersion) {
        throw new StaleVersionError(expectedVersion, inc.stateVersion);
      }
      const next = fn(inc);
      if (!next) return { result: inc };
      const checked = parseContract("Incident", next);
      return { write: toJson(checked), result: checked };
    });
  }

  async function resolveConversation(key: string): Promise<string> {
    let current = key;
    for (let hop = 0; hop < MAX_ALIAS_HOPS; hop += 1) {
      const next = await kv.get(k.alias(current));
      if (typeof next !== "string") return current;
      current = next;
    }
    throw new Error(`alias chain too long from ${key}`);
  }

  async function incidentFor(key: string): Promise<string | undefined> {
    const id = await kv.get(k.conv(await resolveConversation(key)));
    return typeof id === "string" ? id : undefined;
  }

  /**
   * A top-level message became a thread root: alias its key to the thread
   * key and move any incident mapping instead of opening a second one.
   * Two different incidents are never merged here; that needs the owner.
   */
  async function linkThread(chatId: string, rootMessageId: string, threadId: string): Promise<{ conversationKey: string; conflict?: string[] }> {
    const from = conversationKey({ schemaVersion: 1, kind: "top_level", chatId, rootMessageId });
    const to = conversationKey({ schemaVersion: 1, kind: "thread", chatId, threadId, aliases: [] });
    await updateKey(kv, k.alias(from), (cur) => (cur === to ? { result: undefined } : { write: to, result: undefined }));

    const fromIncident = await kv.get(k.conv(from));
    if (typeof fromIncident !== "string") return { conversationKey: to };
    const claimed = await updateKey(kv, k.conv(to), (cur) =>
      cur === undefined ? { write: fromIncident, result: fromIncident } : { result: cur as string },
    );
    if (claimed !== fromIncident) return { conversationKey: to, conflict: [fromIncident, claimed] };
    await mutate(fromIncident, null, (inc) =>
      inc.conversationKeys.includes(to)
        ? undefined
        : { ...inc, conversationKeys: [...inc.conversationKeys, to], stateVersion: inc.stateVersion + 1, updatedAt: at() },
    );
    return { conversationKey: to };
  }

  /** Persist one message revision. Replaying the same revision is a no-op. */
  async function ingest(input: unknown): Promise<IngestResult> {
    const msg = parseContract("IncomingMessage", input);
    const key = ingestionKey(msg);
    if (msg.threadId && msg.rootMessageId) await linkThread(msg.chatId, msg.rootMessageId, msg.threadId);
    const canonical = await resolveConversation(conversationKey(conversationOf(msg)));
    const fresh = await create(kv, k.event(key), toJson({ messageId: msg.messageId, conversationKey: canonical, at: msg.ingestedAt }));
    if (fresh) await kv.put(k.message(msg.chatId, msg.messageId), toJson(msg));
    const event = (await kv.get(k.event(key))) as { batchKey?: string } | undefined;
    return { fresh, batched: typeof event?.batchKey === "string", ingestionKey: key, conversationKey: canonical, incidentId: await incidentFor(canonical) };
  }

  /** Save a batch (create-only) and mark its message revisions as batched. */
  async function saveBatch(input: unknown): Promise<{ batch: ConversationBatch; created: boolean }> {
    const batch = parseContract("ConversationBatch", input);
    const created = await create(kv, k.batch(batch.batchKey), toJson(batch));
    if (created) {
      await updateKey(kv, k.batches(), (cur) => {
        const keys = Array.isArray(cur) ? (cur as string[]) : [];
        return keys.includes(batch.batchKey) ? { result: undefined } : { write: [...keys, batch.batchKey], result: undefined };
      });
    }
    for (const ingestKey of batch.ingestionKeys) {
      await updateKey(kv, k.event(ingestKey), (cur) =>
        cur === undefined || (cur as { batchKey?: string }).batchKey ? { result: undefined } : { write: toJson({ ...(cur as object), batchKey: batch.batchKey }), result: undefined },
      );
    }
    const stored = parseContract("ConversationBatch", await kv.get(k.batch(batch.batchKey)));
    return { batch: stored, created };
  }

  async function getBatch(key: string): Promise<ConversationBatch | undefined> {
    const raw = await kv.get(k.batch(key));
    return raw === undefined ? undefined : parseContract("ConversationBatch", raw);
  }

  /** Change one batch. `fn` returns undefined to leave it as is. Leaving the open states drops it from the open index. */
  async function updateBatch(key: string, fn: (b: ConversationBatch) => ConversationBatch | undefined): Promise<ConversationBatch> {
    const next = await updateKey(kv, k.batch(key), (cur) => {
      if (cur === undefined) throw new Error(`unknown batch ${key}`);
      const batch = parseContract("ConversationBatch", cur);
      const out = fn(batch);
      if (!out) return { result: batch };
      const checked = parseContract("ConversationBatch", { ...out, updatedAt: at() });
      return { write: toJson(checked), result: checked };
    });
    if (next.status !== "pending" && next.status !== "dispatching") {
      await updateKey(kv, k.batches(), (cur) => {
        const keys = Array.isArray(cur) ? (cur as string[]) : [];
        return keys.includes(key) ? { write: keys.filter((x) => x !== key), result: undefined } : { result: undefined };
      });
    }
    return next;
  }

  /**
   * Status only moves forward (pending -> dispatching -> dispatched -> done).
   * Same status again may add the session id once. `failed` is set by
   * `releaseBatch`, not here.
   */
  async function setBatchStatus(key: string, status: "dispatching" | "dispatched" | "done", sessionId?: string, outcome?: string): Promise<ConversationBatch> {
    const order = { pending: 0, dispatching: 1, dispatched: 2, done: 3, failed: 3 } as const;
    return updateBatch(key, (batch) => {
      const addsSession = status === batch.status && sessionId !== undefined && batch.sessionId === undefined;
      if (order[status] < order[batch.status] || (order[status] === order[batch.status] && !addsSession)) return undefined;
      return { ...batch, status, ...(sessionId ? { sessionId } : {}), ...(outcome ? { outcome } : {}) };
    });
  }

  /**
   * Take a batch for dispatch. Only `pending` batches, or `dispatching`
   * batches held by another boot (a crash mid-dispatch), can be taken.
   * Taking counts one attempt; past the cap the batch becomes `failed`.
   */
  async function claimBatch(key: string): Promise<{ batch: ConversationBatch; claimed: boolean }> {
    let claimed = false;
    const batch = await updateBatch(key, (b) => {
      const stale = b.status === "dispatching" && b.claimedBy !== holder;
      if (b.status !== "pending" && !stale) return undefined;
      if (b.attempts >= MAX_BATCH_ATTEMPTS) {
        return { ...b, status: "failed", lastError: b.lastError ?? `gave up after ${b.attempts} attempts`, claimedBy: undefined };
      }
      claimed = true;
      return { ...b, status: "dispatching", attempts: b.attempts + 1, claimedBy: holder };
    });
    return { batch, claimed };
  }

  /**
   * Give a claimed batch back after a failed triage or send. It goes to
   * `pending` for the next poll, or to `failed` when the cap is reached.
   */
  async function releaseBatch(key: string, error: string, opts: { uncounted?: boolean } = {}): Promise<ConversationBatch> {
    return updateBatch(key, (b) => {
      if (b.status !== "dispatching" || b.claimedBy !== holder) return undefined;
      const lastError = error.slice(0, 300);
      // Not the batch's fault (no budget, plan limit): waiting must never use up its attempts.
      if (opts.uncounted) return { ...b, status: "pending", attempts: Math.max(0, b.attempts - 1), lastError, claimedBy: undefined };
      return b.attempts >= MAX_BATCH_ATTEMPTS
        ? { ...b, status: "failed", lastError, claimedBy: undefined }
        : { ...b, status: "pending", lastError, claimedBy: undefined };
    });
  }

  /** Batches still to dispatch (`pending`, or `dispatching` by an older boot), oldest first. */
  async function listOpenBatches(): Promise<ConversationBatch[]> {
    const keys = await kv.get(k.batches());
    const out: ConversationBatch[] = [];
    for (const key of Array.isArray(keys) ? (keys as string[]) : []) {
      const batch = await getBatch(key);
      if (batch && (batch.status === "pending" || batch.status === "dispatching")) out.push(batch);
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.batchKey.localeCompare(b.batchKey));
  }

  async function getSignal(key: string): Promise<BugSignal | undefined> {
    const raw = await kv.get(k.signal(key));
    return raw === undefined ? undefined : parseContract("BugSignal", raw);
  }

  /** The classification of one batch, recorded once. A replay returns the first one. */
  async function recordSignal(key: string, input: unknown): Promise<{ signal: BugSignal; created: boolean }> {
    const signal = parseContract("BugSignal", input);
    const created = await create(kv, k.signal(key), toJson(signal));
    const stored = parseContract("BugSignal", await kv.get(k.signal(key)));
    return { signal: stored, created };
  }

  async function getThread(chatId: string, threadId: string): Promise<ThreadEntry | undefined> {
    const raw = await kv.get(k.thread(chatId, threadId));
    return raw === undefined ? undefined : parseContract("ThreadEntry", raw);
  }

  /** Create or change one thread entry. `fn` gets `undefined` for a new thread. */
  async function updateThread(chatId: string, threadId: string, fn: (cur: ThreadEntry | undefined) => ThreadEntry | undefined): Promise<ThreadEntry | undefined> {
    const result = await updateKey(kv, k.thread(chatId, threadId), (raw) => {
      const cur = raw === undefined ? undefined : parseContract("ThreadEntry", raw);
      const next = fn(cur);
      if (!next) return { result: cur };
      const checked = parseContract("ThreadEntry", next);
      return { write: toJson(checked), result: checked };
    });
    await updateKey(kv, k.threads(chatId), (cur) => {
      const ids = Array.isArray(cur) ? (cur as string[]) : [];
      return ids.includes(threadId) ? { result: undefined } : { write: [...ids, threadId], result: undefined };
    });
    return result;
  }

  async function listThreads(chatId: string): Promise<ThreadEntry[]> {
    const ids = await kv.get(k.threads(chatId));
    const out: ThreadEntry[] = [];
    for (const threadId of Array.isArray(ids) ? (ids as string[]) : []) {
      const entry = await getThread(chatId, threadId);
      if (entry) out.push(entry);
    }
    return out;
  }

  async function getMessage(chatId: string, messageId: string): Promise<IncomingMessage | undefined> {
    const raw = await kv.get(k.message(chatId, messageId));
    return raw === undefined ? undefined : parseContract("IncomingMessage", raw);
  }

  /** Open the incident for a conversation, or return the one it already has. */
  async function openIncident(key: string, input: { actor: string; reason: string; inputIds?: string[] }): Promise<{ incident: Incident; created: boolean }> {
    const canonical = await resolveConversation(key);
    const existing = await incidentFor(canonical);
    if (existing) {
      const inc = await readIncident(existing);
      if (inc) return { incident: inc, created: false };
    }
    const id = incidentIdFor(canonical);
    const stamp = at();
    const incident = parseContract("Incident", {
      schemaVersion: 1,
      incidentId: id,
      conversationKeys: [canonical],
      state: "new",
      stateVersion: 1,
      createdAt: stamp,
      updatedAt: stamp,
      history: [
        { schemaVersion: 1, from: "new", to: "new", actor: input.actor, at: stamp, reason: input.reason, inputIds: input.inputIds ?? [], outputIds: [], stateVersion: 1 },
      ],
    });
    const created = await create(kv, k.incident(id), toJson(incident));
    await updateKey(kv, k.conv(canonical), (cur) => (cur === undefined ? { write: id, result: undefined } : { result: undefined }));
    await updateKey(kv, k.index(), (cur) => {
      const ids = Array.isArray(cur) ? (cur as string[]) : [];
      return ids.includes(id) ? { result: undefined } : { write: [...ids, id], result: undefined };
    });
    return { incident: created ? incident : ((await readIncident(id)) as Incident), created };
  }

  /**
   * Apply one lifecycle transition. A request whose idempotencyKey is
   * already in the history returns the current incident unchanged, so a
   * replayed event never transitions twice.
   */
  async function transition(id: string, req: Omit<TransitionRequest, "at">): Promise<{ incident: Incident; applied: boolean }> {
    let applied = false;
    const incident = await mutate(id, null, (inc) => {
      if (req.idempotencyKey && inc.history.some((h) => h.idempotencyKey === req.idempotencyKey)) return undefined;
      applied = true;
      return applyTransition(inc, { ...req, at: at() }).incident;
    });
    return { incident, applied };
  }

  /**
   * Let one more conversation resolve to an incident (a merged top-level
   * message). A conversation that already has another incident is left
   * alone and reported back; merging two incidents needs the owner.
   */
  async function attachConversation(id: string, key: string): Promise<{ attached: boolean; conflict?: string }> {
    const canonical = await resolveConversation(key);
    const owner = await updateKey(kv, k.conv(canonical), (cur) => (cur === undefined ? { write: id, result: id } : { result: cur as string }));
    if (owner !== id) return { attached: false, conflict: owner };
    await mutate(id, null, (inc) =>
      inc.conversationKeys.includes(canonical)
        ? undefined
        : { ...inc, conversationKeys: [...inc.conversationKeys, canonical], stateVersion: inc.stateVersion + 1, updatedAt: at() },
    );
    return { attached: true };
  }

  /** Record the project resolution. Same value again is a no-op. */
  async function setProject(id: string, project: Incident["project"], expectedVersion: number): Promise<Incident> {
    return mutate(id, expectedVersion, (inc) =>
      inc.project.status === project.status && inc.project.project === project.project
        ? undefined
        : { ...inc, project, stateVersion: inc.stateVersion + 1, updatedAt: at() },
    );
  }

  /** Take the investigation lease before running model work. */
  async function claimInvestigation(id: string, expectedVersion: number, leaseMs: number): Promise<Incident> {
    return mutate(id, expectedVersion, (inc) => {
      if (inc.state !== "investigating") throw new Error(`incident ${id} is ${inc.state}, not investigating`);
      const until = new Date(now().getTime() + leaseMs).toISOString();
      return { ...inc, lease: { holder, until }, stateVersion: inc.stateVersion + 1, updatedAt: at() };
    });
  }

  /**
   * Non-terminal incidents this process should pick up after a restart:
   * resumable states, except investigations whose lease is still held by
   * a live holder. `needs_input` waits for the owner and is not listed.
   */
  async function listResumable(): Promise<Incident[]> {
    const ids = await kv.get(k.index());
    const out: Incident[] = [];
    for (const id of Array.isArray(ids) ? (ids as string[]) : []) {
      const inc = await readIncident(id);
      if (!inc || !RESUMABLE_STATES.includes(inc.state)) continue;
      const lease = inc.lease;
      if (inc.state === "investigating" && lease && lease.holder !== holder && Date.parse(lease.until) > now().getTime()) continue;
      out.push(inc);
    }
    return out.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.incidentId.localeCompare(b.incidentId));
  }

  /** Incidents currently in one of `states`, oldest first. Read-only. */
  async function listByState(states: readonly Incident["state"][]): Promise<Incident[]> {
    const ids = await kv.get(k.index());
    const out: Incident[] = [];
    for (const id of Array.isArray(ids) ? (ids as string[]) : []) {
      const inc = await readIncident(id);
      if (inc && states.includes(inc.state)) out.push(inc);
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.incidentId.localeCompare(b.incidentId));
  }

  /** Evidence is immutable: the same id with different content is refused. */
  async function saveEvidence(input: unknown): Promise<{ evidence: EvidenceItem; created: boolean }> {
    const item = parseContract("EvidenceItem", input);
    return updateKey<{ evidence: EvidenceItem; created: boolean }>(kv, k.evidence(item.evidenceId), (cur) => {
      if (cur === undefined) return { write: toJson(item), result: { evidence: item, created: true } };
      const stored = parseContract("EvidenceItem", cur);
      if (hashOf(stored) !== hashOf(item)) throw new Error(`evidence ${item.evidenceId} is immutable`);
      return { result: { evidence: stored, created: false } };
    });
  }

  /** Remember which stored messages an incident was built from (append-only, deduplicated). */
  async function addIncidentMessages(incidentId: string, chatId: string, messageIds: string[]): Promise<void> {
    await updateKey(kv, k.incMessages(incidentId), (cur) => {
      const have = Array.isArray(cur) ? (cur as { chatId: string; messageId: string }[]) : [];
      const fresh = messageIds.filter((id) => !have.some((h) => h.chatId === chatId && h.messageId === id)).map((messageId) => ({ chatId, messageId }));
      return fresh.length === 0 ? { result: undefined } : { write: toJson([...have, ...fresh]), result: undefined };
    });
  }

  async function incidentMessages(incidentId: string): Promise<IncomingMessage[]> {
    const refs = await kv.get(k.incMessages(incidentId));
    const out: IncomingMessage[] = [];
    for (const r of Array.isArray(refs) ? (refs as { chatId: string; messageId: string }[]) : []) {
      const m = await getMessage(r.chatId, r.messageId);
      if (m) out.push(m);
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.messageId.localeCompare(b.messageId));
  }

  async function getEvidence(evidenceId: string): Promise<EvidenceItem | undefined> {
    const raw = await kv.get(k.evidence(evidenceId));
    return raw === undefined ? undefined : parseContract("EvidenceItem", raw);
  }

  async function attachEvidence(id: string, evidenceIds: string[], expectedVersion: number): Promise<Incident> {
    return mutate(id, expectedVersion, (inc) => {
      const merged = [...new Set([...inc.evidenceIds, ...evidenceIds])];
      if (merged.length === inc.evidenceIds.length) return undefined;
      return { ...inc, evidenceIds: merged, stateVersion: inc.stateVersion + 1, updatedAt: at() };
    });
  }

  async function getReport(incidentId: string, version: number): Promise<PersonalReport | undefined> {
    const raw = await kv.get(k.report(incidentId, version));
    return raw === undefined ? undefined : parseContract("PersonalReport", raw);
  }

  /**
   * Save a report version. Content identical to the latest report keeps
   * its version (no new report, so no new delivery).
   */
  async function saveReport(incidentId: string, draft: ReportDraft, expectedVersion: number): Promise<{ report: PersonalReport; created: boolean; incident: Incident }> {
    const contentHash = hashOf({ ...draft, incidentId });
    const current = await readIncident(incidentId);
    if (!current) throw new Error(`unknown incident ${incidentId}`);
    if (current.reportVersion > 0) {
      const latest = await getReport(incidentId, current.reportVersion);
      if (latest?.contentHash === contentHash) return { report: latest, created: false, incident: current };
    }
    if (current.stateVersion !== expectedVersion) throw new StaleVersionError(expectedVersion, current.stateVersion);
    const reportVersion = current.reportVersion + 1;
    const report = parseContract("PersonalReport", {
      ...draft,
      schemaVersion: 1,
      incidentId,
      reportVersion,
      contentHash,
      createdAt: at(),
    });
    // The report key is not live until the incident points at it, so an
    // orphan from a crashed earlier attempt may be replaced.
    await kv.put(k.report(incidentId, reportVersion), toJson(report));
    const incident = await mutate(incidentId, expectedVersion, (inc) => ({
      ...inc,
      reportVersion,
      stateVersion: inc.stateVersion + 1,
      updatedAt: at(),
    }));
    return { report, created: true, incident };
  }

  /**
   * Claim the right to send one report version to one recipient. Only the
   * first claim wins; a send marked failed may be claimed again.
   */
  async function claimDelivery(incidentId: string, reportVersion: number, recipient: string): Promise<{ claimed: boolean; key: string }> {
    const key = deliveryKey(incidentId, reportVersion, recipient);
    const claimed = await updateKey(kv, k.delivery(key), (cur) => {
      const status = (cur as { status?: string } | undefined)?.status;
      if (cur !== undefined && status !== "failed") return { result: false };
      return { write: toJson({ incidentId, reportVersion, recipient, status: "claimed", at: at() }), result: true };
    });
    return { claimed, key };
  }

  async function finishDelivery(key: string, outcome: { ok: true; externalId?: string } | { ok: false; error: string }): Promise<void> {
    await updateKey(kv, k.delivery(key), (cur) => {
      if (cur === undefined) throw new Error(`delivery ${key} was never claimed`);
      const status = outcome.ok ? "sent" : "failed";
      return { write: toJson({ ...(cur as object), ...outcome, status, finishedAt: at() }), result: undefined };
    });
  }

  async function getDelivery(key: string): Promise<{ status: string } | undefined> {
    return (await kv.get(k.delivery(key))) as { status: string } | undefined;
  }

  /** Long-term knowledge goes to its own namespace; workflow state never reads it. */
  async function proposeKnowledge(input: unknown): Promise<{ proposal: KnowledgeProposal; created: boolean }> {
    const proposal = parseContract("KnowledgeProposal", input);
    if (proposal.status !== "proposed") throw new Error("a new knowledge entry must start as proposed");
    const created = await create(kv, k.proposal(proposal.proposalId), toJson(proposal));
    return { proposal, created };
  }

  return {
    holder,
    ingest,
    getMessage,
    saveBatch,
    getBatch,
    setBatchStatus,
    claimBatch,
    releaseBatch,
    listOpenBatches,
    getSignal,
    recordSignal,
    getThread,
    updateThread,
    listThreads,
    linkThread,
    resolveConversation,
    incidentFor,
    openIncident,
    getIncident: readIncident,
    transition,
    claimInvestigation,
    setProject,
    attachConversation,
    listResumable,
    listByState,
    saveEvidence,
    getEvidence,
    addIncidentMessages,
    incidentMessages,
    attachEvidence,
    saveReport,
    getReport,
    claimDelivery,
    finishDelivery,
    getDelivery,
    proposeKnowledge,
  };
}

export type IncidentStore = ReturnType<typeof createIncidentStore>;
export const STORE_KEYS = k;
