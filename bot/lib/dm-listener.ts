// Cửa vào DM: owner nhắn cho bot trong Lark, bot chạy phòng như tin trên web và trả lời trong đúng DM đó.
// Host lo: nhận event, chỉ owner, dedupe theo message_id, nối session theo chat, gửi trả lời. Hiểu yêu cầu nằm ở prompt.
import { spawn, type ChildProcess } from "node:child_process";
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
  const session = await s.send(ev.content, { continuationToken: `dm:${ev.chatId}`, deliveryId: ev.messageId, admission: "coalesce" });
  // A coalesced message joins the turn already running; that turn's answer is sent when it ends.
  if (session.coalesced) return;
  const outcome = await session.waitForCompletion();
  const text = outcome.status === "finished" ? outcome.result?.trim() || "(không có câu trả lời)" : `Lượt chạy ${outcome.status === "cancelled" ? "bị dừng" : "lỗi"}: ${outcome.errorMessage ?? outcome.errorCode ?? "không rõ"}`;
  const sendDm = larkDmSender(s.owner!);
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
