export type BotState = "running" | "free";

export type BotSnapshot = { id: string; label: string; state: BotState };

export type RoomKind = "classify" | "specialist" | "judge" | "output" | "outside";

export type RoomCard = {
  id: string;
  label: string;
  defaultLabel: string;
  inRoom: boolean;
  kind: RoomKind;
  description: string;
  prompt: string;
  shape: string;
  tools: string[];
  skills: string[];
  mcp: string[];
  larkCli: string;
  gates: { tool: string; open: boolean; detail: string }[];
  hints: string[];
};

export type SessionTrail = {
  id: string;
  at: number;
  preview: string;
  names: string[];
  running: boolean;
  confirm?: boolean;
};

export type TalkItem = { kind: "user" | "thought" | "run" | "say"; text: string; name: string };

export type TalkStatus = "running" | "done" | "cancelled" | "failed";

export type TalkStep = { at: string; name: string; detail: string; ms: number; open: boolean };

export type TalkTranscript = {
  id: string;
  items: TalkItem[];
  waiting: boolean;
  status: TalkStatus;
  startedAt: string;
  endedAt: string;
  meter: {
    calls: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    reasoningTokens: number;
    usd: number;
  };
  steps: TalkStep[];
};

export type AgentResult = { kind: "lines" | "absent"; lines: string[]; input: string; route: string | null };

export type TraceTool = { name: string; detail: string };
export type TraceAgent = { id: string; input: string; output: string; tools: TraceTool[]; log: string };
export type TraceTurn = { index: number; preview: string; gateway: TraceTool[]; agents: TraceAgent[]; log: string };

export type CaseRow = {
  path: string;
  agent: string;
  grade: number;
  turn: number;
  session: string;
  wrong: string;
  wish: string;
  settled: string;
};

export type PlanRow = {
  path: string;
  agent: string;
  status: "draft" | "approved" | "done";
  cases: string[];
  preview: string;
  body: string;
};

export type SavedPrdFile = { path: string; kind: "index" | "change" | "section" | "item" | "page"; label: string };

export type UsageSession = {
  sessionId: string;
  title: string;
  preview: string;
  channelId: string;
  purpose: string;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  updatedAt: string;
  /** Phần chạy bằng gói Claude, Cursor không trừ tiền. */
  claude?: { inputTokens: number; outputTokens: number; cacheReadTokens: number };
};

export type RelayPhase = "stopped" | "starting" | "ready" | "exited";

export type RelayChat = { chatId: string; name: string; mode: string; external: boolean; subscribedAt?: number };

export type RelayItem = {
  messageId: string;
  chatId: string;
  chatName: string;
  at: number;
  senderName: string;
  preview: string;
  status: "queued" | "running" | "sent" | "skipped" | "failed";
  sessionId?: string;
  note?: string;
};

export type RelayStatus = {
  phase: RelayPhase;
  identity: string;
  intervalMs: number;
  startedAt?: number;
  readyAt?: number;
  lastPollAt?: number;
  nextPollAt?: number;
  lastEventAt?: number;
  lastError?: string;
  retryAt?: number;
  attempts: number;
  autoStart: boolean;
  subscriptions: RelayChat[];
  received: number;
  sent: number;
  failed: number;
  recent: RelayItem[];
  logs: { at: number; line: string }[];
  check?: { at: number; userReady: boolean; canRead: boolean; detail: string };
};

export type RelayDirectory = { at?: number; chats: RelayChat[]; subscriptions: RelayChat[] };
