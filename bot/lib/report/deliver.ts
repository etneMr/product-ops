import { execFile } from "node:child_process";
import type { Incident } from "../contracts";
import { deliveryKey, hashOf } from "../idempotency";
import type { IncidentStore } from "../incident-store";
import { larkBin, redact, withLarkProfile } from "../lark-bin";
import { produceReport } from "./pipeline";
import { renderDigest, renderNeedsInput, renderReport, sanitizeOutbound, type DigestLine } from "./render";
import type { ReportModel } from "./types";

export type SendResult = { ok: true; externalId?: string } | { ok: false; error: string };
export type SendFn = (text: string, idempotencyKey: string) => Promise<SendResult>;

export type DeliverDeps = {
  store: IncidentStore;
  model: ReportModel | undefined;
  /** Absent = delivery off: reports are still produced and saved, nothing is sent. */
  send: SendFn | undefined;
  recipient: string;
  /** Messages sent today (calendar day key) and a way to add to it. */
  counter: { get: (day: string) => Promise<number>; add: (day: string, n: number) => Promise<void> };
  now?: () => Date;
  maxAgeHours?: number;
  perCycle?: number;
  perDay?: number;
  log?: (line: string) => void;
};

export type DeliverSummary = { produced: number; sent: number; blocked: number; digested: number; stale: number; capped: boolean };

const num = (v: string | undefined, d: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
export const deliverLimits = () => ({
  maxAgeHours: num(process.env.REPORT_MAX_AGE_HOURS, 72),
  perCycle: num(process.env.REPORT_MAX_PER_CYCLE, 3),
  perDay: num(process.env.REPORT_MAX_PER_DAY, 10),
});

type Candidate = { incident: Incident; lastAt: string; p0: boolean; stale: boolean };

async function describe(store: IncidentStore, incident: Incident, cutoff: number): Promise<Candidate> {
  const messages = await store.incidentMessages(incident.incidentId);
  const lastAt = messages.map((m) => m.createdAt).sort().at(-1) ?? incident.createdAt;
  let p0 = false;
  for (const id of incident.evidenceIds) {
    if (!id.includes(":meegle:")) continue;
    const e = await store.getEvidence(id);
    if (e && e.status === "success" && /\bP0\b/.test(e.excerpt)) p0 = true;
  }
  return { incident, lastAt, p0, stale: Date.parse(lastAt) < cutoff };
}

async function done(store: IncidentStore, key: string): Promise<boolean> {
  const d = await store.getDelivery(key);
  return d !== undefined && d.status !== "failed";
}

/** Claim, send, record. A failed send is marked failed so the next cycle may retry it. */
async function sendOnce(deps: DeliverDeps, incidentId: string, version: number, text: string): Promise<boolean> {
  const { store, send, recipient } = deps;
  if (!send) return false;
  const { claimed, key } = await store.claimDelivery(incidentId, version, recipient);
  if (!claimed) return false;
  let result: SendResult;
  try {
    result = await send(text, key.slice(-40));
  } catch (error) {
    result = { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  await store.finishDelivery(key, result.ok ? { ok: true, ...(result.externalId ? { externalId: result.externalId } : {}) } : { ok: false, error: result.error });
  if (!result.ok) deps.log?.(`gửi ${incidentId} lỗi: ${result.error}`);
  return result.ok;
}

/**
 * One delivery cycle. Order: stale incidents and overflow go into one digest;
 * at most `perCycle` fresh incidents get a full message (P0 first, then
 * newest); a daily ceiling stops everything and says so once.
 * Unsent incidents stay queued for the next cycle.
 */
export async function deliverPending(deps: DeliverDeps): Promise<DeliverSummary> {
  const { store, recipient } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const lim = { ...deliverLimits(), ...(deps.maxAgeHours ? { maxAgeHours: deps.maxAgeHours } : {}), ...(deps.perCycle ? { perCycle: deps.perCycle } : {}), ...(deps.perDay ? { perDay: deps.perDay } : {}) };
  const log = deps.log ?? (() => undefined);
  const day = now.toISOString().slice(0, 10);
  const summary: DeliverSummary = { produced: 0, sent: 0, blocked: 0, digested: 0, stale: 0, capped: false };
  const cutoff = now.getTime() - lim.maxAgeHours * 3_600_000;

  const pending: Candidate[] = [];
  for (const incident of await store.listByState(["reported", "needs_input"])) {
    const version = incident.state === "reported" ? incident.reportVersion : 0;
    if (version > 0 && (await done(store, deliveryKey(incident.incidentId, version, recipient)))) continue;
    if (version === 0 && incident.state === "needs_input" && (await done(store, deliveryKey(incident.incidentId, 0, recipient)))) continue;
    if (await done(store, deliveryKey(`stale-${incident.incidentId}`, 1, recipient))) continue;
    if (await done(store, deliveryKey(`blocked-${incident.incidentId}`, incident.investigationVersion, recipient))) continue;
    // Delivery off: nothing to do for incidents that already have a saved report.
    if (!deps.send && incident.state === "reported" && incident.reportVersion > 0) continue;
    pending.push(await describe(store, incident, cutoff));
  }
  if (pending.length === 0) return summary;

  const fresh = pending.filter((c) => !c.stale).sort((a, b) => Number(b.p0) - Number(a.p0) || b.lastAt.localeCompare(a.lastAt));
  const stale = pending.filter((c) => c.stale);
  summary.stale = stale.length;

  let sentToday = deps.send ? await deps.counter.get(day) : 0;
  let budget = Math.min(lim.perCycle, lim.perDay - sentToday);
  const spend = async () => {
    sentToday += 1;
    await deps.counter.add(day, 1);
  };

  if (deps.send && budget <= 0) {
    summary.capped = true;
    const ok = await sendOnce(deps, `cap-${day}`, 1, sanitizeOutbound(`[product-ops] Đã chạm trần ${lim.perDay} tin hôm nay. Còn ${pending.length} incident chờ, sẽ gửi tiếp khi còn chỗ.`));
    if (ok) await spend();
    return summary;
  }

  const batch = fresh.slice(0, budget);
  const overflow = fresh.slice(budget);

  if (deps.send && (overflow.length > 0 || stale.length > 0) && pending.length > lim.perCycle) {
    const lines: DigestLine[] = pending.map((c) => ({
      incidentId: c.incident.incidentId,
      project: c.incident.project.status === "resolved" ? c.incident.project.project : undefined,
      state: c.incident.state,
      note: c.stale ? `cũ (tin cuối ${c.lastAt.slice(0, 10)}), chỉ nêu ở đây` : batch.includes(c) ? "gửi đầy đủ ngay" : "chờ lần sau",
    }));
    const ok = await sendOnce(deps, `digest-${hashOf(pending.map((c) => c.incident.incidentId).sort())}`, 1, renderDigest(lines, batch.length));
    if (ok) {
      await spend();
      budget = Math.min(budget, lim.perDay - sentToday);
      summary.digested = 1;
      for (const c of stale) await sendClaimOnly(deps, `stale-${c.incident.incidentId}`, 1);
    }
  }

  for (const c of batch.slice(0, Math.max(0, budget))) {
    const { incident } = c;
    if (incident.state === "needs_input") {
      const messages = await store.incidentMessages(incident.incidentId);
      const text = renderNeedsInput(incident, {
        threadIds: [...new Set(messages.map((m) => m.threadId).filter((x): x is string => !!x))],
        chatIds: [...new Set(messages.map((m) => m.chatId))],
      });
      if (await sendOnce(deps, incident.incidentId, 0, text)) {
        summary.sent += 1;
        await spend();
      }
      continue;
    }
    const produced = await produceReport(incident.incidentId, { store, model: deps.model, log });
    if (produced.status === "skipped") {
      log(`report ${incident.incidentId}: bỏ qua (${produced.reason})`);
      continue;
    }
    if (produced.status === "blocked") {
      summary.blocked += 1;
      log(`report ${incident.incidentId}: bị chặn: ${produced.reasons.join("; ")}`);
      const text = sanitizeOutbound(`[product-ops] Báo cáo cho incident ${incident.incidentId} bị chặn, không gửi nội dung.\nLý do: ${produced.reasons.join("; ").slice(0, 600)}`);
      if (await sendOnce(deps, `blocked-${incident.incidentId}`, incident.investigationVersion, text)) await spend();
      continue;
    }
    summary.produced += produced.created ? 1 : 0;
    if (!deps.send) continue;
    if (await sendOnce(deps, incident.incidentId, produced.report.reportVersion, renderReport(produced.report, incident))) {
      summary.sent += 1;
      await spend();
    }
  }
  return summary;
}

/** Mark an id as handled without sending anything (stale incidents covered by a digest). */
async function sendClaimOnly(deps: DeliverDeps, id: string, version: number): Promise<void> {
  const { claimed, key } = await deps.store.claimDelivery(id, version, deps.recipient);
  if (claimed) await deps.store.finishDelivery(key, { ok: true, externalId: "digest" });
}

/* ---------- lark-cli transport (bot identity, DM to the logged-in user) ---------- */

function run(args: string[], timeout = 30_000): Promise<{ code: number; out: string; err: string }> {
  const bin = larkBin();
  if (!bin) return Promise.resolve({ code: 127, out: "", err: "Không thấy lark-cli." });
  return new Promise((resolve) => {
    execFile(bin, withLarkProfile(args), { timeout, maxBuffer: 4_000_000, env: { ...process.env, LARKSUITE_CLI_NO_UPDATE_NOTIFIER: "1", LARKSUITE_CLI_NO_SKILLS_NOTIFIER: "1" } }, (error, stdout, stderr) => {
      const code = error ? (typeof (error as NodeJS.ErrnoException).code === "number" ? ((error as NodeJS.ErrnoException).code as unknown as number) : 1) : 0;
      resolve({ code, out: String(stdout ?? ""), err: redact(String(stderr ?? "")) });
    });
  });
}

/** Owner open_id: `LARK_OWNER_OPEN_ID`, else the user currently logged in to lark-cli. */
export async function resolveOwnerOpenId(env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  const fromEnv = env.LARK_OWNER_OPEN_ID?.trim();
  if (fromEnv) return /^ou_[A-Za-z0-9]+$/.test(fromEnv) ? fromEnv : undefined;
  const r = await run(["auth", "status"]);
  if (r.code !== 0) return undefined;
  const id = r.out.match(/"openId"\s*:\s*"(ou_[A-Za-z0-9]+)"/)?.[1];
  return id;
}

/** DM through the bot identity (tenant token). The idempotency key makes a repeated call a no-op at Lark. */
export function larkDmSender(openId: string, format: "text" | "markdown" = "text"): SendFn {
  return async (raw, key) => {
    // lark-cli downloads images named in markdown and reads "@path" as a file: an answer must not trigger either.
    const text = format === "markdown" ? raw.replace(/!\[/g, "[").replace(/^@/, " @") : raw;
    const r = await run(["im", "+messages-send", "--as", "bot", "--user-id", openId, `--${format}`, text, "--idempotency-key", key.slice(0, 50), "--format", "json"]);
    if (r.code !== 0) return { ok: false, error: redact(`${r.err} ${r.out}`).trim().slice(0, 300) || `lark-cli thoát mã ${r.code}` };
    try {
      const json = JSON.parse(r.out.slice(r.out.indexOf("{"))) as { ok?: boolean; data?: { message_id?: string } };
      if (json.ok === false) return { ok: false, error: "lark-cli báo ok=false" };
      return { ok: true, externalId: json.data?.message_id };
    } catch {
      return { ok: false, error: "không đọc được phản hồi lark-cli" };
    }
  };
}

export function reportDeliveryEnabled(): boolean {
  return process.env.REPORT_DELIVER === "1";
}
