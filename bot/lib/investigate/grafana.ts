import { readFileSync } from "node:fs";
import path from "node:path";
import {
  assertCheap, fileAudit, isLimitError, isTimeout, MAX_BYTES, MIN, newBudget, selectorFor, sharedGate, SLICE,
  type Audit, type Budget, type Gate,
} from "./grafana-guard";
import { isSpecificId, logqlString, redactLog, snowflakeTime } from "./grafana-query";
import type { McpReader } from "./branches/meegle";

/**
 * Read-only log lookup over the Grafana connection. The host owns what may be
 * queried (prod, named services, short windows, a call budget) and what comes
 * back (redacted, compacted, capped). The model chooses the service and the
 * literals to find, never the LogQL.
 */
export const GRAFANA_CONNECTION = "grafana";
/** The only Grafana tools this module calls. Both only read. */
export const GRAFANA_READ_TOOL = "Grafana-query_loki_logs";
export const GRAFANA_STATS_TOOL = "Grafana-query_loki_stats";

/** Backend services with logs worth searching. `grafana-map.json` must use these ids. */
export const GRAFANA_SERVICES = [
  "cs-agent-rpc", "cs-visitor-rpc", "cs-chat-rpc", "cs-storage-rpc", "cs-consumer-worker", "cs-job-rpc",
  "passport", "billing-rpc", "cs-helpcenter-rpc", "cs-import-export-rpc", "sequence-rpc",
] as const;

/** How far a lookup may reach when the caller did not ask for a span, and at most when they did. */
const DEFAULT_SPAN = 30 * MIN;
const MAX_SPAN = 60 * MIN;
const BEFORE_ID = 2 * MIN;
const AROUND_AT = 5 * MIN;
const SETTLED = 2 * MIN;
const CACHE_SIZE = 200;
/** A request can run for many seconds after its first line (the TCG call alone waited 10). */
const TRACE_AFTER = 30_000;
const LIMIT = 100;
const MAX_TERMS = 4;
const MAX_ROWS = 80;
const ROW_CAP = 420;

/** High-volume lines that never answer "who did what, when". */
const NOISE = /gray-check|hydrate message read state|mark_as_read|system_user_(?:search|found)|BatchResolveAgent|GetConversationViewCounts|BatchGetChatUsers/;
/** Rows worth following to the rest of their request. */
const NOTABLE = /conversation (?:created|closed)|CloseConversation|button enter|register_or_search_start|\b(?:error|warn|fatal|panic)\b/i;
/** What a report is usually about: these outrank the routine errors when space or trace follows run out. */
export const KEY_EVENT = /conversation (?:created|closed)|CloseConversation|rpc (?:status_error|biz_error)|button enter|register_or_search_start/i;
/** `trace` is the request's id; some lines also carry an unrelated `trace_id`, used only when there is no `trace`. */
const TRACE = /\btrace["'\s=:]+([0-9a-f]{32})\b/;
const TRACE_ID = /\btrace_id["'\s=:]+([0-9a-f]{32})\b/;
const CID_FIELD = /\b(?:cid|company_id)\\?["']?\s*[=:]\s*\\?["']?(\d+)/g;

/**
 * The `|= cid` filter is a substring match, so it also hits another tenant's line whose trace id or timestamp
 * contains the digits. A line naming only other tenants is dropped; so is a line naming none when the search
 * was for an event, because nothing else ties it to this tenant.
 */
function ofTenant(line: string, cid: string, needField: boolean): boolean {
  const named = [...line.matchAll(CID_FIELD)].map((m) => m[1]);
  return named.length ? named.includes(cid) : !needField;
}
const DROP_FIELDS = new Set(["span", "trace_id", "lang", "client_ip", "@timestamp", "time", "level", "source", "pod", "x-version"]);

export type GrafanaMap = { datasource: string; services: Record<string, { namespace?: string; next: string[] }> };

export function loadGrafanaMap(root = process.cwd()): GrafanaMap {
  const raw = JSON.parse(readFileSync(path.join(root, "grafana-map.json"), "utf8")) as Partial<GrafanaMap>;
  if (!raw.datasource || !raw.services) throw new Error("grafana-map.json needs datasource and services");
  for (const [id, svc] of Object.entries(raw.services)) {
    const unknown = [id, ...(svc.next ?? [])].find((s) => !raw.services![s]);
    if (unknown) throw new Error(`grafana-map.json: ${unknown} is not listed in services`);
  }
  return { datasource: raw.datasource, services: raw.services };
}

export type LogRequest = {
  /** Backend services to search first (1–2), ids from `grafana-map.json`. */
  service: readonly string[];
  /** Ids to find (searched together), or one event name (then `cid` is required). */
  find: readonly string[];
  /** Company id; restricts every search to one tenant. */
  cid?: string;
  /** ISO time with offset that the question is about. Without it the window comes from the first snowflake id. */
  at?: string;
  /** Read the whole span: minutes on each side of `at` (max 30), or after the id was created (max 58). */
  minutes?: number;
};

export type LogRow = { time: string; namespace: string; text: string; trace?: string };
export type LogLookup = {
  window: { from: string; to: string; basis: string };
  searched: string[];
  /** Service and window of every search that was answered. */
  read: string[];
  rows: LogRow[];
  /** Rows left out by the cap. */
  dropped: number;
  /** Slices that could not be read: an empty result does not cover them. */
  gaps: string[];
  /** Set when the lookup stopped at the first lines it found, before the end of the window. */
  note?: string;
};

export type LookupDeps = {
  map?: GrafanaMap;
  now?: Date;
  signal?: AbortSignal;
  budget?: Budget;
  gate?: Gate;
  audit?: Audit;
  cache?: Map<string, Page>;
  /** Stop searching once the lines read so far (routine ones included) answer this: the budget left is for the next question. */
  enough?: (rows: readonly LogRow[]) => boolean;
};

/** The longest span this request may read, and whether the caller asked for all of it. */
export function logWindow(req: Pick<LogRequest, "find" | "at" | "minutes">, now = new Date()): { from: Date; to: Date; basis: string; whole: boolean } {
  const whole = req.minutes !== undefined;
  if (req.at) {
    if (!/(?:Z|[+-]\d{2}:?\d{2})$/.test(req.at.trim())) throw new Error("at cần có múi giờ, ví dụ 2026-12-16T10:37:20+07:00");
    const t = Date.parse(req.at);
    if (Number.isNaN(t)) throw new Error(`at không đọc được: ${req.at}`);
    const half = whole ? Math.min(Math.max(req.minutes!, 1) * MIN, MAX_SPAN / 2) : AROUND_AT;
    const to = whole ? t + half : t - half + DEFAULT_SPAN;
    return { from: new Date(t - half), to: new Date(to), basis: `quanh mốc ${new Date(t).toISOString()}`, whole };
  }
  for (const term of req.find) {
    const created = snowflakeTime(term.trim(), now);
    if (!created) continue;
    const from = created.getTime() - BEFORE_ID;
    const to = whole ? from + Math.min(Math.max(req.minutes!, 1) * MIN + BEFORE_ID, MAX_SPAN) : from + DEFAULT_SPAN;
    return { from: new Date(from), to: new Date(to), basis: `id ${term.trim()} tạo lúc ${created.toISOString()}`, whole };
  }
  throw new Error("không suy ra được thời điểm: đưa at (ISO có múi giờ) hoặc một id dạng snowflake");
}

/** One line of a service log, without the plumbing fields. Handles JSON and tab-separated zap output. */
export function compactLine(line: string): string {
  let text = line;
  if (line.startsWith("{")) {
    try {
      const o = JSON.parse(line) as Record<string, unknown>;
      const head = String(o.content ?? o.msg ?? o.Content ?? "");
      const rest = Object.entries(o)
        .filter(([k, v]) => !DROP_FIELDS.has(k) && !["content", "msg", "Content"].includes(k) && v !== "")
        .map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : String(v)}`);
      text = [head, ...rest].join(" ");
    } catch {
      /* not JSON after all */
    }
  } else {
    text = line
      .split("\t")
      .map((p) => p.trim())
      .filter((p, i) => p && !(i === 0 && /^\d{4}-\d\d-\d\dT/.test(p)) && !DROP_FIELDS.has(p.split("=")[0]!) && !/^(?:info|debug)$/.test(p))
      .join(" ");
  }
  return redactLog(text).slice(0, ROW_CAP);
}

type Stream = { labels?: { namespace?: string }; lines?: { timestamp?: string; line?: string }[] };
type Page = { rows: LogRow[]; full: boolean };

const sharedCache = new Map<string, Page>();

export async function lookupLogs(mcp: McpReader, req: LogRequest, deps: LookupDeps = {}): Promise<LogLookup> {
  const map = deps.map ?? loadGrafanaMap();
  const now = deps.now ?? new Date();
  const budget = deps.budget ?? newBudget();
  const gate = deps.gate ?? sharedGate;
  const audit = deps.audit ?? fileAudit;
  const cache = deps.cache ?? sharedCache;

  const find = [...new Set(req.find.map((t) => t.trim()).filter(Boolean))].slice(0, MAX_TERMS);
  if (find.length === 0) throw new Error("find trống");
  if (req.cid !== undefined && !/^\d{1,10}$/.test(req.cid)) throw new Error("cid phải là số");
  for (const term of find) {
    if (term.length < 6 || term.length > 128) throw new Error(`cụm cần tìm phải dài 6–128 ký tự: ${term}`);
    // A word is not specific to one customer; without a tenant it would read everyone's lines.
    if (!req.cid && !isSpecificId(term)) throw new Error(`"${term}" không phải id: cần thêm cid`);
  }
  // Several terms share one query as alternatives, so each must be a plain token; a phrase is searched alone.
  if (find.length > 1 && !find.every((t) => /^[\w-]+$/.test(t))) throw new Error("mỗi lần chỉ tìm một cụm có dấu cách; nhiều cụm thì mỗi cụm là một từ liền");
  const services = [...new Set(req.service)];
  if (services.length < 1 || services.length > 2) throw new Error("service: chọn 1 hoặc 2");
  for (const id of services) if (!map.services[id]) throw new Error(`service không tra được: ${id}`);

  const namespaceOf = (id: string) => map.services[id]!.namespace ?? id;
  const following = [...new Set(services.flatMap((id) => map.services[id]!.next))].filter((id) => !services.includes(id)).slice(0, 2);
  const tiers = [services.map(namespaceOf), following.map(namespaceOf)].filter((t) => t.length);

  const window = logWindow({ ...req, find }, now);
  const rows = new Map<string, LogRow>();
  const gaps: string[] = [];
  const read: string[] = [];
  let answered = 0;
  let failures = 0;
  let timeouts = 0;
  let stopped = false;
  /** Lines of the kinds in NOISE, set aside: they are dropped unless nothing else matched. */
  const noisy = new Map<string, LogRow>();
  const add = (found: LogRow[]) => {
    for (const row of found) (NOISE.test(row.text) ? noisy : rows).set(`${row.time}|${row.namespace}|${row.text}`, row);
  };

  const range = (from: number, to: number) => ({ startRfc3339: new Date(from).toISOString(), endRfc3339: new Date(to).toISOString() });
  /** Every call to Grafana goes through here: one at a time, and written to the audit. */
  const call = (tool: string, logql: string, from: number, to: number, args: Record<string, unknown>) =>
    gate(async () => {
      const started = Date.now();
      const entry = { at: new Date(started).toISOString(), tool, logql, from: new Date(from).toISOString(), to: new Date(to).toISOString() };
      try {
        const result = await mcp.callTool(GRAFANA_CONNECTION, tool, { datasourceUid: map.datasource, logql, ...range(from, to), ...args });
        const text = result.content.map((c) => (c.type === "text" ? (c.text ?? "") : "")).join("");
        if (result.isError) throw new Error(redactLog(text).slice(0, 300) || "Grafana returned an error");
        const body = JSON.parse(text) as { streams?: Stream[]; bytes?: number };
        audit({ ...entry, ms: Date.now() - started, ...(body.bytes !== undefined ? { bytes: body.bytes } : { rows: (body.streams ?? []).reduce((n, st) => n + (st.lines?.length ?? 0), 0) }) });
        return body;
      } catch (error) {
        audit({ ...entry, ms: Date.now() - started, error: redactLog(error instanceof Error ? error.message : String(error)).slice(0, 300) });
        throw error;
      }
    }, deps.signal);

  const fail = (label: string, error: unknown) => {
    deps.signal?.throwIfAborted();
    const message = error instanceof Error ? error.message : String(error);
    if (/unauthori[sz]ed|forbidden|\b40[13]\b/i.test(message)) throw error;
    // Trang HTML là của cổng mạng, không phải của Grafana: gọi thêm cũng bị chặn như vậy.
    if (/<!doctype html|<html/i.test(message)) throw new Error("Grafana không tới được: cổng mạng trả trang HTML thay vì dữ liệu (kiểm VPN hoặc mạng công ty)");
    failures += 1;
    gaps.push(`${label}: ${message}`);
    // Never retried: a query that timed out or hit a limit is one the server should not see again.
    if (isLimitError(message)) {
      stopped = true;
      gaps.push("Grafana báo vượt giới hạn: dừng tra.");
    } else if (isTimeout(message) && (timeouts += 1) >= 2) {
      stopped = true;
      gaps.push("2 lần timeout liên tiếp: dừng tra.");
    }
  };

  /** Widest window the index stats allow for a selector; 0 when even half a slice is too heavy. */
  const widths = new Map<string, number>();
  const width = async (selector: string, from: number, to: number): Promise<number> => {
    const known = widths.get(selector);
    if (known !== undefined) return known;
    let allowed = 0;
    for (const size of [SLICE, SLICE / 2]) {
      const stats = await call(GRAFANA_STATS_TOOL, selector, from, Math.min(to, from + size), {});
      if (typeof stats.bytes !== "number") throw new Error("không đọc được dung lượng log, không chạy query");
      if (stats.bytes <= MAX_BYTES) {
        allowed = size;
        break;
      }
    }
    widths.set(selector, allowed);
    return allowed;
  };

  // A followed trace is one request; its lines (the result, the duration) often do not name the tenant.
  const tailFor = (kind: keyof Budget) => `${req.cid && kind === "search" ? ` |= ${logqlString(req.cid)}` : ""} != "gray-check"`;
  const search = async (namespaces: string[], filter: string, from: number, to: number, kind: keyof Budget, label: string): Promise<void> => {
    const tail = tailFor(kind);
    deps.signal?.throwIfAborted();
    const selector = selectorFor(namespaces);
    try {
      if (kind === "search") {
        const allowed = await width(selector, from, to);
        if (!allowed) {
          gaps.push(`${label}: log quá lớn (hơn ${MAX_BYTES / 1024 / 1024} MB trong 5 phút), không chạy`);
          return;
        }
        if (to - from > allowed) {
          gaps.push(`${label}: log lớn, chỉ đọc ${allowed / MIN} phút đầu`);
          to = from + allowed;
        }
      }
      const logql = `${selector}${filter}${tail}`;
      assertCheap(logql, from, to);
      const key = `${map.datasource}|${logql}|${from}|${to}`;
      let page = cache.get(key);
      if (!page) {
        if (budget[kind] <= 0) {
          gaps.push(`${label}: hết ngân sách query, chưa đọc`);
          if (kind === "search") stopped = true;
          return;
        }
        budget[kind] -= 1;
        const body = await call(GRAFANA_READ_TOOL, logql, from, to, { direction: "forward", limit: LIMIT, format: "compact" });
        page = toPage(body.streams ?? [], kind === "search" ? req.cid : undefined, !find.every(isSpecificId));
        if (to <= now.getTime() - SETTLED) {
          cache.set(key, page);
          if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
        }
      }
      timeouts = 0;
      answered += 1;
      read.push(`${namespaces.join(",")} ${new Date(from).toISOString()}..${new Date(to).toISOString()}`);
      add(page.rows);
      if (page.full) gaps.push(`${label}: chạm trần ${LIMIT} dòng, phần sau chưa đọc`);
    } catch (error) {
      fail(label, error);
    }
  };

  const slices: [number, number][] = [];
  for (let from = window.from.getTime(); from < Math.min(window.to.getTime(), now.getTime()); from += SLICE) {
    slices.push([from, Math.min(from + SLICE, window.to.getTime())]);
  }
  // Asked for a span: the first services over all of it. Otherwise widen one slice at a time.
  const steps = window.whole
    ? tiers.flatMap((namespaces, tier) => slices.map((slice) => ({ tier, namespaces, slice })))
    : slices.flatMap((slice) => tiers.map((namespaces, tier) => ({ tier, namespaces, slice })));
  const filter = find.length === 1 ? ` |= ${logqlString(find[0]!)}` : ` |~ "${find.join("|")}"`;
  let foundAt: number | undefined;
  /** The first tier that had lines; later tiers are then not worth their cost, but this one is read on. */
  let foundTier: number | undefined;
  let note: string | undefined;
  for (const { tier, namespaces, slice: [from, to] } of steps) {
    if (stopped) break;
    // The following services are only worth their cost when the first ones said nothing.
    if (foundTier !== undefined && tier > foundTier) continue;
    if (!window.whole && foundAt !== undefined && from !== foundAt) {
      note = `Dừng ở lát đầu tiên có dòng. Còn ${new Date(from).toISOString()}..${window.to.toISOString()} chưa đọc: truyền minutes để đọc hết.`;
      break;
    }
    await search(namespaces, filter, from, to, "search", `${namespaces.join(",")} ${new Date(from).toISOString()}..${new Date(to).toISOString()}`);
    if (rows.size > 0) {
      foundAt ??= from;
      foundTier ??= tier;
    }
    if (deps.enough?.([...rows.values(), ...noisy.values()])) break;
  }
  if (answered === 0 && failures > 0) throw new Error(gaps[0] ?? "Grafana không đọc được");

  const weight = (r: LogRow) => (/conversation closed|CloseConversation|status_error|biz_error/i.test(r.text) ? 0 : KEY_EVENT.test(r.text) ? 1 : 2);
  // Searching a tenant for an event: the matching lines are the requests to follow, nearest the reported time first.
  const centre = req.at ? Date.parse(req.at) : window.from.getTime();
  const notable = find.every(isSpecificId)
    ? [...rows.values()].filter((r) => r.trace && NOTABLE.test(r.text)).sort((a, b) => weight(a) - weight(b))
    : [...rows.values()].filter((r) => r.trace).sort((a, b) => Math.abs(Date.parse(a.time) - centre) - Math.abs(Date.parse(b.time) - centre));
  // Several requests share one query (their ids as alternatives), so following more of them costs no more calls.
  const spans = new Map<string, { from: number; to: number; ns: string }>();
  for (const r of notable) {
    const t = Date.parse(r.time);
    const known = spans.get(r.trace!);
    spans.set(r.trace!, known ? { ...known, from: Math.min(known.from, t), to: Math.max(known.to, t) } : { from: t, to: t, ns: r.namespace });
  }
  const groups: { ids: string[]; from: number; to: number; ns: string }[] = [];
  for (const [id, span] of spans) {
    const fits = (g: (typeof groups)[number]) => g.ids.length < 6 && Math.max(g.to, span.to) - Math.min(g.from, span.from) <= SLICE - 33_000;
    const group = groups.find(fits);
    if (group) Object.assign(group, { ids: [...group.ids, id], from: Math.min(group.from, span.from), to: Math.max(group.to, span.to) });
    else if (groups.length < budget.trace) groups.push({ ids: [id], ...span });
  }
  const unfollowed = spans.size - groups.reduce((n, g) => n + g.ids.length, 0);
  if (unfollowed > 0) gaps.push(`${unfollowed} request chưa lần theo (hết ngân sách trace)`);
  for (const g of groups) {
    if (stopped) break;
    const service = Object.keys(map.services).find((id) => namespaceOf(id) === g.ns) ?? services[0]!;
    const namespaces = [service, ...map.services[service]!.next].slice(0, 2).map(namespaceOf);
    const filter = g.ids.length === 1 ? ` |= ${logqlString(g.ids[0]!)}` : ` |~ "${g.ids.join("|")}"`;
    await search(namespaces, filter, g.from - 3_000, g.to + TRACE_AFTER, "trace", `trace ${g.ids.map((i) => i.slice(0, 8)).join(",")}`);
  }

  // A routine line can be the only trace of the id (for example the agent assigned to a chat), so a few are kept when nothing else matched.
  if (rows.size === 0) for (const [k, row] of [...noisy].sort((a, b) => a[1].time.localeCompare(b[1].time)).slice(0, 4)) rows.set(k, row);
  const sorted = [...rows.values()].sort((a, b) => a.time.localeCompare(b.time));
  // Over the cap, keep the notable rows first and say how many were left out.
  const kept = sorted.length <= MAX_ROWS ? sorted : [...sorted.filter((r) => NOTABLE.test(r.text)), ...sorted.filter((r) => !NOTABLE.test(r.text))].slice(0, MAX_ROWS).sort((a, b) => a.time.localeCompare(b.time));
  return {
    window: { from: window.from.toISOString(), to: window.to.toISOString(), basis: window.basis },
    searched: find,
    read,
    rows: kept,
    dropped: sorted.length - kept.length,
    gaps,
    ...(note ? { note } : {}),
  };
}

function toPage(streams: Stream[], cid?: string, needField = false): Page {
  const rows: LogRow[] = [];
  let seen = 0;
  for (const stream of streams) {
    for (const entry of stream.lines ?? []) {
      const line = entry.line ?? "";
      seen += 1;
      if (cid && !ofTenant(line, cid, needField)) continue;
      rows.push({
        time: new Date(Number(BigInt(entry.timestamp ?? "0") / 1_000_000n)).toISOString(),
        namespace: stream.labels?.namespace ?? "?",
        text: compactLine(line),
        trace: (TRACE.exec(line) ?? TRACE_ID.exec(line))?.[1],
      });
    }
  }
  return { rows, full: seen >= LIMIT };
}

export function formatRow(row: LogRow): string {
  return `${row.time} ${row.namespace} | ${row.text}${row.trace ? ` [trace ${row.trace.slice(0, 8)}]` : ""}`;
}
