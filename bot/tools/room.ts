import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import {
  CLASSIFY_ID,
  JUDGE_ID,
  ROOM_NODES,
  ROOM_ROUTE_IDS,
  roomEdges,
  ROOM_ROUTES,
  type RoomRoute,
  type RoomVerdict,
} from "../lib/department";
import { onlySubagentOpen } from "../lib/open-subagent";
import { markKey, readMark } from "../lib/room-mark";

const inputSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("map") }),
  z.object({
    action: z.literal("mark"),
    stage: z.enum(["classify", "judge"]),
    route: z.enum(ROOM_ROUTE_IDS).optional(),
    verdict: z.enum(["pass", "retry", "ask"]).optional(),
  }),
]);

type RoomMap = {
  ok: true;
  action: "map";
  nodes: { id: string; label: string; kind: string }[];
  routes: { id: string; label: string; to: string; direct: boolean }[];
  edges: { from: string; to: string; when: string }[];
  send: string;
};

type RoomMarked = {
  ok: true;
  action: "mark";
  route?: RoomRoute;
  verdict?: RoomVerdict;
};

type RoomError = { ok: false; error: string };

type RoomResult = RoomMap | RoomMarked | RoomError;

export default defineTool({
  description:
    "Sơ đồ phòng tiếp nhận. action map trả route và cạnh cho cửa ngõ dán vào task classify. action mark ghi route của classify hoặc verdict của judge vào phiên. mark không dành cho cửa ngõ.",
  inputSchema,
  effect: (input) => (input.action === "map" ? "read" : "write"),
  async execute(input, ctx): Promise<RoomResult> {
    if (input.action === "map") {
      return {
        ok: true,
        action: "map",
        nodes: ROOM_NODES.map((node) => ({ id: node.id, label: node.label, kind: node.kind })),
        routes: ROOM_ROUTES.map((route) => ({
          id: route.id,
          label: route.label,
          to: route.to,
          direct: route.direct,
        })),
        edges: roomEdges(),
        send: "output gọi relay-forward khi route là fyi, hoặc khi verdict là pass. need-input và ask không gửi.",
      };
    }
    const owner = input.stage === "classify" ? CLASSIFY_ID : JUDGE_ID;
    if (!(await onlySubagentOpen(ctx.stateRoot, ctx.session.id, owner))) {
      return { ok: false, error: `room mark chỉ dành cho agent ${owner}.` };
    }
    const key = markKey(ctx.session.id);
    if (input.stage === "classify") {
      if (input.route === undefined) return { ok: false, error: "classify cần route." };
      await ctx.host.kv.put(key, { route: input.route, at: Date.now() });
      return { ok: true, action: "mark", route: input.route };
    }
    if (input.verdict === undefined) return { ok: false, error: "judge cần verdict." };
    const prev = readMark(await ctx.host.kv.get(key));
    const at = Date.now();
    if (prev?.route === undefined) {
      await ctx.host.kv.put(key, { verdict: input.verdict, at });
    } else {
      await ctx.host.kv.put(key, { route: prev.route, verdict: input.verdict, at });
    }
    return { ok: true, action: "mark", route: prev?.route, verdict: input.verdict };
  },
});
