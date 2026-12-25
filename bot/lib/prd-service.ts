import { readFileSync } from "node:fs";
import path from "node:path";
import * as z from "zod/v4";

/**
 * The PRD service (rag-be): it finds and quotes original PRD and ticket text and has no model.
 * The gateway reads it through `bot/mcp-connections/prd.ts`; host code without a model uses REST here.
 */
const DEFAULT_URL = "http://127.0.0.1:8790";
const REPO_MAP = new URL("../../repo-map.json", import.meta.url);
const TIMEOUT_MS = 20_000;
const MAX_QUERY = 1_000;

export function prdServiceUrl(): string {
  return (process.env.PRD_SERVICE_URL || DEFAULT_URL).replace(/\/+$/, "");
}

const Item = z.object({
  section_id: z.string(),
  source_title: z.string(),
  source_type: z.string(),
  release: z.string().nullable(),
  url: z.string(),
  heading_path: z.array(z.string()),
  original_text: z.string(),
  deployment_status: z.string(),
  last_synced_at: z.string().nullable(),
  warnings: z.array(z.string()),
  matched_by: z.array(z.string()),
  relation_note: z.string(),
  superseded: z.boolean(),
  superseded_rules: z.array(z.string()),
  planned_rules: z.array(z.string()),
});
const Answer = z.object({
  warnings: z.array(z.string()),
  groups: z.array(z.object({ group_status: z.string(), items: z.array(Item).min(1) })),
});
export type PrdPassageHit = z.infer<typeof Item>;
export type PrdAnswer = z.infer<typeof Answer>;
export type PrdSearch = (query: string, project: string, signal?: AbortSignal) => Promise<PrdAnswer>;

/** `POST /v1/search`. Throws with a short reason when the service cannot answer; the token and the question are never in it. */
export function createPrdSearch(token: string, baseUrl = prdServiceUrl(), limit = 3): PrdSearch {
  return async (query, project, signal) => {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    let response: Response;
    let body: unknown;
    try {
      response = await fetch(`${baseUrl}/v1/search`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ query: query.slice(0, MAX_QUERY), project, limit }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      body = await response.json().catch(() => undefined);
    } catch {
      throw new Error(timeout.aborted ? `no answer within ${TIMEOUT_MS} ms` : "not reachable");
    }
    if (!response.ok) {
      const code = z.object({ error: z.object({ code: z.string() }) }).safeParse(body);
      throw new Error(`HTTP ${response.status}${code.success ? ` ${code.data.error.code}` : ""}`);
    }
    const answer = Answer.safeParse(body);
    if (!answer.success) throw new Error(`unexpected answer at ${answer.error.issues[0]?.path.join(".") || "body"}`);
    return answer.data;
  };
}

const RepoMap = z.object({
  systems: z.array(z.object({ id: z.string(), prd: z.string().optional() })),
  repos: z.array(z.object({ id: z.string(), system: z.string(), path: z.string().optional() })),
});

/** Project key in the PRD service for a repository, from `systems[].prd` in `repo-map.json`. No key means it holds no PRDs for it. */
export function prdProjectKey(repo: string, file: URL | string = REPO_MAP): string | undefined {
  try {
    const map = RepoMap.parse(JSON.parse(readFileSync(file, "utf8")));
    const found = map.repos.find((r) => r.id === repo || (r.path !== undefined && path.basename(r.path) === repo));
    return map.systems.find((s) => s.id === found?.system)?.prd;
  } catch {
    return undefined;
  }
}

export type PrdService = { search: PrdSearch; projectKey: (repo: string) => string | undefined };

/** Undefined without `PRD_TOKEN`: the service is optional and the saved outline is used as before. */
export function prdServiceFromEnv(): PrdService | undefined {
  const token = process.env.PRD_TOKEN;
  return token ? { search: createPrdSearch(token), projectKey: prdProjectKey } : undefined;
}
