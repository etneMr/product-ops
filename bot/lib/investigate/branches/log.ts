import type { Branch, Finding } from "../branch";

const STACK = /(^\s*at\s+[\w.$<>]+\s*\(.*$)|(^\s*File ".+", line \d+.*$)/;
const LOG_LINE = /^\s*\[?\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}.*\b(?:ERROR|WARN|FATAL|Exception)\b.*$/;
const LOG_URL = /https?:\/\/[^\s)>\]]*(?:grafana|loki|tempo|kibana|sentry|datadog)[^\s)>\]]*/gi;
const MAX_LINES = 40;

/** Log evidence that is already in the thread. Links are quoted, never opened. */
export const logBranch: Branch = {
  id: "log",
  async run({ messages }): Promise<Finding[]> {
    const out: Finding[] = [];
    for (const m of messages) {
      if (m.deleted) continue;
      const lines = m.content.split(/\r?\n/);
      const hit = lines.filter((l) => STACK.test(l) || LOG_LINE.test(l) || /Traceback \(most recent call last\)/.test(l));
      if (hit.length > 0) {
        // Keep the line that names the error just before the first frame, when there is one.
        const first = lines.indexOf(hit[0]);
        const head = first > 0 ? [lines[first - 1]] : [];
        out.push({
          source: `thread:${m.messageId}`,
          excerpt: [...head, ...hit].slice(0, MAX_LINES).join("\n"),
          reference: m.messageId,
          provenance: "log lines or stack trace pasted in the thread",
          freshness: "cached",
          status: "success",
        });
      }
      for (const url of new Set(m.content.match(LOG_URL) ?? [])) {
        out.push({
          source: `thread:${m.messageId}`,
          excerpt: `Link to a log system quoted in the thread. It was not opened, so its contents are unknown: ${url}`,
          reference: url,
          provenance: "link quoted in the thread, not fetched",
          freshness: "unknown",
          status: "success",
        });
      }
    }
    return out;
  },
};
