import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { SearchRepo } from "./investigate/branches/source-search";

const FILE = new URL("../../source-repos.json", import.meta.url);

/**
 * `source-repos.json`: repositories searched together with the incident's project repository
 * (for example the backend, which has no catalog entry). A missing file or a path that is not a git checkout is skipped.
 */
export function loadSourceRepos(file: URL | string = FILE): SearchRepo[] {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { extra?: { id?: unknown; path?: unknown; about?: unknown }[] };
    return (raw.extra ?? []).flatMap((e): SearchRepo[] => {
      if (typeof e.id !== "string" || typeof e.path !== "string" || !e.id.trim()) return [];
      const abs = path.resolve(e.path.replace(/^~(?=\/|$)/, homedir()));
      if (!existsSync(path.join(abs, ".git"))) return [];
      return [{ id: e.id.trim(), path: abs, ...(typeof e.about === "string" && e.about.trim() ? { about: e.about.trim() } : {}) }];
    });
  } catch {
    return [];
  }
}
