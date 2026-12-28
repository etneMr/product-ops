import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { claudeOnly } from "../lib/claude-models";
import {
  BRANCH_KINDS,
  branchSlug,
  cancelJob,
  chooseEngine,
  claudeTranscript,
  engineModel,
  fixAfterReproBrief,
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
  planBranch,
  PLACES,
  prepareOwnerCheckout,
  prepareWorktree,
  presentFiles,
  releaseWorktree,
  repoBlock,
  refreshJob,
  saveJob,
  stopForSteer,
  type Job,
  type Place,
} from "../lib/repo-agent";
import { deliverJobNotice, followJobOnLark, willReport } from "../lib/repo-agent-notify";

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
    place: z.enum(PLACES as [Place, ...Place[]]).optional(),
    kind: z.enum(BRANCH_KINDS).optional(),
    ticket: z.string().regex(/^[A-Za-z0-9-]{1,40}$/).optional(),
    mode: z.enum(["fix", "assess", "reproduce"]).default("fix"),
  }),
  z.object({
    action: z.literal("start"),
    jobId: z.string().min(1),
    brief: z.string().min(1).max(20_000),
    mode: z.enum(["fix", "assess", "reproduce"]).default("fix"),
    engine: z.enum(ENGINE_IDS as [string, ...string[]]).optional(),
    check: z.string().max(500).optional(),
    complex: z.boolean().default(false),
  }),
  z.object({ action: z.literal("status"), jobId: z.string().min(1) }),
  z.object({ action: z.literal("result"), jobId: z.string().min(1), runCheck: z.boolean().default(true) }),
  z.object({ action: z.literal("reply"), jobId: z.string().min(1), message: z.string().min(1).max(5_000) }),
  z.object({ action: z.literal("fix"), jobId: z.string().min(1), note: z.string().max(5_000).default(""), check: z.string().max(500).optional(), force: z.boolean().default(false) }),
  z.object({ action: z.literal("cancel"), jobId: z.string().min(1) }),
  z.object({ action: z.literal("release"), jobId: z.string().min(1) }),
]);

export default defineTool({
  description:
    "Giao việc code cho AI chạy ngay trong repo đích (claude, codex, hoặc cursor) và lấy kết quả. engines: engine đã cài và engine sẽ chọn cho path. prepare: fetch nhánh gốc từ remote (mặc định main, hoặc base người dùng nêu) rồi tạo nhánh mới từ code mới nhất; fetch lỗi thì dừng. Base dạng ref@sha trong provenance của report thì dựng đúng commit đó, không fetch. Tên nhánh theo mẫu của repo, tiền tố của owner (vd hango/feat/<ticket>-<việc>): truyền kind (feat cho story/tính năng, fix cho bug) và ticket (mã Meegle) nếu có. mode của prepare: assess hoặc reproduce khi người dùng chỉ bảo đánh giá hoặc tái hiện. Repo ngoài onlyRepos chỉ được assess, trong worktree riêng. place repo (mặc định theo repo-agents.json): chuyển chính checkout của người dùng sang nhánh đó để họ thấy thay đổi tại chỗ, chỉ khi repo không còn thay đổi chưa commit. place worktree: worktree riêng, chỉ khi người dùng muốn tách. Trả jobId và worktree (thư mục làm việc) để coding đọc đúng bản code đó. start: complex true khi việc phức tạp (nhiều file/module, logic trạng thái, nhiều tiêu chí nghiệm thu) để dùng model mạnh. Chạy nền AI repo trong thư mục làm việc của jobId với bản giao của coding, trả ngay kèm sessionId và lệnh xem phiên (watch, resume); chỉ truyền engine khi người dùng nêu tên. Không có engine thì host chọn theo repo-agents.json. mode assess khi ticket hoặc người dùng muốn đánh giá trước khi sửa. mode reproduce khi người dùng bảo tái hiện lỗi: AI repo chỉ viết test làm lộ lỗi, không sửa code; result cho biết host có thấy test fail đúng triệu chứng không (evidence.repro). status: đang chạy hay xong. result: câu cuối của AI repo và bằng chứng git do host tự lấy (nhánh, commit, file, cây sạch, chạy lại check). reply: gửi tin của người dùng vào đúng phiên AI repo: trả lời câu hỏi, làm tiếp job bị ngắt, hoặc chen ngang job đang chạy (host dừng lượt hiện tại rồi chạy tiếp phiên với tin mới). fix: sửa tiếp trong job reproduce đã xong, cùng nhánh và cùng phiên; host từ chối khi chưa tái hiện được, trừ khi force true vì người dùng nói rõ là cứ sửa. Sau đó result chạy lại đúng test tái hiện. cancel: dừng job. release: job place worktree đã xong thì gỡ worktree, giữ nhánh và commit, để người dùng checkout nhánh đó trong repo của họ. Không push, không mở pull request.",
  inputSchema,
  effect: (input) => (input.action === "prepare" || input.action === "start" || input.action === "reply" || input.action === "fix" || input.action === "cancel" || input.action === "release" ? "write" : "read"),
  async execute(input, ctx) {
    const evalSession = ctx.session.purpose === "eval";
    const config = await loadConfig();

    if (input.action === "engines") {
      const installed = await installedEngines(config);
      if (input.path === undefined) return { ok: true, action: "engines", installed, default: config.default };
      const repo = await locateRepo(input.path);
      if (!repo.ok) return { ok: false, action: "engines", installed, error: repo.error };
      const choice = chooseEngine({ repoPath: repo.path, repoName: repo.name, config, installed, presentFiles: await presentFiles(repo.path, config), claudeOnly: claudeOnly() });
      return { ok: choice.ok, action: "engines", installed, default: config.default, path: repo.path, choice };
    }

    if (input.action === "prepare") {
      if (evalSession) return { ok: true, action: "prepare", jobId: "ra_eval", worktree: input.path, note: "Phiên eval không tạo worktree." };
      const repo = await locateRepo(input.path);
      if (!repo.ok) return { ok: false, action: "prepare", error: repo.error };
      const blocked = repoBlock(config, repo);
      if (blocked && input.mode !== "assess") return { ok: false, action: "prepare", error: blocked };
      const id = newJobId();
      // Repo chỉ được xem thì không đụng checkout của owner.
      const place = blocked ? "worktree" : (input.place ?? config.place);
      const branch = await planBranch({ repoPath: repo.path, repoName: repo.name, config, jobId: id, slug: branchSlug(input.task), kind: input.kind, ticket: input.ticket });
      const common = { repoPath: repo.path, jobId: id, branch, branchPrefix: config.branch.prefix, remote: config.remote, base: input.base };
      const tree = place === "repo" ? await prepareOwnerCheckout(common) : await prepareWorktree({ ...common, repoName: repo.name });
      if (!tree.ok) return { ok: false, action: "prepare", place, error: tree.error };
      const ownerBranch: string | undefined = "ownerBranch" in tree ? String(tree.ownerBranch) : undefined;
      const job: Job = {
        id,
        engine: config.default,
        engineReason: "",
        mode: "fix",
        repoPath: repo.path,
        repoName: repo.name,
        worktree: tree.dir,
        place,
        ownerBranch,
        kind: input.kind,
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
      return { ok: true, action: "prepare", jobId: id, place, repo: repo.path, worktree: tree.dir, branch: tree.branch, base: tree.base, ownerBranch };
    }

    if (input.action === "start") {
      if (evalSession) {
        return { ok: true, action: "start", jobId: input.jobId, engine: input.engine ?? config.default, note: "Phiên eval không chạy AI repo." };
      }
      const prepared = await loadJob(input.jobId);
      if (prepared === undefined) return { ok: false, action: "start", error: `Không thấy job ${input.jobId}. Gọi prepare trước.` };
      if (prepared.status !== "prepared") return { ok: false, action: "start", error: `Job ${input.jobId} đã ${prepared.status}. Dùng reply hoặc prepare job mới.` };
      const blocked = repoBlock(config, { path: prepared.repoPath, name: prepared.repoName });
      if (blocked && input.mode !== "assess") return { ok: false, action: "start", error: blocked };
      const installed = await installedEngines(config);
      const choice = chooseEngine({
        requested: input.engine,
        repoPath: prepared.repoPath,
        repoName: prepared.repoName,
        config,
        installed,
        presentFiles: await presentFiles(prepared.worktree, config),
        claudeOnly: claudeOnly(),
      });
      if (!choice.ok) return { ok: false, action: "start", error: choice.error, installed };
      const job: Job = {
        ...prepared,
        engine: choice.engine,
        engineReason: choice.reason,
        mode: input.mode,
        complex: input.complex,
        check: checkCommand(input.check),
        channelId: ctx.session.channelId || undefined,
        continuationToken: ctx.session.continuationKey ?? undefined,
      };
      const prompt = composePrompt(await loadTemplate(input.mode), { branch: job.branch, base: job.base, mode: input.mode, brief: input.brief, place: job.place, kind: job.kind });
      const started = await launch(job, config, prompt, notify);
      if (started.status !== "running") return { ok: false, action: "start", ...summary(started) };
      const model = engineModel(config.engines[started.engine], started.complex) || "mặc định của CLI";
      followJobOnLark(started, model);
      return { ok: true, action: "start", ...summary(started), model, timeoutMinutes: config.timeoutMinutes };
    }

    if (evalSession && input.action === "fix") return { ok: true, action: "fix", jobId: input.jobId, status: "running", mode: "fix", note: "Phiên eval không chạy AI repo." };
    if (evalSession && (input.action === "status" || input.action === "result")) {
      return { ok: true, action: input.action, jobId: input.jobId, status: "done", mode: "reproduce", passed: true, evidence: { repro: { verdict: "reproduced", reason: "phiên eval" } } };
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

    if (input.action === "release") {
      const released = await releaseWorktree(current);
      if (!released.ok) return { ok: false, action: "release", ...summary(current), error: released.error };
      return { ok: true, action: "release", released: released.released, jobId: current.id, branch: current.branch, repo: current.repoPath };
    }

    if (input.action === "reply") {
      if (current.status === "prepared") return { ok: false, action: "reply", error: "Job chưa start." };
      if (claudeOnly() && current.engine !== "claude") {
        return { ok: false, action: "reply", ...summary(current), error: `Job này chạy bằng ${current.engine}, mà hiện chỉ dùng model Claude. Gọi prepare rồi start job mới, kèm việc còn lại trong bản giao.` };
      }
      // Đang chạy: dừng lượt này rồi chạy tiếp đúng phiên với tin mới, như chen ngang một phiên Claude.
      const stopped = await stopForSteer(current);
      if (!stopped.ok) return { ok: false, action: "reply", ...summary(current), error: stopped.error };
      const resumable = stopped.job;
      if (resumable.sessionId === undefined) return { ok: false, action: "reply", error: "Không có phiên của AI repo để nối tiếp." };
      // Lượt mới của job tái hiện có thể đổi test, nên kết luận cũ không còn đúng.
      const next: Job = { ...resumable, repro: resumable.mode === "reproduce" ? undefined : resumable.repro, channelId: ctx.session.channelId || resumable.channelId, continuationToken: ctx.session.continuationKey ?? resumable.continuationToken };
      const started = await launch(next, config, input.message, notify);
      followJobOnLark(started, engineModel(config.engines[started.engine], started.complex));
      return { ok: true, action: "reply", steered: current.status === "running", ...summary(started) };
    }

    if (input.action === "fix") {
      if (current.mode !== "reproduce") return { ok: false, action: "fix", ...summary(current), error: "Job này không phải job tái hiện. Dùng reply để làm tiếp, hoặc prepare job mới." };
      if (current.status !== "done") return { ok: false, action: "fix", ...summary(current), error: `Job đang ${current.status}, chưa sửa tiếp được.` };
      if (current.sessionId === undefined) return { ok: false, action: "fix", ...summary(current), error: "Không có phiên của AI repo để nối tiếp." };
      if (current.repro === undefined && !input.force) return { ok: false, action: "fix", ...summary(current), error: "Chưa kiểm kết quả tái hiện. Gọi result trước." };
      const now = await collectEvidence(current, false);
      if (now.branch !== current.branch) {
        return { ok: false, action: "fix", ...summary(current), error: `Thư mục ${current.worktree} đang ở nhánh ${now.branch || "không rõ"}, không phải ${current.branch}. Chuyển lại nhánh đó rồi bảo sửa.` };
      }
      if (current.repro?.verdict !== "reproduced" && !input.force) {
        return { ok: false, action: "fix", ...summary(current), error: `Host chưa thấy lỗi được tái hiện (${current.repro?.reason}). Chỉ sửa tiếp khi người dùng nói rõ là cứ sửa (force).` };
      }
      const next: Job = {
        ...current,
        mode: "fix",
        check: checkCommand(input.check) || current.check,
        channelId: ctx.session.channelId || current.channelId,
        continuationToken: ctx.session.continuationKey ?? current.continuationToken,
      };
      const brief = await fixAfterReproBrief(current.repro, input.note);
      const prompt = composePrompt(await loadTemplate("fix"), { branch: next.branch, base: next.base, mode: "fix", brief, place: next.place, kind: next.kind });
      const started = await launch(next, config, prompt, notify);
      const model = engineModel(config.engines[started.engine], started.complex) || "mặc định của CLI";
      followJobOnLark(started, model);
      return { ok: started.status === "running", action: "fix", ...summary(started), model };
    }

    if (current.status === "running" || current.status === "prepared") {
      return { ok: false, action: "result", ...summary(current), error: current.status === "running" ? "Job đang chạy." : "Job chưa start." };
    }
    // Job bị ngắt chưa xong việc: chỉ cần biết file nào đã đổi, không chạy check.
    const evidence = await collectEvidence(current, input.runCheck && current.status !== "interrupted");
    if (evidence.repro !== undefined) await saveJob({ ...current, repro: evidence.repro });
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

/** Bản giao ghi "không" khi repo không có lệnh kiểm tra: đó không phải một lệnh để chạy. */
function checkCommand(value: string | undefined): string {
  const text = value?.trim() ?? "";
  return /^không(?:\s|$)/i.test(text) ? "" : text;
}

function summary(job: Job) {
  return {
    jobId: job.id,
    status: job.status,
    engine: job.engine,
    engineReason: job.engineReason,
    mode: job.mode,
    complex: job.complex ?? false,
    place: job.place ?? "worktree",
    repo: job.repoPath,
    branch: job.branch,
    base: job.base,
    ownerBranch: job.ownerBranch,
    worktree: job.worktree,
    run: job.run,
    startedAt: job.startedAt,
    endedAt: job.endedAt,
    error: job.error,
    willReport: willReport(job),
    ...watchInfo(job),
  };
}

/** Cách owner xem phiên AI repo: theo dõi trực tiếp khi đang chạy, mở lại phiên khi đã dừng. */
function watchInfo(job: Job) {
  if (job.sessionId === undefined) return {};
  const shell = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  return {
    sessionId: job.sessionId,
    watch: `npm run watch-job -- ${job.id}`,
    resume:
      job.engine === "claude"
        ? `cd ${shell(job.worktree)} && claude --resume ${job.sessionId}`
        : job.engine === "codex"
          ? `cd ${shell(job.worktree)} && codex resume ${job.sessionId}`
          : `cd ${shell(job.worktree)} && cursor-agent --resume ${job.sessionId}`,
    transcript: job.engine === "claude" ? claudeTranscript(job.worktree, job.sessionId) : undefined,
  };
}

function notify(job: Job): void {
  if (!willReport(job)) return;
  void deliverJobNotice(job).then((sent) => {
    if (!sent.ok) console.error(`[repo-agent] không báo được job ${job.id} (${job.status}): ${sent.error}`);
  });
}
