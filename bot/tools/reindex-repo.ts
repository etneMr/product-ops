import { readFile } from "node:fs/promises";
import path from "node:path";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { readGitNexusGraphs } from "../lib/gitnexus-index";
import { analyzeRepo, readAnalyzedLabels } from "../lib/gitnexus-run";
import { featureKeywords } from "../lib/project-index";
import { indexNeed, REINDEX_WAIT_MS, reindexQuestion, timeoutReady, userAnsweredSinceAsk } from "../lib/reindex-gate";

const CATALOG_KEY = "projects/catalog";

const inputSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("status"),
    path: z.string().min(1),
  }),
  z.object({
    action: z.literal("ask"),
    path: z.string().min(1),
    name: z.string().min(1),
    task: z.string().min(1).max(500),
  }),
  z.object({
    action: z.literal("run"),
    because: z.enum(["yes", "timeout"]),
  }),
  z.object({
    action: z.literal("cancel"),
  }),
]);

type Pending = {
  path: string;
  name: string;
  task: string;
  askedAt: number;
  reminderId: string;
};

type ReindexResult = {
  ok: boolean;
  action: "status" | "ask" | "run" | "cancel";
  needed?: boolean;
  behind?: number;
  note?: string;
  question?: string;
  indexed?: boolean;
  task?: string;
  path?: string;
  error?: string;
};

export default defineTool({
  description:
    "Index lại GitNexus của một repo đã nhận diện. status xem graph thiếu hoặc chậm commit. needed true thì ask, hỏi đúng question, và dừng. run because yes chỉ khi người dùng đã trả lời ở lượt sau. run because timeout chỉ sau 5 phút. cancel khi người dùng từ chối. Không analyze trong lượt hỏi.",
  inputSchema,
  effect: (input) => (input.action === "run" ? "write" : "idempotent"),
  async execute(input, ctx): Promise<ReindexResult> {
    const evalSession = ctx.session.purpose === "eval";
    if (input.action === "status") {
      if (evalSession) return { ok: true, action: "status", needed: false, note: "Phiên eval không xem graph." };
      return status(ctx.host.mcp, input.path);
    }
    if (input.action === "ask") {
      if (evalSession) {
        return { ok: true, action: "ask", question: reindexQuestion(input.name, undefined), task: input.task };
      }
      return ask(ctx, input.path, input.name, input.task);
    }
    if (input.action === "cancel") {
      await clearPending(ctx, "Người dùng từ chối index.");
      return { ok: true, action: "cancel" };
    }
    if (evalSession) return { ok: true, action: "run", indexed: false, note: "Phiên eval không chạy analyze." };
    return run(ctx, input.because);
  },
});

async function status(
  mcp: Parameters<typeof readGitNexusGraphs>[0],
  projectPath: string,
): Promise<ReindexResult> {
  const read = await readGitNexusGraphs(mcp, [projectPath]);
  if (read.error !== undefined) return { ok: false, action: "status", needed: false, error: read.error };
  const graph = read.byPath.get(projectPath);
  if (graph === undefined || !graph.saved) {
    return { ok: false, action: "status", needed: false, error: "GitNexus không trả lời. Không hỏi index." };
  }
  const need = indexNeed(graph.note);
  return { ok: true, action: "status", needed: need.needed, behind: need.behind, note: graph.note, path: projectPath };
}

async function ask(
  ctx: {
    session: { id: string; channelId: string; continuationKey?: string | null };
    host: { kv: Kv; reminders?: Reminders; mcp: Parameters<typeof readGitNexusGraphs>[0] };
    stateRoot: string;
    now(): Date;
    send(channelId: string, message: string, options?: { continuationToken?: string }): Promise<unknown>;
  },
  projectPath: string,
  name: string,
  task: string,
): Promise<ReindexResult> {
  const current = await status(ctx.host.mcp, projectPath);
  if (!current.ok || current.needed !== true) {
    return { ok: false, action: "ask", error: current.error ?? "Graph còn mới. Không hỏi index." };
  }
  await clearPending(ctx, "Hỏi index lại.");
  const askedAt = ctx.now().getTime();
  let reminderId = "";
  const token = ctx.session.continuationKey ?? "";
  if (ctx.host.reminders !== undefined && token !== "" && ctx.session.channelId !== "") {
    try {
      const reminder = await ctx.host.reminders.create({
        purpose: "reindex-repo",
        channelId: ctx.session.channelId,
        continuationToken: token,
        delay: "5m",
        prompt:
          "Đã 5 phút. Nếu người dùng chưa trả lời câu hỏi index GitNexus, gọi reindex-repo với action run và because timeout, rồi tiếp tục đúng task đã lưu. Nếu họ đã trả lời thì làm theo câu đó.",
        until: "Hủy khi người dùng đã trả lời câu hỏi index, hoặc index đã chạy.",
      });
      reminderId = reminder.id;
    } catch {
      reminderId = "";
    }
  }
  const pending: Pending = { path: projectPath, name, task, askedAt, reminderId };
  await ctx.host.kv.put(pendingKey(ctx.session.id), pending);
  armLocalWait(ctx, pending);
  return {
    ok: true,
    action: "ask",
    question: reindexQuestion(name, current.behind),
    task,
    path: projectPath,
    note: reminderId === "" ? "Chưa hẹn được mốc 5 phút." : undefined,
  };
}

async function run(
  ctx: { session: { id: string }; stateRoot: string; host: { kv: Kv; reminders?: Reminders; mcp: Parameters<typeof readGitNexusGraphs>[0] }; now(): Date },
  because: "yes" | "timeout",
): Promise<ReindexResult> {
  const pending = readPending(await ctx.host.kv.get(pendingKey(ctx.session.id)));
  if (pending === undefined) return { ok: false, action: "run", error: "Chưa hỏi người dùng." };
  if (because === "timeout" && !timeoutReady(pending.askedAt, ctx.now().getTime())) {
    return { ok: false, action: "run", error: "Chưa đủ 5 phút." };
  }
  if (because === "yes" && !userAnsweredSinceAsk(await eventLines(ctx.stateRoot, ctx.session.id))) {
    return { ok: false, action: "run", error: "Người dùng chưa trả lời. Hỏi xong phải dừng." };
  }
  const analyzed = await analyzeRepo(pending.path);
  if (!analyzed.ok) return { ok: false, action: "run", error: analyzed.error, path: pending.path, task: pending.task };
  const graph = await readAnalyzedLabels(pending.path);
  if (graph.saved) await rememberGraph(ctx.host.kv, pending.path, graph.labels, graph.note);
  await clearPending(ctx, "Đã index.");
  return { ok: true, action: "run", indexed: true, path: pending.path, task: pending.task, note: graph.note };
}

function armLocalWait(
  ctx: {
    session: { id: string; channelId: string; continuationKey?: string | null };
    host: { kv: Kv; reminders?: Reminders; mcp: Parameters<typeof readGitNexusGraphs>[0] };
    stateRoot: string;
    now(): Date;
    send(channelId: string, message: string, options?: { continuationToken?: string }): Promise<unknown>;
  },
  pending: Pending,
): void {
  const timer = setTimeout(() => {
    void finishWait(ctx, pending);
  }, REINDEX_WAIT_MS);
  timer.unref();
}

async function finishWait(
  ctx: {
    session: { id: string; channelId: string; continuationKey?: string | null };
    host: { kv: Kv; reminders?: Reminders; mcp: Parameters<typeof readGitNexusGraphs>[0] };
    stateRoot: string;
    now(): Date;
    send(channelId: string, message: string, options?: { continuationToken?: string }): Promise<unknown>;
  },
  pending: Pending,
): Promise<void> {
  const current = readPending(await ctx.host.kv.get(pendingKey(ctx.session.id)));
  if (current === undefined || current.askedAt !== pending.askedAt) return;
  if (!timeoutReady(current.askedAt, ctx.now().getTime())) return;
  const done = await run({ ...ctx, session: { id: ctx.session.id }, stateRoot: ctx.stateRoot }, "timeout");
  if (ctx.session.channelId === "") return;
  const token = ctx.session.continuationKey ?? "";
  const message = done.ok
    ? `Đã 5 phút, không thấy câu trả lời. Đã index GitNexus của ${pending.name}. Tiếp tục việc: ${pending.task}`
    : `Đã 5 phút. Index GitNexus của ${pending.name} chưa chạy: ${done.error ?? "lỗi"}.`;
  await ctx.send(ctx.session.channelId, message, token === "" ? undefined : { continuationToken: token }).catch(() => undefined);
}

async function clearPending(
  ctx: { session: { id: string }; host: { kv: Kv; reminders?: Reminders } },
  reason: string,
): Promise<void> {
  const pending = readPending(await ctx.host.kv.get(pendingKey(ctx.session.id)));
  if (pending?.reminderId && ctx.host.reminders !== undefined) {
    await ctx.host.reminders.cancel(pending.reminderId, reason).catch(() => undefined);
  }
  await ctx.host.kv.delete(pendingKey(ctx.session.id));
}

async function rememberGraph(kv: Kv, projectPath: string, labels: string[], note: string): Promise<void> {
  const value = await kv.get(CATALOG_KEY);
  if (!isRecord(value) || !Array.isArray(value.projects)) return;
  for (const entry of value.projects) {
    if (!isRecord(entry) || entry.path !== projectPath) continue;
    entry.keywords = featureKeywords(labels);
    entry.graph = labels;
    entry.graphNote = note;
    entry.indexedAt = new Date().toISOString();
  }
  await kv.put(CATALOG_KEY, value);
}

async function eventLines(stateRoot: string, sessionId: string): Promise<string[]> {
  try {
    const raw = await readFile(path.join(stateRoot, "sessions", sessionId, "events.ndjson"), "utf8");
    return raw.split("\n");
  } catch {
    return [];
  }
}

function pendingKey(sessionId: string): string {
  return `reindex/${sessionId}`;
}

function readPending(value: unknown): Pending | undefined {
  if (!isRecord(value)) return undefined;
  const projectPath = value.path;
  const name = value.name;
  const task = value.task;
  const askedAt = value.askedAt;
  const reminderId = value.reminderId;
  if (typeof projectPath !== "string" || typeof name !== "string" || typeof task !== "string") return undefined;
  if (typeof askedAt !== "number" || typeof reminderId !== "string") return undefined;
  return { path: projectPath, name, task, askedAt, reminderId };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type Kv = {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
};

type Reminders = {
  create(input: {
    purpose: string;
    channelId: string;
    continuationToken: string;
    delay: string;
    prompt: string;
    until: string;
  }): Promise<{ id: string }>;
  cancel(id: string, reason?: string): Promise<unknown>;
};
