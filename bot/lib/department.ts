/** Graph of the intake room. The model reads it through the room tool. */

export const ROOM_ROUTE_IDS = [
  "fyi",
  "need-input",
  "find-bug",
  "check-bug",
  "prd-digest",
  "summarize-report",
  "clarify",
  "coding",
] as const;

export type RoomRoute = (typeof ROOM_ROUTE_IDS)[number];
export type RoomVerdict = "pass" | "retry" | "ask";
export type RoomKind = "classify" | "specialist" | "judge" | "output" | "outside";

export type RoomNode = {
  id: string;
  label: string;
  kind: RoomKind;
  tools: string[];
  skills: string[];
  mcp: string[];
  larkCli: boolean;
  empty?: boolean;
};

export type RoomRouteSpec = {
  id: RoomRoute;
  label: string;
  to: string;
  direct: boolean;
};

export type RoomEdge = {
  from: string;
  to: string;
  when: string;
};

export type RoomGate = {
  tool: string;
  actions?: string[];
  agents: string[];
  note: string;
};

export const CLASSIFY_ID = "classify";
export const JUDGE_ID = "judge";
export const OUTPUT_ID = "output";

export const ROOM_ROUTES: RoomRouteSpec[] = [
  { id: "fyi", label: "Tin chỉ cần tóm tắt", to: OUTPUT_ID, direct: true },
  { id: "need-input", label: "Thiếu dữ kiện", to: OUTPUT_ID, direct: true },
  { id: "find-bug", label: "Log trong yêu cầu", to: "find-bug", direct: false },
  { id: "check-bug", label: "Bug với source", to: "check-bug", direct: false },
  { id: "prd-digest", label: "PRD", to: "prd-digest", direct: false },
  { id: "summarize-report", label: "Tóm tắt", to: "summarize-report", direct: false },
  { id: "clarify", label: "Lệch PRD đã lưu", to: "clarify", direct: false },
  { id: "coding", label: "Sửa code", to: "coding", direct: false },
];

export const ROOM_NODES: RoomNode[] = [
  {
    id: CLASSIFY_ID,
    label: "Phân loại",
    kind: "classify",
    tools: ["room"],
    skills: ["intake"],
    mcp: [],
    larkCli: false,
  },
  {
    id: "find-bug",
    label: "Tìm log",
    kind: "specialist",
    tools: [],
    skills: [],
    mcp: [],
    larkCli: false,
  },
  {
    id: "check-bug",
    label: "Đối chiếu",
    kind: "specialist",
    tools: [],
    skills: [],
    mcp: [],
    larkCli: false,
  },
  {
    id: "prd-digest",
    label: "PRD",
    kind: "specialist",
    tools: ["lark", "prd-table"],
    skills: ["prd-outline", "prd-fields", "lark"],
    mcp: [],
    larkCli: true,
  },
  {
    id: "summarize-report",
    label: "Tóm tắt",
    kind: "specialist",
    tools: [],
    skills: [],
    mcp: [],
    larkCli: false,
  },
  {
    id: "clarify",
    label: "Làm rõ",
    kind: "specialist",
    tools: [],
    skills: [],
    mcp: [],
    larkCli: false,
  },
  {
    id: "coding",
    label: "Sửa code",
    kind: "specialist",
    tools: [],
    skills: [],
    mcp: [],
    larkCli: false,
    empty: true,
  },
  {
    id: JUDGE_ID,
    label: "Kiểm tra",
    kind: "judge",
    tools: ["room"],
    skills: [],
    mcp: [],
    larkCli: false,
  },
  {
    id: OUTPUT_ID,
    label: "Đầu ra",
    kind: "output",
    tools: ["relay-forward"],
    skills: [],
    mcp: [],
    larkCli: false,
  },
];

export const OUTSIDE_NODES: RoomNode[] = [
  {
    id: "lark-relay",
    label: "lark-relay",
    kind: "outside",
    tools: [],
    skills: [],
    mcp: [],
    larkCli: false,
  },
];

export const ROOM_GATES: RoomGate[] = [
  {
    tool: "relay-forward",
    agents: [OUTPUT_ID],
    note: "Gửi tin listener cho chủ sở hữu",
  },
  {
    tool: "lark",
    actions: ["chats", "messages", "reply", "send"],
    agents: ["prd-digest"],
    note: "Đọc và gửi tin Lark",
  },
];

const ROUTE_SET = new Set<string>(ROOM_ROUTE_IDS);

export function isRoomRoute(value: string): value is RoomRoute {
  return ROUTE_SET.has(value);
}

export function roomEdges(): RoomEdge[] {
  const edges: RoomEdge[] = [
    { from: CLASSIFY_ID, to: OUTPUT_ID, when: "fyi hoặc thiếu" },
    { from: JUDGE_ID, to: OUTPUT_ID, when: "pass hoặc ask" },
  ];
  for (const route of ROOM_ROUTES) {
    if (route.direct) continue;
    edges.push({ from: CLASSIFY_ID, to: route.to, when: route.label });
    edges.push({ from: route.to, to: JUDGE_ID, when: "xong" });
    edges.push({ from: JUDGE_ID, to: route.to, when: "retry" });
  }
  return edges;
}

export type RoomMarkShape = {
  route?: RoomRoute;
  verdict?: RoomVerdict;
};

/** True when output may call relay-forward for a listener message. */
export function sendAllowed(mark: RoomMarkShape | undefined): boolean {
  if (mark?.route === undefined) return false;
  if (mark.route === "need-input") return false;
  if (mark.verdict === "ask" || mark.verdict === "retry") return false;
  if (mark.route === "fyi") return mark.verdict === undefined || mark.verdict === "pass";
  return mark.verdict === "pass" && ROOM_ROUTES.some((route) => route.id === mark.route && !route.direct);
}

export function sendBlockReason(mark: RoomMarkShape | undefined): string {
  if (mark?.route === "need-input" || mark?.verdict === "ask") {
    return "Bản hỏi lại hoặc thiếu dữ kiện không gửi Lark.";
  }
  if (mark?.verdict === "retry") return "Bản đang được làm lại. Chưa gửi Lark.";
  return "Chưa được phép gửi Lark.";
}
