import type { Incident, IncidentState, IncidentTransition } from "./contracts";

/**
 * Deterministic incident lifecycle. Host code owns every transition; a
 * model may only propose one. See docs/plans/proactive-investigation.md §5.
 */
export const TRANSITIONS: Readonly<Record<IncidentState, readonly IncidentState[]>> = {
  new: ["triaged", "closed"],
  triaged: ["investigating", "needs_input", "closed"],
  investigating: ["needs_input", "failed_retryable", "failed_terminal", "reported"],
  needs_input: ["investigating", "closed"],
  failed_retryable: ["investigating", "failed_terminal"],
  failed_terminal: [],
  reported: ["investigating", "closed"],
  closed: [],
};

export const TERMINAL_STATES: readonly IncidentState[] = ["failed_terminal", "closed"];
/** States a restarted process picks up on its own. `needs_input` waits for the owner. */
export const RESUMABLE_STATES: readonly IncidentState[] = ["new", "triaged", "investigating", "failed_retryable"];
export const MAX_RETRIES = 3;

export class InvalidTransitionError extends Error {
  constructor(
    readonly from: IncidentState,
    readonly to: IncidentState,
    detail = "",
  ) {
    super(`invalid transition ${from} -> ${to}${detail ? `: ${detail}` : ""}`);
    this.name = "InvalidTransitionError";
  }
}

export class StaleVersionError extends Error {
  constructor(
    readonly expected: number,
    readonly actual: number,
  ) {
    super(`stale write: expected stateVersion ${expected}, found ${actual}`);
    this.name = "StaleVersionError";
  }
}

export type TransitionRequest = {
  to: IncidentState;
  actor: string;
  reason: string;
  /** The stateVersion the caller read. Required: blind writes are refused. */
  expectedVersion: number;
  at: string;
  inputIds?: string[];
  outputIds?: string[];
  idempotencyKey?: string;
  failure?: string;
};

export function canTransition(from: IncidentState, to: IncidentState): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Pure: returns the next incident and the audit record, or throws. */
export function applyTransition(incident: Incident, req: TransitionRequest): { incident: Incident; record: IncidentTransition } {
  if (incident.stateVersion !== req.expectedVersion) throw new StaleVersionError(req.expectedVersion, incident.stateVersion);
  if (!canTransition(incident.state, req.to)) throw new InvalidTransitionError(incident.state, req.to);
  if (!req.reason.trim()) throw new InvalidTransitionError(incident.state, req.to, "reason is required");

  let retryCount = incident.retryCount;
  if (req.to === "failed_retryable") {
    if (retryCount >= MAX_RETRIES) {
      throw new InvalidTransitionError(incident.state, req.to, `retry cap ${MAX_RETRIES} reached; use failed_terminal`);
    }
    retryCount += 1;
  }
  if (req.to === "failed_retryable" || req.to === "failed_terminal") {
    if (!req.failure?.trim()) throw new InvalidTransitionError(incident.state, req.to, "failure detail is required");
  }

  const stateVersion = incident.stateVersion + 1;
  const record: IncidentTransition = {
    schemaVersion: 1,
    from: incident.state,
    to: req.to,
    actor: req.actor,
    at: req.at,
    reason: req.reason,
    inputIds: req.inputIds ?? [],
    outputIds: req.outputIds ?? [],
    stateVersion,
    ...(req.idempotencyKey ? { idempotencyKey: req.idempotencyKey } : {}),
  };
  const next: Incident = {
    ...incident,
    state: req.to,
    stateVersion,
    retryCount: req.to === "reported" ? 0 : retryCount,
    investigationVersion: req.to === "investigating" ? incident.investigationVersion + 1 : incident.investigationVersion,
    updatedAt: req.at,
    failure: req.failure ? { at: req.at, message: req.failure } : req.to === "investigating" ? incident.failure : undefined,
    // Leaving `investigating` releases the lease.
    lease: req.to === "investigating" ? incident.lease : undefined,
    history: [...incident.history, record],
  };
  return { incident: next, record };
}
