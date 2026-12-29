import type { HostKvApi } from "@grok/agent-sdk/kv";
import type { IncidentStore } from "../incident-store";
import { loadPlanModel, requestModelWith } from "../plan-model";
import { createBoard, type Board } from "./board";
import { deliverPending, larkCardTransport, larkDmSender, larkMessageLink, reportDeliveryEnabled, resolveOwnerOpenId, type DeliverSummary, type SendFn } from "./deliver";
import type { ReportModel } from "./types";

/** Report model: its own config if present, else the one classify uses (haiku on the Claude plan). */
export function planReportModel(timeoutMs = 120_000): ReportModel | undefined {
  const config = loadPlanModel("report") ?? loadPlanModel("classify");
  if (!config) return undefined;
  return (system, request) => requestModelWith("report", config, system, request, timeoutMs);
}

let owner: { openId?: string; send?: SendFn; warned?: boolean } | undefined;

async function ownerSender(log: (l: string) => void): Promise<{ openId: string; send: SendFn } | undefined> {
  if (!reportDeliveryEnabled()) return undefined;
  if (!owner?.openId && !owner?.warned) {
    const openId = await resolveOwnerOpenId();
    owner = openId ? { openId, send: larkDmSender(openId) } : { warned: true };
    if (!openId) log("report: bật REPORT_DELIVER nhưng không có LARK_OWNER_OPEN_ID hợp lệ và lark-cli chưa đăng nhập; không gửi");
  }
  return owner?.openId && owner.send ? { openId: owner.openId, send: owner.send } : undefined;
}

type BoardArgs = { store: IncidentStore; kv: HostKvApi; chatName?: (chatId: string) => Promise<string | undefined>; log: (l: string) => void };

/** The owner's incident cards; undefined while delivery is off. */
export async function ownerBoard(args: BoardArgs): Promise<Board | undefined> {
  const target = await ownerSender(args.log);
  return target && createBoard({ ...args, transport: larkCardTransport(target.openId), linkOf: larkMessageLink });
}

/**
 * One report round per poll, after every chat has been dispatched. Producing
 * and sending are separate: with `REPORT_DELIVER` off, reports are still
 * written to the store and nothing leaves the machine.
 */
export async function reportRound(args: BoardArgs): Promise<DeliverSummary | undefined> {
  const { store, kv, log } = args;
  const target = await ownerSender(log);
  const model = planReportModel();
  if (!model && !target) return undefined;
  const key = (day: string) => `ops/report-count/${day}`;
  const summary = await deliverPending({
    store,
    model,
    send: target?.send,
    linkOf: larkMessageLink,
    board: await ownerBoard(args),
    recipient: target?.openId ?? "local",
    counter: {
      get: async (day) => Number(((await kv.get(key(day))) as { n?: number } | undefined)?.n ?? 0),
      add: async (day, n) => {
        const cur = Number(((await kv.get(key(day))) as { n?: number } | undefined)?.n ?? 0);
        await kv.put(key(day), { n: cur + n });
      },
    },
    log,
  });
  if (summary.produced + summary.sent + summary.blocked + summary.digested > 0 || summary.capped) {
    log(`report: ${summary.produced} viết, ${summary.sent} gửi, ${summary.digested} digest, ${summary.blocked} bị chặn (đã báo ${summary.notified})${summary.capped ? ", chạm trần ngày" : ""}`);
  }
  return summary;
}
