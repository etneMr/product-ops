import type { ThreadEntry } from "./contracts";
import type { LarkRawMessage } from "./lark-normalize";

/** One page of `lark-cli im +threads-messages-list --order desc`. */
export type ThreadPage = { messages: LarkRawMessage[]; hasMore: boolean; pageToken?: string };
export type FetchThreadPage = (threadId: string, pageToken?: string) => Promise<ThreadPage>;

export type ThreadPollConfig = {
  /** Pages read per thread per poll. The Lark thread API has no time filter. */
  pageCap: number;
  /** A thread with no activity for this long stops being polled. */
  retentionMs: number;
  /** Most reply ids kept per thread for the paging stop rule. */
  maxSeen: number;
};

export const DEFAULT_THREAD_POLL: ThreadPollConfig = {
  pageCap: 5,
  retentionMs: 7 * 24 * 60 * 60_000,
  maxSeen: 2_000,
};

export type ThreadPollResult = {
  /** Every message read, newest page first as returned. Dedup happens at ingestion. */
  messages: LarkRawMessage[];
  pagination: ThreadEntry["pagination"];
  pagesRead: number;
};

/**
 * Read a thread newest-first until a page contains a reply already seen
 * (the new window is complete) or the thread ends. A page is always read
 * whole, so an edit inside the newest page is picked up. Hitting the page
 * cap leaves `complete: false` with the token, and the next poll reads the
 * newest pages again and then continues from that token to close the gap.
 */
export async function pollThread(entry: ThreadEntry, fetchPage: FetchThreadPage, config: ThreadPollConfig = DEFAULT_THREAD_POLL): Promise<ThreadPollResult> {
  const seen = new Set(entry.seenReplyIds);
  const messages: LarkRawMessage[] = [];
  let pagesRead = 0;
  let token: string | undefined;
  let complete = false;

  const read = async (start: string | undefined, stopOnSeen: boolean): Promise<void> => {
    token = start;
    complete = false;
    while (pagesRead < config.pageCap) {
      const page = await fetchPage(entry.threadId, token);
      pagesRead += 1;
      messages.push(...page.messages);
      const hitSeen = page.messages.some((m) => typeof m.message_id === "string" && seen.has(m.message_id));
      if (!page.hasMore || !page.pageToken) {
        complete = true;
        token = undefined;
        return;
      }
      token = page.pageToken;
      if (stopOnSeen && hitSeen && seen.size > 0) {
        complete = true;
        token = undefined;
        return;
      }
    }
  };

  await read(undefined, true);
  const gap = entry.pagination.complete ? undefined : entry.pagination.pageToken;
  if (complete && gap && pagesRead < config.pageCap) {
    // Close the gap left by an earlier capped poll.
    await read(gap, true);
  } else if (complete && gap) {
    complete = false;
    token = gap;
  }
  return { messages, pagination: complete ? { complete: true } : { complete: false, ...(token ? { pageToken: token } : {}) }, pagesRead };
}

export function isThreadActive(entry: ThreadEntry, now: Date): boolean {
  return entry.active && Date.parse(entry.retainUntil) > now.getTime();
}
