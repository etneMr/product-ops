import type { IncomingMessage } from "../contracts";
import { linkShapes } from "./link-shape";

/**
 * Pure helpers for the Grafana log lookup: what to look for (identifiers), when an id was created,
 * and what must never be stored (PII in log lines). No I/O, no model.
 */

const MIN = 60_000;

const ID_PATTERNS: readonly RegExp[] = [
  /\b(?:trace|request|req|correlation|session|conversation|chat|order|user|visitor|ticket)[ _-]?id\s*[:=#]?\s*["']?([A-Za-z0-9_-]{6,64})/gi,
  /\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/gi,
];
/** Conversation and chat-user ids are Twitter-epoch snowflakes; pasted on their own, without a label. */
const BARE_SNOWFLAKE = /(?<![\w-])(\d{18,19})(?![\w-])/g;
const SNOWFLAKE_EPOCH = 1288834974657n;

/** When the object behind the id was created, or undefined when the number is not a plausible snowflake. */
export function snowflakeTime(id: string, now = new Date()): Date | undefined {
  if (!/^\d{18,19}$/.test(id)) return undefined;
  const ms = Number((BigInt(id) >> 22n) + SNOWFLAKE_EPOCH);
  return ms >= Date.parse("2020-01-01T00:00:00Z") && ms <= now.getTime() + 24 * 60 * MIN ? new Date(ms) : undefined;
}

/** The company id the reporter named, e.g. `cid 4650` or `company id: 4650`. */
export function reportedCid(messages: readonly IncomingMessage[]): string | undefined {
  for (const m of messages) if (!m.deleted) {
    const hit = /\b(?:cid|company[ _-]?id)\s*[:=#]?\s*(\d{1,10})\b/i.exec(m.content);
    if (hit) return hit[1];
  }
  return undefined;
}

const BARE_TIME = /(?<![\d:.])([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?(?!:?\d)/g;
const DAY = 24 * 60 * MIN;

/**
 * Clock times in the report ("17:36"), read as +07:00 on the day of the message, or the day before when it says
 * yesterday or the time would be after the message. At most two, earliest first. Times inside a full date-time are skipped.
 */
export function reportedTimes(messages: readonly IncomingMessage[], max = 2): string[] {
  const found = new Set<string>();
  for (const m of messages) {
    const sent = Date.parse(m.createdAt);
    if (m.deleted || Number.isNaN(sent)) continue;
    const yesterday = /\b(?:yesterday|hôm qua|hôm trước)\b|昨天/i.test(m.content);
    const day = new Date(sent + 7 * 60 * MIN).toISOString().slice(0, 10);
    for (const hit of m.content.matchAll(BARE_TIME)) {
      if (/\d{4}-\d{2}-\d{2}[ T]$/.test(m.content.slice(Math.max(0, hit.index! - 11), hit.index))) continue;
      let at = Date.parse(`${day}T${hit[1]!.padStart(2, "0")}:${hit[2]}:00+07:00`) - (yesterday ? DAY : 0);
      if (at > sent) at -= DAY;
      found.add(new Date(at).toISOString());
    }
  }
  return [...found].sort().slice(0, max).map((iso) => new Date(Date.parse(iso) + 7 * 60 * MIN).toISOString().replace(".000Z", "+07:00"));
}

const QUOTED_ERROR = /["“]([^"”\n]{12,120})["”]/g;

/** A few concrete things to grep logs for. Quoted text is only used when it looks like an error message. */
export function identifiers(messages: readonly IncomingMessage[], max = 4): string[] {
  const out = new Set<string>();
  for (const m of messages) {
    if (m.deleted) continue;
    for (const hit of m.content.matchAll(BARE_SNOWFLAKE)) out.add(hit[1]!);
    for (const re of ID_PATTERNS) for (const hit of m.content.matchAll(re)) out.add(hit[1] ?? hit[0]);
    for (const hit of m.content.matchAll(QUOTED_ERROR)) if (/error|exception|fail|invalid|timeout|denied|lỗi/i.test(hit[1]!)) out.add(hit[1]!.trim());
  }
  // A link can carry the id in encoded form, for example the site code of a widget link.
  for (const link of linkShapes(messages)) for (const id of link.ids) out.add(id);
  return [...out].slice(0, max);
}

/** Specific enough to search all tenants for: a long number, a uuid or a trace id. */
export function isSpecificId(value: string): boolean {
  return value.length >= 6 && value.length <= 128 && /^[\w-]+$/.test(value) && /\d{8}|[0-9a-f]{8}-[0-9a-f]{4}|^[0-9a-f]{32,}$/i.test(value);
}

/** LogQL line-filter string: backslash and double quote escaped, newlines removed. */
export function logqlString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n]+/g, " ")}"`;
}

const PII: readonly [RegExp, string][] = [
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, "[jwt]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [token]"],
  [/\b(?:authorization|cookie|set-cookie|x-api-key|api[_-]?key|password|passwd|secret|token)\b["']?\s*[:=]\s*["']?[^\s"',;}]+/gi, "[credential]"],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[email]"],
  [/(?<![\w.])\+?\d[\d\s().-]{8,14}\d(?![\w.])/g, "[số]"],
  [/([?&](?:token|access_token|key|sig|signature|secret)=)[^&\s"']+/gi, "$1[x]"],
];

/** Log lines are heavier PII than tickets. Applied before anything is stored or quoted. */
export function redactLog(text: string): string {
  return PII.reduce((acc, [re, to]) => acc.replace(re, to), text);
}
