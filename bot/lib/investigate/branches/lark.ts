import type { Branch, Finding } from "../branch";

const CAP = 6_000;

/** Thread context from the stored messages. No network, so it cannot fail on auth. */
export const larkBranch: Branch = {
  id: "lark",
  async run({ messages }): Promise<Finding[]> {
    const live = messages.filter((m) => !m.deleted);
    if (live.length === 0) return [];
    const lines = live.map((m) => {
      const flags = m.edited ? " (edited)" : "";
      return `[${m.createdAt}] ${m.sender.name || m.sender.id} (${m.messageId})${flags}: ${m.content}`;
    });
    const first = live[0];
    return [
      {
        source: `lark:${first.chatId}`,
        excerpt: lines.join("\n").slice(0, CAP),
        reference: live.map((m) => m.messageId).join(","),
        provenance: `stored thread messages (${live.length} of ${messages.length}, ${messages.length - live.length} deleted)`,
        freshness: "cached",
        status: "success",
      },
    ];
  },
};
