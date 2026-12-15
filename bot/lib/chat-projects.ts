import { readFileSync } from "node:fs";

const FILE = new URL("../../chat-projects.json", import.meta.url);

export type ChatProjectEntry = { project: string; hint?: string };
export type ChatProjectMap = Readonly<Record<string, readonly ChatProjectEntry[]>>;

/** `chat-projects.json`: chat_id -> project names or ids. A missing or unreadable file means no restriction. */
export function loadChatProjects(file: URL | string = FILE): ChatProjectMap {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { chats?: Record<string, unknown> };
    const out: Record<string, ChatProjectEntry[]> = {};
    for (const [chat, list] of Object.entries(raw.chats ?? {})) {
      if (!Array.isArray(list)) continue;
      out[chat] = list.flatMap((x): ChatProjectEntry[] => {
        if (typeof x === "string" && x.trim() !== "") return [{ project: x.trim() }];
        const e = x as { project?: unknown; hint?: unknown } | null;
        if (e && typeof e.project === "string" && e.project.trim() !== "") return [{ project: e.project.trim(), ...(typeof e.hint === "string" && e.hint.trim() ? { hint: e.hint.trim() } : {}) }];
        return [];
      });
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Projects a chat may be triaged into. A chat without an entry, or whose entry matches nothing in the
 * catalog, keeps the whole list: a typo in the file must not silently remove every project.
 */
export function projectsForChat<T extends { id: string; name?: string }>(all: readonly T[], chatId: string, map: ChatProjectMap = loadChatProjects()): (T & { hint?: string })[] {
  const wanted = map[chatId];
  if (!wanted || wanted.length === 0) return [...all];
  const picked = all.flatMap((p) => {
    const entry = wanted.find((w) => w.project.toLowerCase() === p.id.toLowerCase() || (p.name !== undefined && w.project.toLowerCase() === p.name.toLowerCase()));
    return entry ? [{ ...p, ...(entry.hint ? { hint: entry.hint } : {}) }] : [];
  });
  return picked.length > 0 ? picked : [...all];
}
