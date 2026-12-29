import { z } from "zod/v4";
import { redactSecrets } from "./redact";
import type { EvidenceItem, Incident, IncomingMessage } from "../contracts";

/**
 * One read-only source of evidence. A branch never throws into the
 * coordinator: every failure becomes an EvidenceItem that says what is
 * missing, so a missing source is never read as a conclusion.
 */
export const BRANCH_IDS = ["lark", "meegle", "prd", "source", "log", "image", "grafana", "challenge"] as const;
export type BranchId = (typeof BRANCH_IDS)[number];

export const DEFAULT_BRANCH_TIMEOUT_MS = 120_000;
export const DEFAULT_BRANCH_RETRIES = 1;

export type BranchContext = {
  incident: Incident;
  messages: readonly IncomingMessage[];
  project?: string;
  /** Evidence already collected for this incident by earlier branches (thread, images, PRD...). */
  evidence?: readonly EvidenceItem[];
  signal: AbortSignal;
};

export const Finding = z.object({
  source: z.string().min(1),
  excerpt: z.string(),
  reference: z.string().optional(),
  provenance: z.string().min(1),
  freshness: z.enum(["live", "cached", "stale", "unknown"]).default("unknown"),
  status: z.enum(["success", "conflict"]).default("success"),
  environment: z.string().optional(),
});
export type Finding = z.infer<typeof Finding>;

export type Branch = {
  id: BranchId;
  timeoutMs?: number;
  retries?: number;
  /** Read-only by contract. Return findings; throw to signal failure. */
  run(ctx: BranchContext): Promise<unknown>;
};

export class BranchTimeout extends Error {
  constructor(readonly ms: number) {
    super(`branch timed out after ${ms}ms`);
    this.name = "BranchTimeout";
  }
}

/** The source cannot be reached from this runtime at all. Evidence is missing, not wrong; never retried. */
export class BranchUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BranchUnavailable";
  }
}

const NOT_FOUND = /WorkItemNotFound|was not found|not found/i;
const UNAUTHORIZED = /unauthori[sz]ed|forbidden|\b40[13]\b|invalid token|missing token|token (?:expired|required)|MEEGLE_MCP_TOKEN/i;

export function describeFailure(error: unknown): { status: "missing" | "error"; reason: string } {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof BranchUnavailable) return { status: "missing", reason: `unavailable: ${message}` };
  if (error instanceof BranchTimeout) return { status: "missing", reason: `timeout: ${message}` };
  if (NOT_FOUND.test(message)) return { status: "missing", reason: `not found: ${message}` };
  if (UNAUTHORIZED.test(message)) return { status: "missing", reason: `unauthorized: ${message}` };
  return { status: "error", reason: message };
}

export function evidenceId(incidentId: string, investigationVersion: number, branch: BranchId, index: number): string {
  return `${evidencePrefix(incidentId, investigationVersion, branch)}${index}`;
}
export function evidencePrefix(incidentId: string, investigationVersion: number, branch: BranchId): string {
  return `ev:${incidentId}:v${investigationVersion}:${branch}:`;
}

async function withTimeout<T>(ms: number, parent: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctl = new AbortController();
  const onParent = () => ctl.abort();
  parent?.addEventListener("abort", onParent, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(ctl.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          ctl.abort();
          reject(new BranchTimeout(ms));
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    parent?.removeEventListener("abort", onParent);
  }
}

export type RunBranchInput = {
  branch: Branch;
  incident: Incident;
  messages: readonly IncomingMessage[];
  project?: string;
  evidence?: readonly EvidenceItem[];
  now: () => Date;
  abort?: AbortSignal;
};

/** Run one branch with timeout and retry cap. Always returns at least one evidence item. */
export async function runBranch(input: RunBranchInput): Promise<EvidenceItem[]> {
  const { branch, incident } = input;
  const attempts = 1 + Math.max(0, branch.retries ?? DEFAULT_BRANCH_RETRIES);
  const timeoutMs = branch.timeoutMs ?? DEFAULT_BRANCH_TIMEOUT_MS;
  const base = { schemaVersion: 1 as const, type: branch.id };
  const make = (index: number, fields: Omit<EvidenceItem, "schemaVersion" | "evidenceId" | "type" | "retrievedAt" | "scope">, environment?: string): EvidenceItem => ({
    ...base,
    scope: { ...(input.project ? { project: input.project } : {}), ...(environment ? { environment } : {}) },
    evidenceId: evidenceId(incident.incidentId, incident.investigationVersion, branch.id, index),
    retrievedAt: input.now().toISOString(),
    ...fields,
    excerpt: redactSecrets(fields.excerpt),
  });

  let last: { status: "missing" | "error"; reason: string } = { status: "error", reason: "branch did not run" };
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (input.abort?.aborted) {
      last = { status: "missing", reason: "cancelled before the branch finished" };
      break;
    }
    try {
      const raw = await withTimeout(timeoutMs, input.abort, (signal) =>
        branch.run({ incident, messages: input.messages, project: input.project, evidence: input.evidence, signal }),
      );
      const parsed = z.array(Finding).safeParse(raw);
      if (!parsed.success) {
        last = { status: "error", reason: `malformed output: ${parsed.error.issues[0]?.message ?? "invalid"}` };
        break; // a bad shape will not fix itself on retry
      }
      if (parsed.data.length === 0) {
        return [make(0, { source: branch.id, excerpt: "no findings: the branch found nothing in this incident to look up", provenance: `${branch.id} branch`, freshness: "unknown", status: "missing" })];
      }
      return parsed.data.map((f, i) =>
        make(i, {
          source: f.source,
          excerpt: f.excerpt,
          reference: f.reference,
          provenance: f.provenance,
          freshness: f.freshness,
          status: f.status,
        }, f.environment),
      );
    } catch (error) {
      last = describeFailure(error);
      if (last.status === "missing" && /^(unauthorized|unavailable|not found)/.test(last.reason)) break; // retry cannot grant access
    }
  }
  return [make(0, { source: branch.id, excerpt: last.reason, provenance: `${branch.id} branch failure`, freshness: "unknown", status: last.status })];
}
