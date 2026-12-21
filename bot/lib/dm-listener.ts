// Cửa vào DM: owner nhắn cho bot trong Lark, bot chạy phòng như tin trên web và trả lời trong đúng DM đó.
// Host lo: nhận event, chỉ owner, dedupe theo message_id, nối session theo chat, gửi trả lời. Hiểu yêu cầu nằm ở prompt.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import type { SendMessageFn } from "@grok/agent-sdk/channels";
import type { HostKvApi } from "@grok/agent-sdk/kv";
import { larkBin, redact, withLarkProfile } from "./lark-bin";
import { larkDmSender, resolveOwnerOpenId } from "./report/deliver";

export type DmEvent = {
  messageId: string;
  chatId: string;
  chatType: string;
  senderId: string;
  senderType: string;
  messageType: string;
  content: string;
  createTime: string;
};

/** One NDJSON line from `lark-cli event consume im.message.receive_v1`. Undefined for anything that is not a message. */
export function parseDmEvent(line: string): DmEvent | undefined {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const event = (raw.event && typeof raw.event === "object" ? raw.event : raw) as Record<string, unknown>;
  const str = (k: string) => (typeof event[k] === "string" ? (event[k] as string) : "");
  const messageId = str("message_id");
  const chatId = str("chat_id");
  if (!/^om_[A-Za-z0-9_-]+$/.test(messageId) || !/^oc_[A-Za-z0-9]+$/.test(chatId)) return undefined;
  return {
    messageId,
    chatId,
    chatType: str("chat_type"),
    senderId: str("sender_id"),
    senderType: str("sender_type"),
    messageType: str("message_type"),
    content: str("content"),
    createTime: str("create_time"),
  };
}

export type DmDecision = { handle: true } | { handle: false; reason: string };

/**
 * Only a direct message from the owner opens a turn. Group messages and everyone else are dropped without a
 * reply: the outbound rule is still "DM the owner only", so the bot never answers a stranger.
 */
export function dmDecision(ev: DmEvent, ownerOpenId: string | undefined): DmDecision {
  if (ev.chatType !== "p2p") return { handle: false, reason: `bỏ qua tin ${ev.chatType || "?"}, chỉ nhận DM` };
  if (ev.senderType && ev.senderType !== "user") return { handle: false, reason: `bỏ qua người gửi loại ${ev.senderType}` };
  if (!ownerOpenId) return { handle: false, reason: "chưa biết open_id của owner (LARK_OWNER_OPEN_ID)" };
  if (ev.senderId !== ownerOpenId) return { handle: false, reason: `bỏ qua DM từ ${ev.senderId || "?"}: không phải owner` };
  if (!ev.content.trim()) return { handle: false, reason: `tin ${ev.messageType || "?"} không có nội dung chữ` };
  return { handle: true };
}

/** Lark text messages are capped; long answers go out in order as several messages. */
export function splitReply(text: string, max = 3_500): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const cut = Math.max(rest.lastIndexOf("\n", max), Math.floor(max / 2));
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

export type DmStatus = {
  phase: "stopped" | "starting" | "ready" | "exited";
  owner: string;
  startedAt?: number;
  lastEventAt?: number;
  handled: number;
  skipped: number;
  restarts: number;
  logs: string[];
};

type State = {
  send?: SendMessageFn;
  kv?: HostKvApi;
  logger?: (line: string) => void;
  child?: ChildProcess;
  stopping: boolean;
  timer?: NodeJS.Timeout;
  owner?: string;
  status: DmStatus;
};

const RESTART_DELAYS_MS = [5_000, 15_000, 60_000];
const MAX_LOGS = 200;
const seenKey = (messageId: string) => `dm/seen/${messageId}`;
const s: State = { stopping: false, status: { phase: "stopped", owner: "", handled: 0, skipped: 0, restarts: 0, logs: [] } };

function log(line: string): void {
  const text = `${new Date().toISOString()} ${redact(line)}`;
  s.status.logs = [...s.status.logs, text].slice(-MAX_LOGS);
  s.logger?.(`[lark-dm] ${redact(line)}`);
}

export function bindDm(args: { send: SendMessageFn; kv: HostKvApi; logger: (line: string) => void }): void {
  s.send = args.send;
  s.kv = args.kv;
  s.logger = args.logger;
}

export function dmStatus(): DmStatus {
  return { ...s.status, logs: s.status.logs.slice(-50) };
}

export async function startDm(): Promise<{ ok: boolean; error?: string }> {
  if (s.child) return { ok: true };
  const bin = larkBin();
  if (!bin) {
    log("không thấy lark-cli, không nghe DM");
    return { ok: false, error: "Không thấy lark-cli trên máy này." };
  }
  s.owner = await resolveOwnerOpenId();
  s.status.owner = s.owner ?? "";
  if (!s.owner) log("chưa biết open_id của owner: mọi DM sẽ bị bỏ qua");
  s.stopping = false;
  spawnConsumer(bin, 0);
  return { ok: true };
}

export async function stopDm(): Promise<void> {
  s.stopping = true;
  if (s.timer) clearTimeout(s.timer);
  s.timer = undefined;
  const child = s.child;
  s.child = undefined;
  child?.kill("SIGTERM");
  s.status.phase = "stopped";
}

function spawnConsumer(bin: string, attempt: number): void {
  s.status.phase = "starting";
  const child = spawn(bin, withLarkProfile(["event", "consume", "im.message.receive_v1", "--as", "bot"]), {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, LARKSUITE_CLI_NO_UPDATE_NOTIFIER: "1", LARKSUITE_CLI_NO_SKILLS_NOTIFIER: "1" },
  });
  s.child = child;
  s.status.startedAt = Date.now();
  log(`bắt đầu nghe DM (lần ${attempt + 1})`);
  createInterface({ input: child.stdout! }).on("line", (line) => {
    s.status.phase = "ready";
    const ev = parseDmEvent(line);
    if (ev) void onEvent(ev).catch((error) => log(`lỗi xử lý ${ev.messageId}: ${error instanceof Error ? error.message : error}`));
  });
  createInterface({ input: child.stderr! }).on("line", (line) => {
    if (/ready|connected|listening/i.test(line)) s.status.phase = "ready";
    if (line.trim()) log(`lark-cli: ${line.trim().slice(0, 300)}`);
  });
  child.on("exit", (code, signal) => {
    if (s.child === child) s.child = undefined;
    if (s.stopping) return;
    s.status.phase = "exited";
    s.status.restarts += 1;
    const delay = RESTART_DELAYS_MS[Math.min(attempt, RESTART_DELAYS_MS.length - 1)]!;
    log(`lark-cli dừng (code ${code ?? "-"}, ${signal ?? "-"}), chạy lại sau ${delay / 1000}s`);
    s.timer = setTimeout(() => spawnConsumer(bin, attempt + 1), delay);
  });
}

async function onEvent(ev: DmEvent): Promise<void> {
  s.status.lastEventAt = Date.now();
  const decision = dmDecision(ev, s.owner);
  if (!decision.handle) {
    s.status.skipped += 1;
    log(decision.reason);
    return;
  }
  // The event bus may deliver again after a reconnect: one turn per message.
  if (s.kv && (await s.kv.get(seenKey(ev.messageId))) !== undefined) return;
  await s.kv?.put(seenKey(ev.messageId), Date.now());
  if (!s.send) {
    log(`chưa nối channel, bỏ ${ev.messageId}`);
    return;
  }
  s.status.handled += 1;
  log(`DM ${ev.messageId}: ${ev.content.replace(/\s+/g, " ").slice(0, 80)}`);
  const sendDm = larkDmSender(s.owner!);

  if (dmCommand(ev.content) === "start") {
    const epoch = (await currentEpoch(ev.chatId)) + 1;
    await s.kv?.put(epochKey(ev.chatId), epoch);
    const r = await sendDm("Đã mở phiên mới. Các tin trước không còn trong ngữ cảnh của bot.", `dm-${ev.messageId}-0`);
    log(`/start ở ${ev.chatId}: phiên ${epoch}${r.ok ? "" : `, gửi lỗi: ${r.error}`}`);
    return;
  }

  const token = `dm:${ev.chatId}:${await currentEpoch(ev.chatId)}`;
  const startedAt = Date.now();
  const session = await s.send(ev.content, { continuationToken: token, deliveryId: ev.messageId, admission: "coalesce" });
  // A coalesced message joins the turn already running; that turn's answer is sent when it ends.
  if (session.coalesced) return;
  const progress = watchProgress(session, ev.messageId, sendDm);
  const outcome = await session.waitForCompletion();
  await progress.finish(outcome.status, Date.now() - startedAt);
  const text = outcome.status === "finished" ? outcome.result?.trim() || "(không có câu trả lời)" : `Lượt chạy ${outcome.status === "cancelled" ? "bị dừng" : "lỗi"}: ${outcome.errorMessage ?? outcome.errorCode ?? "không rõ"}`;
  const parts = splitReply(text);
  for (const [i, part] of parts.entries()) {
    const r = await sendDm(part, `dm-${ev.messageId}-${i}`);
    if (!r.ok) {
      log(`gửi trả lời ${ev.messageId} phần ${i + 1}/${parts.length} lỗi: ${r.error}`);
      return;
    }
  }
  log(`đã trả lời ${ev.messageId} (${parts.length} tin, session ${session.id})`);
}

// ===== phiên DM =====

const epochKey = (chatId: string) => `dm/epoch/${chatId}`;

async function currentEpoch(chatId: string): Promise<number> {
  const v = s.kv ? await s.kv.get(epochKey(chatId)) : undefined;
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** `/start` or `/new` opens a new session for this DM. Host-handled: no model turn. */
export function dmCommand(text: string): "start" | undefined {
  return /^\s*\/(start|new)\s*$/i.test(text) ? "start" : undefined;
}

// ===== tin tiến độ =====

export type ProgressStep = { label: string; done: boolean; id?: string };
export type ProgressState = { steps: ProgressStep[]; inputTokens: number; outputTokens: number; cacheReadTokens: number };

/** Applies one session event to the progress state. Returns true when something visible changed. */
export function applyProgressEvent(state: ProgressState, event: { type?: string; data?: unknown }): boolean {
  const d = (event.data ?? {}) as Record<string, unknown>;
  if (event.type === "subagent.called" && typeof d.name === "string") {
    state.steps.push({ id: String(d.callId ?? ""), label: `giao ${d.name}${typeof d.description === "string" && d.description ? ` (${d.description})` : ""}`, done: false });
    return true;
  }
  if (event.type === "subagent.completed") {
    const step = state.steps.find((x) => x.id === String(d.callId ?? "") && !x.done);
    if (step) step.done = true;
    return Boolean(step);
  }
  if (event.type === "actions.requested" && Array.isArray(d.calls)) {
    let changed = false;
    for (const call of d.calls as Record<string, unknown>[]) {
      const label = toolLabel(String(call.toolName ?? ""), (call.args ?? {}) as Record<string, unknown>);
      if (!label) continue;
      state.steps.push({ id: String(call.callId ?? ""), label, done: false });
      changed = true;
    }
    return changed;
  }
  if (event.type === "action.result") {
    const step = state.steps.find((x) => x.id === String(d.callId ?? "") && !x.done);
    if (step) step.done = true;
    return Boolean(step);
  }
  if (event.type === "model_call.completed") {
    const u = (d.usage ?? {}) as Record<string, unknown>;
    state.inputTokens += Number(u.inputTokens) || 0;
    state.outputTokens += Number(u.outputTokens) || 0;
    state.cacheReadTokens += Number(u.cacheReadTokens) || 0;
  }
  return false;
}

function toolLabel(name: string, args: Record<string, unknown>): string | undefined {
  if (!name || name === "task") return undefined; // `task` shows up as subagent.called
  if (name === "read" && typeof args.path === "string") {
    const skill = /skills\/([^/]+)\//.exec(args.path)?.[1];
    return skill ? `đọc skill ${skill}` : `đọc ${args.path.split("/").pop()}`;
  }
  const action = typeof args.action === "string" ? ` ${args.action}` : "";
  return `${name}${action}`;
}

const fmtTokens = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/** The single progress message, edited in place. Shows the last steps, not the whole list. */
export function progressText(state: ProgressState, end?: { status: string; ms: number }, maxLines = 12): string {
  const shown = state.steps.slice(-maxLines);
  const hidden = state.steps.length - shown.length;
  const lines = shown.map((x) => `${x.done ? "✓" : end ? "·" : "…"} ${x.label}`);
  const head = end
    ? `${end.status === "finished" ? "Xong" : end.status === "cancelled" ? "Dừng" : "Lỗi"} sau ${Math.round(end.ms / 1000)}s · ${state.steps.length} bước · token vào ${fmtTokens(state.inputTokens)} (cache ${fmtTokens(state.cacheReadTokens)}), ra ${fmtTokens(state.outputTokens)}`
    : "Đang làm:";
  return [head, ...(hidden > 0 ? [`(+${hidden} bước trước)`] : []), ...lines].join("\n");
}

const EDIT_EVERY_MS = 3_000;
const MAX_EDITS = 15;

/**
 * Follows the session's events during one turn. The progress message is sent only once the turn takes a real
 * step (a tool or a subagent), so small talk stays a single reply. Edits are throttled and capped.
 */
function watchProgress(session: { getEventStream(): Promise<ReadableStream<Uint8Array>> }, messageId: string, sendDm: ReturnType<typeof larkDmSender>) {
  const state: ProgressState = { steps: [], inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
  let progressId: string | undefined;
  let edits = 0;
  let lastEdit = 0;
  let pending: NodeJS.Timeout | undefined;
  let busy: Promise<void> = Promise.resolve();
  let stopped = false;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

  const push = (final = false, end?: { status: string; ms: number }) => {
    busy = busy.then(async () => {
      if (state.steps.length === 0) return;
      const text = progressText(state, end);
      if (!progressId) {
        const r = await sendDm(text, `dm-${messageId}-p`);
        progressId = r.ok ? r.externalId : undefined;
        lastEdit = Date.now();
        return;
      }
      if (!final && edits >= MAX_EDITS - 1) return; // keep one edit for the final line
      edits += 1;
      lastEdit = Date.now();
      const r = await editMessage(progressId, text);
      if (!r.ok) log(`sửa tin tiến độ lỗi: ${r.error}`);
    });
    return busy;
  };
  const schedule = () => {
    if (pending || stopped) return;
    const wait = Math.max(0, EDIT_EVERY_MS - (Date.now() - lastEdit));
    pending = setTimeout(() => {
      pending = undefined;
      void push();
    }, wait);
  };

  const follow = (async () => {
    try {
      reader = (await session.getEventStream()).getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done || stopped) break;
        buf += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let event: { type?: string; data?: unknown };
          try {
            event = JSON.parse(line) as { type?: string; data?: unknown };
          } catch {
            continue;
          }
          if (applyProgressEvent(state, event)) schedule();
          if (event.type === "turn.completed" || event.type === "turn.failed" || event.type === "turn.cancelled") return;
        }
      }
    } catch (error) {
      if (!stopped) log(`không đọc được event của session: ${error instanceof Error ? error.message : error}`);
    }
  })();

  return {
    async finish(status: string, ms: number): Promise<void> {
      // Let the stream drain the usage of the last model call before the final line.
      await Promise.race([follow, new Promise((r) => setTimeout(r, 1_500))]);
      stopped = true;
      if (pending) clearTimeout(pending);
      void reader?.cancel().catch(() => undefined);
      await push(true, { status, ms });
    },
  };
}

function editMessage(messageId: string, text: string): Promise<{ ok: boolean; error?: string }> {
  const bin = larkBin();
  if (!bin) return Promise.resolve({ ok: false, error: "không thấy lark-cli" });
  return new Promise((resolve) => {
    execFile(bin, withLarkProfile(["im", "+messages-edit", "--as", "bot", "--message-id", messageId, "--text", text, "--format", "json"]), { timeout: 20_000, env: { ...process.env, LARKSUITE_CLI_NO_UPDATE_NOTIFIER: "1", LARKSUITE_CLI_NO_SKILLS_NOTIFIER: "1" } }, (error, stdout, stderr) => {
      resolve(error ? { ok: false, error: redact(`${stderr} ${stdout}`).trim().slice(0, 200) || error.message } : { ok: true });
    });
  });
}
