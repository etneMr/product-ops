import type { Branch, Finding } from "../branch";
import { BranchUnavailable } from "../branch";
import type { IncomingMessage, EvidenceItem } from "../../contracts";
import { formatRow, GRAFANA_CONNECTION, GRAFANA_SERVICES, KEY_EVENT, lookupLogs, type LogLookup, type LogRow, type LookupDeps } from "../grafana";
import { isLimitError, newBudget } from "../grafana-guard";
import { identifiers, isSpecificId, reportedCid, reportedTimes, snowflakeTime } from "../grafana-query";
import type { LogQuery } from "../pick-log-query";
import type { McpReader } from "./meegle";

const CAP = 3_000;
/** Where a conversation's lifecycle (create, assign, close) is logged, searched when the picker names no backend service. */
const ID_FALLBACK = ["cs-chat-rpc", "cs-agent-rpc"];
const EVIDENCE_ROW = 300;
/** Minutes read after an id was created: the branch gets one lookup, so it cannot ask again for later lines. */
const AFTER_CREATION = 30;
const TYPED_TIME = /\b(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?)(?:(Z|[+-]\d{2}:?\d{2})|\s?(?:UTC|GMT)([+-]\d{2}:?\d{2}))/;
/** "12-14 16:51 (GMT+8)": month-day, clock time and a zone, the way people write it in a thread. The year comes from the message. */
const SHORT_TIME = /\b(\d{1,2})[-/](\d{1,2})\s+(\d{1,2}):(\d{2})\s*\(?(?:GMT|UTC)\s?([+-]\d{1,2})(?::?(\d{2}))?\)?/i;
/** The `[2026-12-16T16:52:57+07:00] Name:` header Lark puts on each forwarded line: when it was said, not when the event happened. */
const stripHeaders = (text: string) => text.replace(/\[\d{4}-\d{2}-\d{2}T[^\]]*\]/g, "");

/** The time of the event the thread names, with its zone. A time typed in full wins, then "12-14 16:51 (GMT+8)". Forward headers do not count. */
export function eventTime(messages: readonly IncomingMessage[]): string | undefined {
  for (const m of messages) {
    const body = stripHeaders(m.content);
    const full = TYPED_TIME.exec(body);
    if (full) return `${full[1]}${full[2] ?? full[3]}`;
  }
  for (const m of messages) {
    const hit = SHORT_TIME.exec(stripHeaders(m.content));
    const sent = Date.parse(m.createdAt);
    if (!hit || Number.isNaN(sent)) continue;
    const [, mo, d, h, mi, zh, zm] = hit;
    const sign = zh!.startsWith("-") ? "-" : "+";
    const zone = `${sign}${zh!.replace(/^[+-]/, "").padStart(2, "0")}:${zm ?? "00"}`;
    const year = new Date(sent).getUTCFullYear();
    const at = `${year}-${mo!.padStart(2, "0")}-${d!.padStart(2, "0")}T${h!.padStart(2, "0")}:${mi}:00${zone}`;
    // A date later than the message is last year's.
    return Date.parse(at) > sent + 24 * 3_600_000 ? at.replace(String(year), String(year - 1)) : at;
  }
  return undefined;
}

export type GrafanaBranchDeps = LookupDeps & {
  /** The repo picker the source branch uses. Without it no service is known, so nothing is searched. */
  /** For a report with a tenant and a time but no id: which services and which method or event names to search. */
  pickQuery?: (input: { messages: readonly IncomingMessage[]; evidence: readonly EvidenceItem[] }) => Promise<LogQuery | undefined>;
  pickRepos?: (input: { messages: readonly IncomingMessage[]; evidence: readonly EvidenceItem[] }) => Promise<{ id: string }[]>;
};

/** Backend services to search for the repositories picked for this report. The old system has none. */
export function servicesFor(picked: readonly { id: string }[]): string[] {
  const backends = picked.map((r) => r.id).filter((id) => (GRAFANA_SERVICES as readonly string[]).includes(id));
  if (backends.length) return backends.slice(0, 2);
  // Only the new front end was picked: search the APIs behind the workbench and the widget.
  return picked.some((r) => r.id === "wellytalk-monorepo") ? ["cs-agent-rpc", "cs-visitor-rpc"] : [];
}

/** The lines that fit the evidence cap: key events first, then errors, then the rest; shown in time order. */
function fit(rows: readonly LogRow[], room: number): string[] {
  const rank = (r: LogRow) => (KEY_EVENT.test(r.text) ? 0 : /\b(?:error|warn|fatal|panic)\b/i.test(r.text) ? 1 : 2);
  const kept: { at: string; line: string }[] = [];
  let used = 0;
  for (const row of [...rows].sort((a, b) => rank(a) - rank(b) || a.time.localeCompare(b.time))) {
    const line = formatRow(row).slice(0, EVIDENCE_ROW);
    if (used + line.length + 1 > room) continue;
    used += line.length + 1;
    kept.push({ at: row.time, line });
  }
  const omitted = rows.length - kept.length;
  return [...(omitted ? [`${omitted} dòng ít quan trọng hơn không đưa vào đây.`] : []), ...kept.sort((a, b) => a.at.localeCompare(b.at)).map((k) => k.line)];
}

/**
 * Chat ids that the lines of the named ids point to. People often paste the visitor id as the "conversation id"; the
 * lifecycle events (created, assigned, closed) are logged under `conv_id` only, so those lines need a second search.
 */
export function linkedConversations(rows: readonly LogRow[], searched: readonly string[]): string[] {
  if (rows.some((r) => KEY_EVENT.test(r.text))) return [];
  const ids = rows.flatMap((r) => [...r.text.matchAll(/\bconv(?:ersation)?_id\\?["']?\s*[=:]\s*\\?["']?(\d{16,20})\b/g)].map((m) => m[1]!));
  return [...new Set(ids)].filter((id) => !searched.includes(id)).slice(0, 2);
}

/** Live production log lines for the ids named in the thread. Read-only; lines are redacted before they become evidence. */
export function grafanaBranch(mcp: McpReader, { pickRepos, pickQuery, ...lookup }: GrafanaBranchDeps = {}): Branch {
  const provenance = "Grafana Loki (production), read-only, PII redacted";

  /** No id in the report: search the named tenant at the reported times for the method or event names the model picked. */
  async function byTenant(live: readonly IncomingMessage[], evidence: readonly EvidenceItem[], signal: AbortSignal): Promise<Finding[]> {
    const cid = reportedCid(live);
    const times = reportedTimes(live);
    if (!cid || times.length === 0) return [];
    const query = await pickQuery?.({ messages: live, evidence });
    if (!query) throw new BranchUnavailable("báo lỗi có cid và giờ nhưng không có id hay tên method để tìm: không tra Grafana");
    const budget = newBudget(); // one budget for the whole report, not one per time
    const out: Finding[] = [];
    let limited = false;
    for (const at of times) {
      if (limited) break;
      const lines: string[] = [];
      const reads: string[] = [];
      try {
        // All the names in one query: the cost of a search is the window it scans, not how many names it looks for.
        const found = await lookupLogs(mcp, { service: query.services, find: query.terms, cid, at }, { ...lookup, signal, budget });
        reads.push(...found.read);
        const unread = [...found.gaps.map((g) => `Chưa đọc: ${g}`), ...(found.note ? [found.note] : [])];
        lines.push(`Tìm ${query.terms.join(", ")} cho cid ${cid}:`, ...unread, ...(found.rows.length ? fit(found.rows, CAP - unread.join("\n").length - 120) : ["0 dòng khớp. Điều đó không chứng minh là không có lỗi."]));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/unauthori[sz]ed|forbidden|\b40[13]\b/i.test(message)) throw error;
        lines.push(`Không đọc được: ${message}`);
        limited = isLimitError(message);
      }
      out.push({
        source: `grafana:loki:${query.services.join(",")}`,
        excerpt: lines.join("\n").slice(0, CAP),
        reference: `cid ${cid}, ${query.terms.join(", ")} around ${at} in ${reads.join("; ") || "no window read"}`,
        provenance,
        freshness: "live",
        status: "success",
        environment: "prod",
      });
    }
    return out;
  }

  return {
    id: "grafana",
    retries: 0,
    // Queries run one at a time, so a full lookup takes longer than the default branch limit.
    timeoutMs: 240_000,
    async run({ messages, evidence, signal }): Promise<Finding[]> {
      if (!mcp.names().includes(GRAFANA_CONNECTION)) throw new BranchUnavailable("Grafana connection is not configured (BIFROST_API_KEY)");
      const live = messages.filter((m) => !m.deleted);
      const ids = identifiers(live).filter(isSpecificId);
      if (ids.length === 0) return byTenant(live, evidence ?? [], signal);
      const repos = (await pickRepos?.({ messages, evidence: evidence ?? [] })) ?? [];
      // The picker is a model and can name nothing at all. Then a specific id, which dates itself, is searched where chats live.
      // Repositories that were picked but have no backend logs (the old system) still mean no search.
      const service = servicesFor(repos).length ? servicesFor(repos) : pickRepos && repos.length === 0 ? ID_FALLBACK : [];
      if (service.length === 0) throw new BranchUnavailable("không xác định được service backend bản refactor (hoặc là bản cũ): không tra Grafana");
      // A time typed with its zone wins; otherwise a snowflake id dates itself; otherwise the report's own time.
      const typed = eventTime(live);
      const at = typed ?? (ids.some((id) => snowflakeTime(id)) ? undefined : live.at(-1)?.createdAt);
      // Dated by the id itself: the reported event can be well after creation, so read the whole span.
      const budget = newBudget(); // one budget for the ids and for the chats they lead to
      const span = { at, ...(at ? {} : { minutes: AFTER_CREATION }) };
      const found = await lookupLogs(mcp, { service, find: ids, ...span }, { ...lookup, signal, budget, enough: (rows) => linkedConversations(rows, ids).length > 0 });
      const chats = budget.search > 0 ? linkedConversations(found.rows, found.searched) : [];
      const hop: string[] = [];
      if (chats.length > 0) {
        try {
          const more: LogLookup = await lookupLogs(mcp, { service, find: chats, ...span }, { ...lookup, signal, budget });
          hop.push(`Log của ${found.searched.join(", ")} trỏ tới conv_id ${chats.join(", ")}: đã tra tiếp conv_id đó.`);
          const seen = new Set(found.rows.map(formatRow));
          found.rows.push(...more.rows.filter((r) => !seen.has(formatRow(r))));
          found.read.push(...more.read);
          found.searched.push(...more.searched);
          found.gaps.push(...more.gaps);
          found.dropped += more.dropped;
        } catch (error) {
          signal.throwIfAborted();
          hop.push(`Chưa đọc được conv_id ${chats.join(", ")}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      const scope = `${found.window.from}..${found.window.to} (${found.window.basis})`;
      const unread = [
        ...hop,
        ...(found.dropped ? [`${found.dropped} dòng bị bỏ do trần.`] : []),
        ...found.gaps.map((g) => `Chưa đọc: ${g}`),
        ...(found.note ? [found.note] : []),
      ];
      const body = found.rows.length
        ? fit(found.rows, CAP - unread.join("\n").length - 120)
        : ["0 dòng khớp trong cửa sổ này. Điều đó không chứng minh là không có lỗi."];
      return [
        {
          source: `grafana:loki:${service.join(",")}`,
          excerpt: [...unread, ...body].join("\n").slice(0, CAP),
          reference: `find ${found.searched.join(", ")} in ${found.read.join("; ") || scope}`,
          provenance,
          freshness: "live",
          status: "success",
          environment: "prod",
        },
      ];
    },
  };
}
