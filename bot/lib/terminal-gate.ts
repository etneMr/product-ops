import { resolve } from "node:path";
import { createFileKv } from "./file-kv";
import { combineReaders, createGrafanaReader, createMeegleReader } from "./meegle-reader";
import { bindRelay, refreshDirectory, relayDirectory, relayStatus, startRelay, stopRelay, subscribeChats } from "./relay-runner";

/**
 * Terminal entrance to the Phase 2 flow: Lark poll -> batches -> triage ->
 * incidents -> "session" for each batch. It runs outside the agent server,
 * so a session is not sent to a room; its prompt is printed instead. State
 * lives in its own file and never touches the server's `.agent-serve` kv.
 */
export type GateOptions = {
  chats: string[];
  once: boolean;
  list: boolean;
  stateFile: string;
};

export function parseGateArgs(argv: string[]): GateOptions {
  const chats: string[] = [];
  let once = false;
  let list = false;
  let stateFile = ".agent-serve/terminal-gate/kv.json";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--chat") chats.push(...(argv[++i] ?? "").split(",").filter(Boolean));
    else if (arg === "--once") once = true;
    else if (arg === "--list") list = true;
    else if (arg === "--state") stateFile = argv[++i] ?? stateFile;
    else throw new Error(`đối số không hợp lệ: ${arg}`);
  }
  return { chats, once, list, stateFile: resolve(stateFile) };
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export async function runGate(options: GateOptions): Promise<number> {
  process.env.LARK_INCIDENT_PIPELINE = "1";
  const kv = createFileKv(options.stateFile);
  let n = 0;
  bindRelay({
    kv,
    mcp: combineReaders(createMeegleReader(process.env.MEEGLE_MCP_TOKEN), createGrafanaReader(process.env.BIFROST_API_KEY)),
    logger: (line) => console.log(`${new Date().toLocaleTimeString("vi-VN")}  ${line}`),
    send: async (prompt) => {
      n += 1;
      console.log(`\n┌── phiên ${n} (sẽ vào room khi chạy dưới server) ──\n${prompt}\n└──\n`);
      return { id: `terminal_${Date.now()}_${n}` } as never;
    },
  });
  await sleep(200);

  if (options.list || options.chats.length > 0) {
    const refreshed = await refreshDirectory();
    if (!refreshed.ok) {
      console.error(refreshed.error);
      return 1;
    }
    const directory = await relayDirectory();
    if (options.list) {
      for (const chat of directory.chats) console.log(`${chat.chatId}  ${chat.name}`);
      return 0;
    }
    const result = await subscribeChats(options.chats);
    if (!result.ok) {
      console.error(result.error);
      return 1;
    }
  }

  const started = startRelay();
  if (!started.ok) {
    console.error(started.error);
    return 1;
  }
  const subs = relayStatus().subscriptions;
  if (subs.length === 0) {
    console.error("chưa theo dõi nhóm nào. Chạy với --list để xem, rồi --chat oc_xxx.");
    await stopRelay();
    return 1;
  }

  let stop = false;
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => (stop = true));
  console.log(`đang theo dõi ${subs.map((c) => c.name).join(", ")}. Ctrl+C để dừng.`);
  const first = relayStatus().lastPollAt;
  while (!stop) {
    await sleep(500);
    const status = relayStatus();
    if (options.once && status.lastPollAt !== first && status.lastPollAt !== undefined) break;
    if (options.once && status.phase === "exited" && status.attempts >= 3) {
      console.error(`poll lỗi: ${status.lastError}`);
      await stopRelay();
      return 1;
    }
  }
  await stopRelay();
  const status = relayStatus();
  console.log(`\nxong: ${status.received} tin vào phiên, ${status.failed} lỗi gửi.`);
  return 0;
}
