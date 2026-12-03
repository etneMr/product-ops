import { createReadStream, existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const SESSION_KEY = "usage/session/";
const IDS_KEY = "usage/ids";

export type UsageTotals = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
};

export type UsageSession = UsageTotals & {
  sessionId: string;
  title: string;
  preview: string;
  channelId: string;
  purpose: string;
  turns: number;
  turnIds: string[];
  createdAt: string;
  updatedAt: string;
  sourceMtimeMs: number;
};

type UsageTurn = {
  sessionId: string;
  turnId: string;
  at: string;
  channelId: string;
  title: string;
  usage: Partial<UsageTotals>;
};

type UsageKv = {
  get(key: string): Promise<unknown>;
  put(key: string, value: UsageSession | string[]): Promise<void>;
};

export function emptyTotals(): UsageTotals {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
  };
}

/** Grok 4.7 Fast. Cache ghi không có đơn giá riêng trên model này. */
const GROK_47_FAST_PER_MILLION = { input: 4, cacheRead: 1, output: 12 };

export type CursorCharge = {
  freshInputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  usd: number;
};

export function cursorCharge(row: UsageTotals): CursorCharge {
  const cacheReadTokens = row.cacheReadTokens;
  const freshInputTokens = Math.max(0, row.inputTokens - cacheReadTokens);
  const outputTokens = row.outputTokens;
  const usd =
    (freshInputTokens * GROK_47_FAST_PER_MILLION.input +
      cacheReadTokens * GROK_47_FAST_PER_MILLION.cacheRead +
      outputTokens * GROK_47_FAST_PER_MILLION.output) /
    1_000_000;
  return { freshInputTokens, cacheReadTokens, outputTokens, usd };
}

export function applyTurn(prior: UsageSession | undefined, turn: UsageTurn): UsageSession {
  const base: UsageSession = prior ?? {
    ...emptyTotals(),
    sessionId: turn.sessionId,
    title: "",
    preview: "",
    channelId: turn.channelId,
    purpose: "",
    turns: 0,
    turnIds: [],
    createdAt: turn.at,
    updatedAt: turn.at,
    sourceMtimeMs: 0,
  };
  if (base.turnIds.includes(turn.turnId)) return base;
  return {
    ...base,
    channelId: base.channelId || turn.channelId,
    title: base.title || turn.title,
    turns: base.turns + 1,
    turnIds: [...base.turnIds, turn.turnId],
    createdAt: base.createdAt || turn.at,
    updatedAt: turn.at > base.updatedAt ? turn.at : base.updatedAt,
    inputTokens: base.inputTokens + count(turn.usage.inputTokens),
    outputTokens: base.outputTokens + count(turn.usage.outputTokens),
    cacheReadTokens: base.cacheReadTokens + count(turn.usage.cacheReadTokens),
    cacheWriteTokens: base.cacheWriteTokens + count(turn.usage.cacheWriteTokens),
    reasoningTokens: base.reasoningTokens + count(turn.usage.reasoningTokens),
  };
}

export async function rememberTurn(kv: UsageKv, turn: UsageTurn): Promise<void> {
  const prior = asSession(await kv.get(sessionKey(turn.sessionId)));
  await kv.put(sessionKey(turn.sessionId), applyTurn(prior, turn));
  const ids = asIds(await kv.get(IDS_KEY));
  if (!ids.includes(turn.sessionId)) {
    await kv.put(IDS_KEY, [...ids, turn.sessionId]);
  }
}

export async function loadUsageIndex(kv: UsageKv, force: boolean): Promise<UsageSession[]> {
  const sessionsDir = await findSessionsDir();
  const rows = new Map<string, UsageSession>();
  if (sessionsDir !== undefined) {
    const names = await readdir(sessionsDir);
    for (const name of names) {
      if (!/^ses_[A-Za-z0-9]+$/.test(name)) continue;
      const eventsPath = path.join(sessionsDir, name, "events.ndjson");
      if (!existsSync(eventsPath)) continue;
      const info = await stat(eventsPath);
      const saved = asSession(await kv.get(sessionKey(name)));
      const fresh =
        !force && saved !== undefined && saved.sourceMtimeMs === info.mtimeMs
          ? saved
          : await scanSession(sessionsDir, name, info.mtimeMs);
      if (fresh === undefined) continue;
      rows.set(name, fresh);
      await kv.put(sessionKey(name), fresh);
    }
  }
  for (const id of asIds(await kv.get(IDS_KEY))) {
    if (rows.has(id)) continue;
    const saved = asSession(await kv.get(sessionKey(id)));
    if (saved !== undefined) rows.set(id, saved);
  }
  const list = [...rows.values()].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  await kv.put(IDS_KEY, list.map((row) => row.sessionId));
  return list;
}

export function renderUsagePage(input: {
  rows: UsageSession[];
  playgroundBase: string;
  rebuildHref: string;
}): string {
  const sum = input.rows.reduce<UsageTotals>((acc, row) => addTotals(acc, row), emptyTotals());
  const charged = cursorCharge(sum);
  const body = input.rows
    .map((row) => {
      const label = row.title || row.preview || row.sessionId;
      const href = `${input.playgroundBase}/playground?sessionId=${encodeURIComponent(row.sessionId)}`;
      const charge = cursorCharge(row);
      return `<tr>
        <td class="talk">
          <a href="${escapeAttr(href)}">${escapeText(label)}</a>
          <div class="meta">${escapeText(row.sessionId)}</div>
        </td>
        <td class="num charge">${formatUsd(charge.usd)}<span class="split">${formatNum(charge.freshInputTokens)} input · ${formatNum(charge.cacheReadTokens)} cache · ${formatNum(charge.outputTokens)} output</span></td>
        <td>${escapeText(row.channelId || "—")}</td>
        <td><span class="pill ${escapeAttr(row.purpose)}">${escapeText(row.purpose || "—")}</span></td>
        <td class="num">${formatNum(row.turns)}</td>
        <td class="num">${formatNum(row.inputTokens)}</td>
        <td class="num">${formatNum(row.outputTokens)}</td>
        <td class="num">${formatNum(row.cacheReadTokens)}</td>
        <td class="num">${formatNum(row.cacheWriteTokens)}</td>
        <td class="num">${formatNum(row.reasoningTokens)}</td>
        <td class="when">${escapeText(formatTime(row.updatedAt))}</td>
      </tr>`;
    })
    .join("");
  const empty = input.rows.length === 0 ? `<p class="empty">Chưa có hội thoại nào ghi nhận token.</p>` : "";
  const playgroundHref = `${input.playgroundBase}/playground`;
  const tokenHref = input.rebuildHref.replace(/\?.*$/, "");
  const mapHref = `${input.playgroundBase}/v1/channels/map/board/atlas`;
  return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Token theo hội thoại</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; display: flex; font: 14px/1.5 "Segoe UI", ui-sans-serif, system-ui, sans-serif; background: #0c0f13; color: #e8edf2; }
    .product-ops-nav { width: 232px; flex: none; height: 100vh; position: sticky; top: 0; padding: 22px 14px; background: #10141a; border-right: 1px solid rgba(255,255,255,.06); }
    .product-ops-nav .brand { display: flex; align-items: center; gap: 10px; margin: 0 8px 22px; font-weight: 650; letter-spacing: -.01em; }
    .product-ops-nav .mark { width: 28px; height: 28px; border-radius: 8px; display: grid; place-items: center; background: #d7e4f5; color: #10141a; font-size: 12px; font-weight: 750; }
    .product-ops-nav .section { margin: 0 10px 8px; color: #7d8794; font-size: 11px; letter-spacing: .08em; text-transform: uppercase; }
    .product-ops-nav a { display: flex; align-items: center; gap: 10px; margin-top: 2px; padding: 9px 10px; border-radius: 10px; color: #c5ced6; text-decoration: none; }
    .product-ops-nav a svg { width: 16px; height: 16px; flex: none; }
    .product-ops-nav a:hover { background: rgba(255,255,255,.04); color: #fff; }
    .product-ops-nav a.active { background: #1c2430; color: #fff; }
    main { flex: 1; min-width: 0; padding: 28px 32px 40px; }
    .head { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; }
    h1 { font-size: 26px; line-height: 1.2; margin: 0; letter-spacing: -.03em; }
    .lede { max-width: 760px; margin: 8px 0 0; color: #8b95a1; }
    .refresh { flex: none; border: 1px solid rgba(255,255,255,.1); background: #171c23; color: #e8edf2; text-decoration: none; border-radius: 999px; padding: 8px 14px; }
    .refresh:hover { background: #222833; }
    .stats { display: grid; grid-template-columns: 1.35fr repeat(3, minmax(0, 1fr)); gap: 12px; margin: 22px 0; }
    .stat { background: #141920; border: 1px solid rgba(255,255,255,.06); border-radius: 14px; padding: 14px 16px; }
    .stat span { display: block; color: #8b95a1; font-size: 12px; }
    .stat strong { display: block; margin-top: 6px; font-size: 22px; letter-spacing: -.03em; font-variant-numeric: tabular-nums; }
    .stat.charge { background: #1c2836; border-color: #8fb4e8; }
    .stat.charge span { color: #b7cbe4; }
    .stat.charge strong { color: #f4f8fc; }
    .panel { background: #141920; border: 1px solid rgba(255,255,255,.06); border-radius: 16px; overflow: auto; }
    table { width: 100%; border-collapse: collapse; }
    th, td { padding: 12px 14px; border-bottom: 1px solid rgba(255,255,255,.05); text-align: left; vertical-align: top; }
    th { color: #8b95a1; font-size: 12px; font-weight: 600; background: #12171d; position: sticky; top: 0; }
    tbody tr:hover { background: rgba(255,255,255,.025); }
    tfoot td { color: #d5dde6; background: #12171d; }
    .talk a { color: #e8edf2; text-decoration: none; display: block; max-width: 340px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .talk a:hover { color: #9ec0ee; }
    .num { text-align: right; font-variant-numeric: tabular-nums; color: #c5ced6; }
    .charge { background: rgba(143, 180, 232, .1); color: #f4f8fc; font-weight: 650; }
    th.charge { color: #d7e4f5; }
    .split { display: block; margin-top: 3px; color: #8b95a1; font-size: 12px; font-weight: 400; }
    .when { color: #8b95a1; white-space: nowrap; }
    .meta { color: #6f7884; font-size: 12px; margin-top: 3px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .pill { display: inline-block; border-radius: 999px; padding: 2px 8px; background: #222833; color: #c5ced6; font-size: 12px; }
    .pill.live { background: #173026; color: #b7e4c7; }
    .pill.eval { background: #332915; color: #f0d7a2; }
    .empty { margin: 8px 0 0; color: #8b95a1; }
    @media (max-width: 980px) { .stats { grid-template-columns: 1fr 1fr; } .stat.charge { grid-column: 1 / -1; } }
  </style>
</head>
<body>
  <aside class="product-ops-nav">
    <div class="brand"><span class="mark">po</span><span>product-ops</span></div>
    <div class="section">Điều hướng</div>
    <a href="${escapeAttr(playgroundHref)}">${chatIcon()}Hội thoại</a>
    <a class="active" href="${escapeAttr(tokenHref)}">${tokenIcon()}Token</a>
    <a href="${escapeAttr(mapHref)}">${mapIcon()}Bản đồ</a>
  </aside>
  <main>
    <div class="head">
      <div>
        <h1>Token theo hội thoại</h1>
        <p class="lede">Cột được tô là khoản Cursor trừ trên Grok 4.7 Fast: input chưa nằm trong cache ($4/1M), cache đọc ($1/1M) và output ($12/1M). Input trong log đã gồm phần cache đọc, nên cache không bị cộng thêm một lần. Reasoning nằm trong output. Cache ghi không có đơn giá trên model này. Lượt có input trên 256 nghìn token dùng đơn giá Fast 500k.</p>
      </div>
      <a class="refresh" href="${escapeAttr(input.rebuildHref)}">Quét lại</a>
    </div>
    <section class="stats">
      <div class="stat charge"><span>Cursor trừ · Grok 4.7 Fast</span><strong>${formatUsd(charged.usd)}</strong></div>
      <div class="stat"><span>Input bị trừ</span><strong>${formatNum(charged.freshInputTokens)}</strong></div>
      <div class="stat"><span>Cache đọc bị trừ</span><strong>${formatNum(charged.cacheReadTokens)}</strong></div>
      <div class="stat"><span>Output bị trừ</span><strong>${formatNum(charged.outputTokens)}</strong></div>
    </section>
    ${empty}
    <div class="panel">
    <table>
      <thead>
        <tr>
          <th>Hội thoại</th><th class="num charge">Cursor trừ</th><th>Kênh</th><th>Loại</th><th class="num">Lượt</th>
          <th class="num">Input</th><th class="num">Output</th><th class="num">Cache đọc</th>
          <th class="num">Cache ghi</th><th class="num">Reasoning</th><th>Cập nhật</th>
        </tr>
      </thead>
      <tbody>${body}</tbody>
      <tfoot>
        <tr>
          <td>${formatNum(input.rows.length)} hội thoại</td>
          <td class="num charge">${formatUsd(charged.usd)}</td>
          <td></td><td></td>
          <td class="num">${formatNum(input.rows.reduce((n, row) => n + row.turns, 0))}</td>
          <td class="num">${formatNum(sum.inputTokens)}</td>
          <td class="num">${formatNum(sum.outputTokens)}</td>
          <td class="num">${formatNum(sum.cacheReadTokens)}</td>
          <td class="num">${formatNum(sum.cacheWriteTokens)}</td>
          <td class="num">${formatNum(sum.reasoningTokens)}</td>
          <td></td>
        </tr>
      </tfoot>
    </table>
    </div>
  </main>
  <script>
    document.addEventListener("click", (event) => {
      const link = event.target instanceof Element ? event.target.closest(".product-ops-nav a") : null;
      if (!link) return;
      event.preventDefault();
      if (link.href !== location.href) location.assign(link.href);
    }, true);
  </script>
</body>
</html>`;
}

export function sessionKey(sessionId: string): string {
  return `${SESSION_KEY}${sessionId}`;
}

async function findSessionsDir(): Promise<string | undefined> {
  const base = fileURLToPath(new URL("../../.agent-serve", import.meta.url));
  if (!existsSync(base)) return undefined;
  for (const name of await readdir(base)) {
    const dir = path.join(base, name, "sessions");
    if (existsSync(dir)) return dir;
  }
  return undefined;
}

async function scanSession(sessionsDir: string, sessionId: string, mtimeMs: number): Promise<UsageSession | undefined> {
  const folder = path.join(sessionsDir, sessionId);
  const meta = await readSessionMeta(path.join(folder, "session.json"));
  const totals = emptyTotals();
  const turnIds: string[] = [];
  let preview = "";
  let updatedAt = meta.updatedAt;
  const eventsPath = path.join(folder, "events.ndjson");
  const lines = readline.createInterface({
    input: createReadStream(eventsPath, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  try {
    for await (const line of lines) {
      if (preview === "" && line.includes('"type":"message.received"')) {
        preview = previewFrom(line) || preview;
      }
      if (!line.includes('"type":"turn.completed"')) continue;
      const turn = turnFrom(line);
      if (turn === undefined || turnIds.includes(turn.turnId)) continue;
      turnIds.push(turn.turnId);
      totals.inputTokens += count(turn.usage.inputTokens);
      totals.outputTokens += count(turn.usage.outputTokens);
      totals.cacheReadTokens += count(turn.usage.cacheReadTokens);
      totals.cacheWriteTokens += count(turn.usage.cacheWriteTokens);
      totals.reasoningTokens += count(turn.usage.reasoningTokens);
      if (turn.at > updatedAt) updatedAt = turn.at;
    }
  } finally {
    lines.close();
  }
  if (turnIds.length === 0 && preview === "" && meta.createdAt === "") return undefined;
  return {
    ...totals,
    sessionId,
    title: meta.title,
    preview,
    channelId: meta.channelId,
    purpose: meta.purpose,
    turns: turnIds.length,
    turnIds,
    createdAt: meta.createdAt,
    updatedAt,
    sourceMtimeMs: mtimeMs,
  };
}

async function readSessionMeta(file: string): Promise<{
  title: string;
  channelId: string;
  purpose: string;
  createdAt: string;
  updatedAt: string;
}> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as {
      title?: unknown;
      channelId?: unknown;
      purpose?: unknown;
      createdAt?: unknown;
      updatedAt?: unknown;
    };
    return {
      title: typeof parsed.title === "string" ? parsed.title : "",
      channelId: typeof parsed.channelId === "string" ? parsed.channelId : "",
      purpose: typeof parsed.purpose === "string" ? parsed.purpose : "",
      createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : "",
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
    };
  } catch {
    return { title: "", channelId: "", purpose: "", createdAt: "", updatedAt: "" };
  }
}

function previewFrom(line: string): string {
  try {
    const parsed = JSON.parse(line) as { type?: string; data?: { text?: unknown } };
    if (parsed.type !== "message.received" || typeof parsed.data?.text !== "string") return "";
    return parsed.data.text.replace(/\s+/g, " ").trim().slice(0, 160);
  } catch {
    return "";
  }
}

function turnFrom(line: string): { turnId: string; at: string; usage: Partial<UsageTotals> } | undefined {
  try {
    const parsed = JSON.parse(line) as {
      type?: string;
      turnId?: unknown;
      index?: unknown;
      at?: unknown;
      data?: { usage?: Partial<UsageTotals> };
    };
    if (parsed.type !== "turn.completed" || parsed.data?.usage === undefined) return undefined;
    const turnId =
      typeof parsed.turnId === "string"
        ? parsed.turnId
        : `index-${typeof parsed.index === "number" ? parsed.index : turnIdFallback()}`;
    return {
      turnId,
      at: typeof parsed.at === "string" ? parsed.at : "",
      usage: parsed.data.usage,
    };
  } catch {
    return undefined;
  }
}

function turnIdFallback(): number {
  return Date.now();
}

function asSession(value: unknown): UsageSession | undefined {
  if (!isRecord(value) || typeof value.sessionId !== "string") return undefined;
  const totals = emptyTotals();
  return {
    sessionId: value.sessionId,
    title: typeof value.title === "string" ? value.title : "",
    preview: typeof value.preview === "string" ? value.preview : "",
    channelId: typeof value.channelId === "string" ? value.channelId : "",
    purpose: typeof value.purpose === "string" ? value.purpose : "",
    turns: count(value.turns),
    turnIds: Array.isArray(value.turnIds) ? value.turnIds.filter((id) => typeof id === "string") : [],
    createdAt: typeof value.createdAt === "string" ? value.createdAt : "",
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : "",
    sourceMtimeMs: count(value.sourceMtimeMs),
    inputTokens: count(value.inputTokens ?? totals.inputTokens),
    outputTokens: count(value.outputTokens),
    cacheReadTokens: count(value.cacheReadTokens),
    cacheWriteTokens: count(value.cacheWriteTokens),
    reasoningTokens: count(value.reasoningTokens),
  };
}

function asIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((id) => typeof id === "string" && /^ses_[A-Za-z0-9]+$/.test(id));
}

function addTotals(left: UsageTotals, right: UsageTotals): UsageTotals {
  return {
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    cacheReadTokens: left.cacheReadTokens + right.cacheReadTokens,
    cacheWriteTokens: left.cacheWriteTokens + right.cacheWriteTokens,
    reasoningTokens: left.reasoningTokens + right.reasoningTokens,
  };
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatNum(value: number): string {
  return value.toLocaleString("vi-VN");
}

function formatUsd(value: number): string {
  const digits = value !== 0 && Math.abs(value) < 1 ? 4 : 2;
  return value.toLocaleString("vi-VN", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function formatTime(value: string): string {
  if (value === "") return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("vi-VN", { dateStyle: "short", timeStyle: "short" }).format(date);
}

function chatIcon(): string {
  return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3.5h11a1 1 0 0 1 1 1V10a1 1 0 0 1-1 1H6.8L3.5 13.2V11h-1a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
}

function mapIcon(): string {
  return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3.5 6 2.2l4 1.6 3.5-1.3v10.1L10 14l-4-1.6-3.5 1.3V3.5Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M6 2.2v10.2M10 3.8v10.2" stroke="currentColor" stroke-width="1.4"/></svg>`;
}

function tokenIcon(): string {
  return `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2.2" y="2.2" width="11.6" height="11.6" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5 6.2h6M5 8.5h4.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`;
}

function escapeText(value: string): string {
  return value.replace(/[&<>]/g, (char) => (char === "&" ? "&amp;" : char === "<" ? "&lt;" : "&gt;"));
}

function escapeAttr(value: string): string {
  return escapeText(value).replace(/"/g, "&quot;");
}
