import { createReadStream, existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { escapeAttr, escapeText, refreshIcon, renderShell, type BoardPart } from "./ui-shell";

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
  /** Phần đã nằm trong tổng nhưng chạy bằng gói Claude, Cursor không trừ tiền. */
  claude?: UsageTotals;
};

type TurnUsage = Partial<UsageTotals> & { provider?: unknown };
type UsageTurn = {
  sessionId: string;
  turnId: string;
  at: string;
  channelId: string;
  title: string;
  usage: TurnUsage;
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

export function cursorCharge(row: UsageTotals & { claude?: UsageTotals }): CursorCharge {
  const claude = row.claude ?? emptyTotals();
  const cacheReadTokens = row.cacheReadTokens - claude.cacheReadTokens;
  const freshInputTokens = Math.max(0, row.inputTokens - claude.inputTokens - cacheReadTokens);
  const outputTokens = row.outputTokens - claude.outputTokens;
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
    claude: addClaude(base.claude, turn.usage),
  };
}

export function addClaude(prior: UsageTotals | undefined, usage: TurnUsage): UsageTotals | undefined {
  return usage.provider === "claude" ? addTotals(prior ?? emptyTotals(), readTotals(usage)) : prior;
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
  const part = renderUsagePart(input);
  return renderShell({
    base: input.playgroundBase,
    current: "token",
    title: "Token",
    description: "Token và chi phí Cursor theo từng hội thoại của product-ops.",
    body: part.body,
    css: part.css,
    script: part.script,
  });
}

export function renderUsagePart(input: {
  rows: UsageSession[];
  playgroundBase: string;
  rebuildHref: string;
}): BoardPart {
  const sum = {
    ...input.rows.reduce<UsageTotals>((acc, row) => addTotals(acc, row), emptyTotals()),
    claude: input.rows.reduce<UsageTotals>((acc, row) => addTotals(acc, row.claude ?? emptyTotals()), emptyTotals()),
  };
  const charged = cursorCharge(sum);
  const turns = input.rows.reduce((n, row) => n + row.turns, 0);
  const showWrite = sum.cacheWriteTokens > 0;
  const showReasoning = sum.reasoningTokens > 0;
  const numCell = (label: string, value: number, show = true) =>
    show ? `<td class="num" data-label="${label}" data-sort="${value}">${formatNum(value)}</td>` : "";
  const body = input.rows
    .map((row) => {
      const label = row.title || row.preview || row.sessionId;
      const href = `/?session=${encodeURIComponent(row.sessionId)}#hoi-thoai`;
      const charge = cursorCharge(row);
      const text = `${label} ${row.sessionId} ${row.channelId} ${row.purpose}`.toLowerCase();
      const purpose = row.purpose === "live" ? "ok" : row.purpose === "eval" ? "warn" : "";
      return `<tr data-text="${escapeAttr(text)}">
        <td class="talk"><a href="${escapeAttr(href)}" data-open-session="${escapeAttr(row.sessionId)}" title="${escapeAttr(label)}">${escapeText(shorten(label, 80))}</a><span class="meta mono">${escapeText(row.sessionId)}</span></td>
        <td class="num charge" data-label="Cursor trừ" data-sort="${charge.usd}">${formatUsd(charge.usd)}</td>
        <td data-label="Kênh">${escapeText(row.channelId || "—")}</td>
        <td data-label="Loại">${row.purpose === "" ? "—" : `<span class="pill ${purpose}">${escapeText(row.purpose)}</span>`}</td>
        ${numCell("Lượt", row.turns)}${numCell("Input", row.inputTokens)}${numCell("Output", row.outputTokens)}${numCell("Cache đọc", row.cacheReadTokens)}
        ${numCell("Cache ghi", row.cacheWriteTokens, showWrite)}${numCell("Reasoning", row.reasoningTokens, showReasoning)}
        <td class="when" data-label="Cập nhật" data-sort="${escapeAttr(row.updatedAt)}">${escapeText(formatTime(row.updatedAt))}</td>
      </tr>`;
    })
    .join("");
  const sortHead = (label: string, kind: "num" | "text", extra = "") =>
    `<th class="${kind === "num" ? "num" : ""}${extra}" aria-sort="none" data-kind="${kind}"><button type="button" class="sort">${escapeText(label)}<span class="arrow" aria-hidden="true"></span></button></th>`;
  const footNum = (value: number, show = true) => (show ? `<td class="num">${formatNum(value)}</td>` : "");
  const table =
    input.rows.length === 0
      ? `<p class="empty">Chưa có hội thoại nào ghi nhận token. Mở hội thoại và gửi một tin, rồi quay lại đây.</p>`
      : `<div class="table-scroll">
      <table class="data" id="usage">
        <thead><tr>
          <th>Hội thoại</th>${sortHead("Cursor trừ", "num", " charge")}<th>Kênh</th><th>Loại</th>
          ${sortHead("Lượt", "num")}${sortHead("Input", "num")}${sortHead("Output", "num")}${sortHead("Cache đọc", "num")}
          ${showWrite ? sortHead("Cache ghi", "num") : ""}${showReasoning ? sortHead("Reasoning", "num") : ""}${sortHead("Cập nhật", "text")}
        </tr></thead>
        <tbody>${body}</tbody>
        <tfoot><tr>
          <td class="talk">Tổng ${formatNum(input.rows.length)} hội thoại</td>
          <td class="num charge" data-label="Cursor trừ">${formatUsd(charged.usd)}</td>
          <td class="blank"></td><td class="blank"></td>
          ${footNum(turns)}${footNum(sum.inputTokens)}${footNum(sum.outputTokens)}${footNum(sum.cacheReadTokens)}
          ${footNum(sum.cacheWriteTokens, showWrite)}${footNum(sum.reasoningTokens, showReasoning)}
          <td class="blank"></td>
        </tr></tfoot>
      </table>
    </div>`;
  const page = `<div class="wrap">
    <header class="page-head">
      <div>
        <h2>Token theo hội thoại</h2>
        <p class="lede">Cursor trừ ${formatUsd(charged.usd)} cho ${formatNum(input.rows.length)} hội thoại, ${formatNum(turns)} lượt. Lượt chạy bằng gói Claude không tính tiền ở đây.</p>
      </div>
      <div class="actions"><a class="btn" href="${escapeAttr(input.rebuildHref)}">${refreshIcon()}Quét lại log</a></div>
    </header>
    <dl class="stats">
      <div class="stat lead"><dt>Cursor trừ</dt><dd class="value">${formatUsd(charged.usd)}</dd></div>
      <div class="stat"><dt>Input bị trừ</dt><dd>${formatNum(charged.freshInputTokens)}</dd></div>
      <div class="stat"><dt>Cache đọc bị trừ</dt><dd>${formatNum(charged.cacheReadTokens)}</dd></div>
      <div class="stat"><dt>Output bị trừ</dt><dd>${formatNum(charged.outputTokens)}</dd></div>
    </dl>
    <details class="howto panel">
      <summary><span class="chev" aria-hidden="true"></span>Cách tính tiền</summary>
      <ul>
        <li>Đơn giá là của Grok 4.7 Fast. Token của lượt chạy bằng gói Claude vẫn đếm trong bảng, nhưng Cursor không trừ tiền.</li>
        <li>Input chưa nằm trong cache: $4 cho 1 triệu token. Cache đọc: $1. Output: $12.</li>
        <li>Input trong log đã gồm phần cache đọc, nên phần cache chỉ được tính một lần.</li>
        <li>Input của một hội thoại là tổng từng lần gọi model. Sáu lần gọi lại cả prompt thì input thành sáu lần số đó.</li>
        <li>Reasoning nằm trong output. Cache ghi không có đơn giá trên model này.</li>
        <li>Lượt có input trên 256 nghìn token dùng đơn giá Fast 500k.</li>
      </ul>
    </details>
    <section class="block" aria-labelledby="list-h">
      <div class="block-head">
        <h2 id="list-h">Từng hội thoại</h2>
        ${input.rows.length === 0 ? "" : `<div class="field filter"><label for="usage-q">Lọc hội thoại</label><input class="input" id="usage-q" type="search" placeholder="Tiêu đề, mã phiên, kênh" autocomplete="off" /></div>`}
      </div>
      ${table}
      <p class="empty" id="usage-none" hidden>Không có hội thoại nào khớp bộ lọc.</p>
    </section>
  </div>`;
  return { body: page, css: USAGE_CSS, script: USAGE_SCRIPT };
}

const USAGE_CSS = `
.howto { margin-top: 16px; }
.howto summary { display: flex; align-items: center; gap: 12px; min-height: 52px; padding: 0 18px; cursor: pointer; list-style: none; font-weight: 500; color: var(--ink-2); }
.howto summary::-webkit-details-marker { display: none; }
.howto summary:hover { color: var(--ink); }
.howto ul { margin: 0; padding: 0 20px 18px 46px; color: var(--ink-2); display: grid; gap: 6px; max-width: 80ch; }
.chev { width: 8px; height: 8px; border-right: 1.5px solid var(--muted); border-bottom: 1.5px solid var(--muted); transform: rotate(-45deg); transition: transform 150ms var(--ease); flex: none; }
.howto[open] .chev { transform: rotate(45deg); }
.block-head { align-items: flex-end; }
.filter { width: min(360px, 100%); }
table.data th .sort { display: inline-flex; align-items: center; gap: 6px; min-height: 32px; padding: 0; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; white-space: nowrap; }
table.data th .sort:hover { color: var(--ink); }
table.data th .arrow { width: 0; height: 0; border-left: 4px solid transparent; border-right: 4px solid transparent; border-top: 5px solid currentColor; opacity: .35; }
table.data th[aria-sort="ascending"] .arrow { border-top: 0; border-bottom: 5px solid currentColor; opacity: 1; }
table.data th[aria-sort="descending"] .arrow { opacity: 1; }
#usage th, #usage td { padding-left: 12px; padding-right: 12px; }
.talk { min-width: 200px; max-width: 260px; }
.talk a { display: block; color: var(--ink); text-decoration: none; font-weight: 500; line-height: 1.45; overflow-wrap: anywhere; }
.talk a:hover { color: var(--accent); text-decoration: underline; }
.meta { display: block; margin-top: 2px; color: var(--muted); font-size: 12px; }
td.charge, th.charge { background: #f3f7ff; }
td.charge { color: var(--accent-deep); font-weight: 600; }
.when { color: var(--muted); white-space: nowrap; }
@media (max-width: 640px) {
  .table-scroll { overflow: visible; background: transparent; border: 0; }
  #usage, #usage tbody, #usage tfoot, #usage tr, #usage td { display: block; }
  #usage thead { display: none; }
  #usage tr { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 16px; margin-bottom: 10px; padding: 14px 16px; border: 1px solid var(--line); border-radius: var(--r-lg); background: var(--surface); }
  #usage td { padding: 0; border: 0; text-align: left !important; background: none; }
  #usage td[data-label]::before { content: attr(data-label); display: block; margin-bottom: 2px; color: var(--muted); font-size: 12px; font-weight: 400; }
  #usage td.talk { grid-column: 1 / -1; min-width: 0; max-width: none; }
  #usage td.talk a { display: flex; align-items: center; min-height: 44px; }
  #usage td.blank { display: none; }
  #usage tfoot tr { background: var(--accent-soft); border-color: #c9d8ff; }
}
`;

const USAGE_SCRIPT = `
(() => {
  const table = document.getElementById("usage");
  const none = document.getElementById("usage-none");
  document.getElementById("usage-q")?.addEventListener("input", (event) => {
    const q = event.target instanceof HTMLInputElement ? event.target.value.trim().toLowerCase() : "";
    let shown = 0;
    for (const row of document.querySelectorAll("#usage tbody tr")) {
      if (!(row instanceof HTMLElement)) continue;
      row.hidden = q !== "" && !(row.dataset.text || "").includes(q);
      if (!row.hidden) shown += 1;
    }
    if (none) none.hidden = shown > 0;
  });
  document.querySelectorAll("#usage .sort").forEach((button) => {
    button.addEventListener("click", () => {
      if (!(button instanceof HTMLElement) || !table) return;
      const th = button.closest("th");
      if (!th) return;
      const col = th.cellIndex;
      const dir = th.getAttribute("aria-sort") === "descending" ? "ascending" : "descending";
      table.querySelectorAll("thead th").forEach((cell) => cell.hasAttribute("aria-sort") && cell.setAttribute("aria-sort", "none"));
      th.setAttribute("aria-sort", dir);
      const body = table.querySelector("tbody");
      if (!body) return;
      const value = (row) => row.children[col]?.getAttribute("data-sort") || "";
      const rows = [...body.querySelectorAll("tr")].sort((a, b) => {
        const x = value(a), y = value(b);
        const cmp = th.dataset.kind === "text" ? x.localeCompare(y) : Number(x) - Number(y);
        return dir === "ascending" ? cmp : -cmp;
      });
      body.append(...rows);
    });
  });
})();
`;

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
  let claude: UsageTotals | undefined;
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
      claude = addClaude(claude, turn.usage);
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
    claude,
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

function turnFrom(line: string): { turnId: string; at: string; usage: TurnUsage } | undefined {
  try {
    const parsed = JSON.parse(line) as {
      type?: string;
      turnId?: unknown;
      index?: unknown;
      at?: unknown;
      data?: { usage?: TurnUsage };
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
    ...readTotals(value),
    claude: isRecord(value.claude) ? readTotals(value.claude) : undefined,
  };
}

function readTotals(value: { [K in keyof UsageTotals]?: unknown }): UsageTotals {
  return {
    inputTokens: count(value.inputTokens),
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

function shorten(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;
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

