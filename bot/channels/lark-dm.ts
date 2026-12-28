import { defineChannel, GET } from "@grok/agent-sdk/channels";
import * as z from "zod/v4";
import { bindDm, dmStatus, startDm, stopDm, wakeDm } from "../lib/dm-listener";
import { watchWake } from "../lib/wake";
import { engineModel, loadConfig, loadJob, resumeJobs } from "../lib/repo-agent";
import { deliverJobNotice, followJobOnLark } from "../lib/repo-agent-notify";

let stopWake: (() => void) | undefined;

/** Owner DMs the bot in Lark; the listener runs only with LARK_DM_LISTEN=1. */
export default defineChannel({
  routes: [
    GET("/status", {
      querySchema: z.object({}),
      handler() {
        return Response.json(dmStatus(), { headers: { "cache-control": "no-store" } });
      },
    }),
  ],
  async onStart({ send, host, logger }) {
    bindDm({ send, kv: host.kv, logger });
    if (process.env.LARK_DM_LISTEN !== "1") return;
    await startDm();
    stopWake?.();
    stopWake = watchWake(wakeDm);
    // repo-agent jobs outlive the server. Pick up the running ones and report the ones that ended while it was down.
    const report = (job: Parameters<typeof deliverJobNotice>[0]) =>
      void deliverJobNotice(job).then((r) => logger(`[repo-agent] báo job ${job.id} (${job.status}): ${r.ok ? "đã gửi" : r.error}`));
    const config = await loadConfig();
    const resumed = await resumeJobs(config, report).catch((error) => {
      logger(`[repo-agent] không quét được job: ${error instanceof Error ? error.message : error}`);
      return undefined;
    });
    if (!resumed) return;
    logger(`[repo-agent] theo dõi tiếp ${resumed.watching.length} job, chốt ${resumed.finished.length} job đã dừng`);
    for (const id of resumed.watching) {
      const job = await loadJob(id);
      if (job) followJobOnLark(job, engineModel(config.engines[job.engine], job.complex));
    }
  },
  async onStop() {
    stopWake?.();
    stopWake = undefined;
    await stopDm();
  },
});
