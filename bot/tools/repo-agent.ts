import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import {
  branchSlug,
  cancelJob,
  chooseEngine,
  collectEvidence,
  composePrompt,
  ENGINE_IDS,
  installedEngines,
  launch,
  loadConfig,
  loadJob,
  loadTemplate,
  locateRepo,
  newJobId,
  prepareWorktree,
  presentFiles,
  refreshJob,
  saveJob,
  type Job,
} from "../lib/repo-agent";

const inputSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("engines"),
    path: z.string().min(1).optional(),
  }),
  z.object({
    action: z.literal("prepare"),
    path: z.string().min(1),
    task: z.string().min(1).max(200),
    base: z.string().min(1).max(100).optional(),
  }),
  z.object({
    action: z.literal("start"),
    jobId: z.string().min(1),
    brief: z.string().min(1).max(20_000),
    mode: z.enum(["fix", "assess"]).default("fix"),
    engine: z.enum(ENGINE_IDS as [string, ...string[]]).optional(),
    check: z.string().max(500).optional(),
  }),
  z.object({ action: z.literal("status"), jobId: z.string().min(1) }),
  z.object({ action: z.literal("result"), jobId: z.string().min(1), runCheck: z.boolean().default(true) }),
  z.object({ action: z.literal("reply"), jobId: z.string().min(1), message: z.string().min(1).max(5_000) }),
  z.object({ action: z.literal("cancel"), jobId: z.string().min(1) }),
]);

export default defineTool({
  description:
    "Giao việc code cho AI chạy ngay trong repo đích (claude, codex, hoặc cursor) và lấy kết quả. engines: engine đã cài và engine sẽ chọn cho path. prepare: tạo worktree và nhánh product-ops/* riêng từ main có sẵn trên máy, không fetch (hoặc base người dùng nêu; base dạng ref@sha trong provenance của report thì dựng đúng commit đó), trả jobId và worktree để coding đọc đúng bản code đó. start: chạy nền AI repo trên worktree của jobId với bản giao của coding, trả ngay; chỉ truyền engine khi người dùng nêu tên. Không có engine thì host chọn theo repo-agents.json. mode assess khi ticket hoặc người dùng muốn đánh giá trước khi sửa. status: đang chạy hay xong. result: câu cuối của AI repo và bằng chứng git do host tự lấy (nhánh, commit, file, cây sạch, chạy lại check). reply: gửi câu trả lời của người dùng vào đúng phiên AI repo khi nó hỏi. cancel: dừng job. Không push, không mở pull request.",
  inputSchema,
  effect: (input) => (input.action === "prepare" || input.action === "start" || input.action === "reply" || input.action === "cancel" ? "write" : "read"),
  async execute(input, ctx) {
    const evalSession = ctx.session.purpose === "eval";
    const config = await loadConfig();

    if (input.action === "engines") {
      const installed = await installedEngines(config);
      if (input.path === undefined) return { ok: true, action: "engines", installed, default: config.default };
      const repo = await locateRepo(input.path);
      if (!repo.ok) return { ok: false, action: "engines", installed, error: repo.error };
      const choice = chooseEngine({ repoPath: repo.path, repoName: repo.name, config, installed, presentFiles: await presentFiles(repo.path, config) });
      return { ok: choice.ok, action: "engines", installed, default: config.default, path: repo.path, choice };
    }

    if (input.action === "prepare") {
      if (evalSession) return { ok: true, action: "prepare", jobId: "ra_eval", worktree: input.path, note: "Phiên eval không tạo worktree." };
      const repo = await locateRepo(input.path);
      if (!repo.ok) return { ok: false, action: "prepare", error: repo.error };
      const id = newJobId();
      const tree = await prepareWorktree({ repoPath: repo.path, repoName: repo.name, jobId: id, slug: branchSlug(input.task), base: input.base });
      if (!tree.ok) return { ok: false, action: "prepare", error: tree.error };
      const job: Job = {
        id,
        engine: config.default,
        engineReason: "",
        mode: "fix",
        repoPath: repo.path,
        repoName: repo.name,
        worktree: tree.dir,
        gitDir: tree.gitDir,
        branch: tree.branch,
        base: tree.base,
        baseCommit: tree.baseCommit,
        check: "",
        status: "prepared",
        pid: 0,
        run: 0,
        startedAt: new Date().toISOString(),
      };
      await saveJob(job);
      return { ok: true, action: "prepare", jobId: id, repo: repo.path, worktree: tree.dir, branch: tree.branch, base: tree.base };
    }

    if (input.action === "start") {
      if (evalSession) {
        return { ok: true, action: "start", jobId: input.jobId, engine: input.engine ?? config.default, note: "Phiên eval không chạy AI repo." };
      }
      const prepared = await loadJob(input.jobId);
      if (prepared === undefined) return { ok: false, action: "start", error: `Không thấy job ${input.jobId}. Gọi prepare trước.` };
      if (prepared.status !== "prepared") return { ok: false, action: "start", error: `Job ${input.jobId} đã ${prepared.status}. Dùng reply hoặc prepare job mới.` };
      const installed = await installedEngines(config);
      const choice = chooseEngine({
        requested: input.engine,
        repoPath: prepared.repoPath,
        repoName: prepared.repoName,
        config,
        installed,
        presentFiles: await presentFiles(prepared.worktree, config),
      });
      if (!choice.ok) return { ok: false, action: "start", error: choice.error, installed };
      const job: Job = {
        ...prepared,
        engine: choice.engine,
        engineReason: choice.reason,
        mode: input.mode,
        check: input.check?.trim() ?? "",
        channelId: ctx.session.channelId || undefined,
        continuationToken: ctx.session.continuationKey ?? undefined,
      };
      const prompt = composePrompt(await loadTemplate(), { branch: job.branch, base: job.base, mode: input.mode, brief: input.brief });
      const started = await launch(job, config, prompt, (done) => notify(ctx, done));
      return {
        ok: true,
        action: "start",
        jobId: started.id,
        engine: started.engine,
        engineReason: started.engineReason,
        mode: started.mode,
        branch: started.branch,
        base: started.base,
        worktree: started.worktree,
        timeoutMinutes: config.timeoutMinutes,
      };
    }

    const job = await loadJob(input.jobId);
    if (job === undefined) return { ok: false, action: input.action, error: `Không thấy job ${input.jobId}.` };
    const current = await refreshJob(job);

    if (input.action === "status") {
      return { ok: true, action: "status", ...summary(current) };
    }

    if (input.action === "cancel") {
      const cancelled = await cancelJob(current);
      return { ok: true, action: "cancel", ...summary(cancelled) };
    }

    if (input.action === "reply") {
      if (current.status === "running") return { ok: false, action: "reply", error: "Job đang chạy. Chờ xong rồi mới trả lời." };
      if (current.status === "prepared") return { ok: false, action: "reply", error: "Job chưa start." };
      if (current.sessionId === undefined) return { ok: false, action: "reply", error: "Không có phiên của AI repo để nối tiếp." };
      const next: Job = { ...current, channelId: ctx.session.channelId || current.channelId, continuationToken: ctx.session.continuationKey ?? current.continuationToken };
      const started = await launch(next, config, input.message, (done) => notify(ctx, done));
      return { ok: true, action: "reply", ...summary(started) };
    }

    if (current.status === "running" || current.status === "prepared") {
      return { ok: false, action: "result", ...summary(current), error: current.status === "running" ? "Job đang chạy." : "Job chưa start." };
    }
    const evidence = await collectEvidence(current, input.runCheck);
    return {
      ok: true,
      action: "result",
      ...summary(current),
      answer: current.text ?? "",
      evidence,
      passed: evidence.gates.every((gate) => gate.ok),
    };
  },
});

function summary(job: Job) {
  return {
    jobId: job.id,
    status: job.status,
    engine: job.engine,
    engineReason: job.engineReason,
    mode: job.mode,
    repo: job.repoPath,
    branch: job.branch,
    base: job.base,
    worktree: job.worktree,
    run: job.run,
    startedAt: job.startedAt,
    endedAt: job.endedAt,
    error: job.error,
  };
}

type Notifier = {
  session: { channelId: string; continuationKey?: string | null };
  send(channelId: string, message: string, options?: { continuationToken?: string }): Promise<unknown>;
};

function notify(ctx: Notifier, job: Job): void {
  const channelId = job.channelId ?? ctx.session.channelId;
  if (!channelId) return;
  const token = job.continuationToken ?? ctx.session.continuationKey ?? "";
  const message = `[repo-agent] Job ${job.id} (${job.engine}) đã ${job.status === "done" ? "xong" : job.status}. Gọi repo-agent với action result và jobId ${job.id}, rồi đi tiếp bước coding của skill intake.`;
  void ctx.send(channelId, message, token === "" ? undefined : { continuationToken: token }).catch(() => undefined);
}
