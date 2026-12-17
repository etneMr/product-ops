import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";

/**
 * The load limits for Loki, enforced by the host before anything is sent. DevOps has limits of
 * its own whose values are unknown, so these are deliberately low and a limit error stops the lookup.
 */
export const MIN = 60_000;
/** Longest window one log query may cover. */
export const SLICE = 10 * MIN;
/** Above this many bytes (by the index stats) the window is halved, then refused. */
export const MAX_BYTES = 100 * 1024 * 1024;
export const SEARCH_CALLS = 6;
/** A followed request spans about a minute, so these are much cheaper than a search. */
export const TRACE_CALLS = 4;
const BUDGET_TTL = 5 * MIN;
const MIN_GAP = 1_000;

const SELECTOR = /^\{cluster="prod",namespace(?:="[a-z0-9-]+"|=~"[a-z0-9-]+\|[a-z0-9-]+")\}/;
const FILTER = /^ (?:(\|=) "(?:\\.|[^"\\])*"|(\|~) "[\w-]+(?:\|[\w-]+)*"|!= "gray-check")/;

export function selectorFor(namespaces: readonly string[]): string {
  const ns = namespaces.length === 1 ? `="${namespaces[0]}"` : `=~"${namespaces.join("|")}"`;
  return `{cluster="prod",namespace${ns}}`;
}

/** Throws unless the query is a narrow log query: prod, one or two named services, a literal filter, at most 10 minutes. */
export function assertCheap(logql: string, from: number, to: number): void {
  const refuse = (why: string): never => {
    throw new Error(`query bị chặn (${why}): ${logql.slice(0, 200)}`);
  };
  const selector = SELECTOR.exec(logql)?.[0] ?? refuse('selector phải là cluster="prod" và 1–2 namespace cụ thể');
  let rest = logql.slice(selector.length);
  let filtered = false;
  while (rest) {
    const hit = FILTER.exec(rest) ?? refuse("chỉ được lọc chữ, không metric, không regex tự do");
    filtered ||= Boolean(hit[1] || hit[2]);
    rest = rest.slice(hit[0].length);
  }
  if (!filtered) refuse("thiếu lọc theo id hoặc sự kiện");
  if (!(to > from && to - from <= SLICE)) refuse("cửa sổ phải lớn hơn 0 và tối đa 10 phút");
}

export function isLimitError(message: string): boolean {
  return /\b429\b|too many (?:outstanding )?requests|too many bytes|rate.?limit|limit(?:s)? (?:exceeded|reached)|exceeds? (?:the )?(?:\w+ )?limit|max(?:imum)? (?:of )?(?:query|series|entries|bytes|streams|chunks)|query (?:too large|length)/i.test(message);
}

export function isTimeout(message: string): boolean {
  return /timed out|timeout|deadline exceeded/i.test(message);
}

export type Gate = <T>(work: () => Promise<T>, signal?: AbortSignal) => Promise<T>;

/** One call at a time, spaced out. The default gate is shared by the whole process. */
export function createGate(minGapMs = MIN_GAP): Gate {
  let tail: Promise<unknown> = Promise.resolve();
  let last = 0;
  return <T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
    const result = tail.then(async () => {
      signal?.throwIfAborted();
      const wait = last + minGapMs - Date.now();
      if (wait > 0) await new Promise((done) => setTimeout(done, wait));
      try {
        return await work();
      } finally {
        last = Date.now();
      }
    });
    tail = result.catch(() => {});
    return result;
  };
}

export const sharedGate = createGate();

export type Budget = { search: number; trace: number };
export const newBudget = (): Budget => ({ search: SEARCH_CALLS, trace: TRACE_CALLS });

const budgets = new Map<string, { budget: Budget; until: number }>();

/** One budget per conversation: repeated tool calls for the same question share it. */
export function budgetFor(key: string, now = Date.now()): Budget {
  for (const [k, v] of budgets) if (v.until <= now) budgets.delete(k);
  const held = budgets.get(key) ?? { budget: newBudget(), until: now + BUDGET_TTL };
  budgets.set(key, held);
  return held.budget;
}

export type AuditEntry = { at: string; tool: string; logql: string; from: string; to: string; ms: number; rows?: number; bytes?: number; error?: string };
export type Audit = (entry: AuditEntry) => void;

/** What was actually sent to Grafana, for DevOps to review. A failed write never fails the lookup. */
export const fileAudit: Audit = (entry) => {
  try {
    const dir = path.join(process.cwd(), ".agent-serve");
    mkdirSync(dir, { recursive: true });
    appendFileSync(path.join(dir, "grafana-audit.jsonl"), `${JSON.stringify(entry)}\n`);
  } catch {
    /* the audit file is best effort */
  }
};
