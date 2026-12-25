// Báo cửa ngõ khi job repo-agent kết thúc, để nó lấy result và đi tiếp. Tin DM đi qua listener Lark,
// vì chỉ lượt do listener mở mới được gửi câu trả lời về Lark.
import { dmEdit, dmFollowUp, dmPost } from "./dm-listener";
import { engineProgressText, TranscriptTail, type EngineStep } from "./engine-transcript";
import { claudeTranscript, loadJob, type Job } from "./repo-agent";

export type ChannelSend = (channelId: string, message: string, options?: { continuationToken?: string }) => Promise<unknown>;

const DM_CHANNEL = "lark-dm";

export function jobNotice(job: Job): string {
  const head = `[repo-agent] Job ${job.id} (${job.engine})`;
  if (job.status === "interrupted") {
    return `${head} bị ngắt giữa chừng. Gọi repo-agent với action result và jobId ${job.id}, rồi làm theo bước job bị ngắt của skill intake.`;
  }
  return `${head} đã ${job.status === "done" ? "xong" : job.status}. Gọi repo-agent với action result và jobId ${job.id}, rồi đi tiếp bước coding của skill intake.`;
}

export async function deliverJobNotice(job: Job, send?: ChannelSend): Promise<{ ok: boolean; error?: string }> {
  const channelId = job.channelId;
  const token = job.continuationToken ?? "";
  const message = jobNotice(job);
  if (channelId === DM_CHANNEL && token !== "") return dmFollowUp(message, token, `${job.id}-${job.run}-${job.status}`);
  if (!channelId || send === undefined) return { ok: false, error: "job không ghi channel để báo" };
  try {
    await send(channelId, message, token === "" ? undefined : { continuationToken: token });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

// ===== tiến độ AI repo trên Lark =====

const PROGRESS_EVERY_MS = 45_000;
// Lark giới hạn số lần sửa một tin: gần tới thì mở tin tiến độ mới.
const EDITS_PER_MESSAGE = 18;
const following = new Map<string, NodeJS.Timeout>();

/**
 * Job chạy từ DM: một tin tiến độ trong DM, sửa định kỳ bằng các bước mới nhất của phiên AI repo (chỉ claude có
 * transcript). Dừng khi job không còn chạy lượt này; lời báo xong vẫn đi qua `deliverJobNotice`.
 */
export function followJobOnLark(job: Job, model: string): void {
  if (job.channelId !== DM_CHANNEL || job.engine !== "claude" || job.sessionId === undefined) return;
  const key = `${job.id}-${job.run}`;
  if (following.has(key)) return;
  const tail = new TranscriptTail(claudeTranscript(job.worktree, job.sessionId));
  const steps: EngineStep[] = [];
  let messageId: string | undefined;
  let part = 0;
  let edits = 0;
  let lastShown = -1;
  let busy = false;
  const text = (end?: string) => engineProgressText({ jobId: job.id, engine: job.engine, model, branch: job.branch, startedAt: job.startedAt, steps, end });
  const show = async (end?: string) => {
    if (!end && steps.length === lastShown) return;
    lastShown = steps.length;
    if (!messageId || edits >= EDITS_PER_MESSAGE) {
      part += 1;
      edits = 0;
      const sent = await dmPost(text(end), `ra-${key}-p${part}`);
      messageId = sent.ok ? sent.messageId : undefined;
      return;
    }
    edits += 1;
    await dmEdit(messageId, text(end));
  };
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      steps.push(...(await tail.read()));
      const current = await loadJob(job.id);
      if (current === undefined || current.run !== job.run || current.status !== "running") {
        clearInterval(timer);
        following.delete(key);
        const end = current?.status === "done" ? "xong" : current?.status === "interrupted" ? "dừng lượt này" : `dừng (${current?.status ?? "không rõ"})`;
        if (messageId) await show(end);
        return;
      }
      await show();
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void tick().catch(() => undefined), PROGRESS_EVERY_MS);
  timer.unref();
  following.set(key, timer);
}
