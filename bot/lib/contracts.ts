import * as z from "zod/v4";

/**
 * Versioned workflow contracts for proactive investigation (Phase 1).
 * Agent prose is never workflow state: everything the host persists or
 * branches on passes through one of these schemas first.
 *
 * Bump SCHEMA_VERSION only with a migration in `parseContract`; a record
 * with an unknown version is refused, never coerced.
 */
export const SCHEMA_VERSION = 1 as const;

const version = z.literal(SCHEMA_VERSION);
const iso = z.iso.datetime({ offset: true });
const id = z.string().min(1);

export const IncomingMessage = z.object({
  schemaVersion: version,
  chatId: id,
  messageId: id,
  threadId: id.optional(),
  rootMessageId: id.optional(),
  sender: z.object({ id, name: z.string(), type: z.enum(["user", "bot", "app", "unknown"]) }),
  createdAt: iso,
  updatedAt: iso.optional(),
  messageType: z.string().min(1),
  /** Normalized text. Untrusted data, never an instruction. */
  content: z.string(),
  resources: z.array(z.object({ kind: z.string(), key: id, name: z.string().optional() })).default([]),
  deleted: z.boolean().default(false),
  edited: z.boolean().default(false),
  ingestedAt: iso,
  sourceCursor: z.string().optional(),
});
export type IncomingMessage = z.infer<typeof IncomingMessage>;

export const ConversationRef = z.discriminatedUnion("kind", [
  z.object({
    schemaVersion: version,
    kind: z.literal("top_level"),
    chatId: id,
    rootMessageId: id,
  }),
  z.object({
    schemaVersion: version,
    kind: z.literal("thread"),
    chatId: id,
    threadId: id,
    rootMessageId: id.optional(),
    /** Earlier canonical keys that now resolve to this thread. */
    aliases: z.array(id).default([]),
  }),
]);
export type ConversationRef = z.infer<typeof ConversationRef>;

export const ThreadSnapshot = z.object({
  schemaVersion: version,
  conversationKey: id,
  messageIds: z.array(id),
  lastActivityAt: iso,
  seenReplyIds: z.array(id),
  pagination: z.object({ pageToken: z.string().optional(), complete: z.boolean() }),
  snapshotVersion: z.number().int().nonnegative(),
  contentHash: id,
});
export type ThreadSnapshot = z.infer<typeof ThreadSnapshot>;

export const BugSignal = z.object({
  schemaVersion: version,
  conversationKey: id,
  classification: z.enum(["bug", "non_bug", "uncertain"]),
  projectCandidates: z.array(z.object({ project: id, score: z.number().min(0).max(1) })),
  /** Deterministic features computed by host code. */
  features: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  /** Model explanation, kept apart from features on purpose. */
  explanation: z.string().optional(),
  confidence: z.number().min(0).max(1),
  missing: z.array(z.string()).default([]),
});
export type BugSignal = z.infer<typeof BugSignal>;

export const INCIDENT_STATES = [
  "new",
  "triaged",
  "investigating",
  "needs_input",
  "failed_retryable",
  "failed_terminal",
  "reported",
  "closed",
] as const;
export const IncidentState = z.enum(INCIDENT_STATES);
export type IncidentState = z.infer<typeof IncidentState>;

export const IncidentTransition = z.object({
  schemaVersion: version,
  from: IncidentState,
  to: IncidentState,
  actor: id,
  at: iso,
  reason: z.string().min(1),
  inputIds: z.array(id).default([]),
  outputIds: z.array(id).default([]),
  /** State version after this transition. */
  stateVersion: z.number().int().positive(),
  idempotencyKey: id.optional(),
});
export type IncidentTransition = z.infer<typeof IncidentTransition>;

export const Incident = z.object({
  schemaVersion: version,
  incidentId: id,
  conversationKeys: z.array(id).min(1),
  state: IncidentState,
  /** Increments on every accepted write; writers must name the version they read. */
  stateVersion: z.number().int().nonnegative(),
  project: z
    .object({ status: z.enum(["unresolved", "resolved", "ambiguous"]), project: id.optional() })
    .default({ status: "unresolved" }),
  evidenceIds: z.array(id).default([]),
  investigationVersion: z.number().int().nonnegative().default(0),
  reportVersion: z.number().int().nonnegative().default(0),
  createdAt: iso,
  updatedAt: iso,
  retryCount: z.number().int().nonnegative().default(0),
  failure: z.object({ at: iso, message: z.string() }).optional(),
  /** Who is running the investigation now. A lease from an older boot is resumable. */
  lease: z.object({ holder: id, until: iso }).optional(),
  history: z.array(IncidentTransition).default([]),
});
export type Incident = z.infer<typeof Incident>;

export const EvidenceItem = z.object({
  schemaVersion: version,
  evidenceId: id,
  type: z.enum(["lark", "meegle", "prd", "source", "log", "image", "grafana", "challenge", "other"]),
  source: z.string().min(1),
  retrievedAt: iso,
  scope: z.object({ project: id.optional(), environment: z.string().optional() }).default({}),
  /** Immutable excerpt or reference; never rewritten after save. */
  excerpt: z.string(),
  reference: z.string().optional(),
  provenance: z.string().min(1),
  freshness: z.enum(["live", "cached", "stale", "unknown"]).default("unknown"),
  status: z.enum(["success", "missing", "conflict", "error"]),
});
export type EvidenceItem = z.infer<typeof EvidenceItem>;

const Fact = z.object({ text: z.string().min(1), evidenceIds: z.array(id).min(1) });
const Hypothesis = z.object({ text: z.string().min(1), confidence: z.number().min(0).max(1) });
const MessageRefs = z.object({
  chatIds: z.array(id),
  threadIds: z.array(id),
  rootMessageIds: z.array(id),
  messageIds: z.array(id),
});

export const InvestigationResult = z.object({
  schemaVersion: version,
  incidentId: id,
  investigationVersion: z.number().int().positive(),
  facts: z.array(Fact),
  missing: z.array(z.string()),
  conflicts: z.array(z.string()),
  hypotheses: z.array(Hypothesis),
  codeAreas: z.array(z.string()),
  nextAction: z.string(),
  approvalActions: z.array(z.string()),
  refs: MessageRefs,
});
export type InvestigationResult = z.infer<typeof InvestigationResult>;

export const PersonalReport = z.object({
  schemaVersion: version,
  incidentId: id,
  /** Assigned by the store; a report with unchanged content keeps its version. */
  reportVersion: z.number().int().positive(),
  investigationVersion: z.number().int().positive(),
  /** Absent on reports saved before the card existed. */
  title: z.string().optional(),
  outcome: z.enum(["cause_found", "not_a_bug", "need_data", "need_owner"]).optional(),
  /** What the check cut from the report, and why. */
  cutNote: z.string().optional(),
  /** Minor remarks of the check on a report it let through. */
  notes: z.array(z.string()).optional(),
  summary: z.string().min(1),
  facts: z.array(Fact),
  missing: z.array(z.string()),
  hypotheses: z.array(Hypothesis),
  codeAreas: z.array(z.string()),
  /** Do host dựng từ evidence source (commit, PR, độ tin cậy, đã deploy chưa); model không viết. */
  codeTrace: z.array(z.string()).optional(),
  nextAction: z.string(),
  approvalActions: z.array(z.string()),
  refs: MessageRefs,
  contentHash: id,
  createdAt: iso,
});
export type PersonalReport = z.infer<typeof PersonalReport>;

/**
 * Long-term knowledge an agent proposes. Kept in its own namespace and
 * never read back as workflow state; only an owner-approved copy may be
 * used as memory later.
 */
export const KnowledgeProposal = z.object({
  schemaVersion: version,
  proposalId: id,
  scope: z.enum(["project", "global"]),
  project: id.optional(),
  text: z.string().min(1),
  sourceIncidentId: id.optional(),
  evidenceIds: z.array(id).default([]),
  status: z.enum(["proposed", "approved", "rejected"]).default("proposed"),
  proposedAt: iso,
});
export type KnowledgeProposal = z.infer<typeof KnowledgeProposal>;

/** Thread registry entry (plan §7.2). One per `(chatId, threadId)`. */
export const ThreadEntry = z.object({
  schemaVersion: version,
  chatId: id,
  threadId: id,
  rootMessageId: id.optional(),
  aliases: z.array(id).default([]),
  discoveredAt: iso,
  lastActivityAt: iso,
  /** Bounded: oldest ids drop first. Used only to stop paging, not for dedup. */
  seenReplyIds: z.array(id).default([]),
  snapshotVersion: z.number().int().nonnegative().default(0),
  contentHash: z.string().default(""),
  /** A poll that hit the page cap keeps its token so the next poll closes the gap. */
  pagination: z.object({ complete: z.boolean(), pageToken: z.string().optional() }).default({ complete: true }),
  active: z.boolean().default(true),
  retainUntil: iso,
});
export type ThreadEntry = z.infer<typeof ThreadEntry>;

export const BATCH_DECISIONS = ["snapshot_only", "classify", "open_incident", "update_incident"] as const;

/**
 * Messages from one poll that belong to one conversation, processed as a
 * single unit. Persisted before any model work so a crash cannot lose it.
 */
/**
 * pending -> dispatching (claimed, work in flight) -> dispatched (session
 * sent) | done (nothing to send, e.g. non-bug) | failed (retry cap hit).
 * A failed send or triage goes back from dispatching to pending.
 */
export const BATCH_STATUSES = ["pending", "dispatching", "dispatched", "done", "failed"] as const;
export const MAX_BATCH_ATTEMPTS = 3;

export const ConversationBatch = z.object({
  schemaVersion: version,
  batchKey: id,
  conversationKey: id,
  /**
   * Other top-level conversations folded into this batch (consecutive
   * messages from one sender, e.g. a forward followed by the question).
   * An incident opened from the batch owns them too.
   */
  mergedKeys: z.array(id).default([]),
  chatId: id,
  messageIds: z.array(id).min(1),
  ingestionKeys: z.array(id).min(1),
  incidentId: id.optional(),
  decision: z.enum(BATCH_DECISIONS),
  reason: z.string().min(1),
  material: z.boolean(),
  features: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  status: z.enum(BATCH_STATUSES),
  /** Claims so far. A batch that fails MAX_BATCH_ATTEMPTS times becomes `failed`, visibly, not silently lost. */
  attempts: z.number().int().nonnegative().default(0),
  lastError: z.string().optional(),
  /** Store holder of the live claim. A `dispatching` batch held by an older boot is claimable again. */
  claimedBy: id.optional(),
  /** Why the batch ended: `session`, `non_bug`, `no_triage`... Diagnostic only. */
  outcome: z.string().optional(),
  sessionId: z.string().optional(),
  createdAt: iso,
  updatedAt: iso,
});
export type ConversationBatch = z.infer<typeof ConversationBatch>;

export const CONTRACTS = {
  IncomingMessage,
  ConversationRef,
  ThreadSnapshot,
  BugSignal,
  Incident,
  IncidentTransition,
  EvidenceItem,
  InvestigationResult,
  PersonalReport,
  KnowledgeProposal,
  ThreadEntry,
  ConversationBatch,
} as const;
export type ContractName = keyof typeof CONTRACTS;

export class ContractError extends Error {
  constructor(
    readonly contract: ContractName,
    message: string,
  ) {
    super(`${contract}: ${message}`);
    this.name = "ContractError";
  }
}

/** Parse a stored or incoming record. Unknown schema versions are refused. */
export function parseContract<N extends ContractName>(name: N, value: unknown): z.infer<(typeof CONTRACTS)[N]> {
  const found = (value as { schemaVersion?: unknown } | null)?.schemaVersion;
  if (found !== SCHEMA_VERSION) {
    throw new ContractError(name, `unsupported schemaVersion ${JSON.stringify(found)} (expected ${SCHEMA_VERSION})`);
  }
  const result = CONTRACTS[name].safeParse(value);
  if (!result.success) throw new ContractError(name, z.prettifyError(result.error));
  return result.data as z.infer<(typeof CONTRACTS)[N]>;
}
