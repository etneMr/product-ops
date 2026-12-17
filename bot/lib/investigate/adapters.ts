import type { Branch, BranchId } from "./branch";
import { larkBranch } from "./branches/lark";
import { meegleBranch, type McpReader } from "./branches/meegle";
import { prdBranch, type PrdDeps } from "./branches/prd";
import { imageBranch, type ImageDeps } from "./branches/image";
import { logBranch } from "./branches/log";
import { grafanaBranch, type GrafanaBranchDeps } from "./branches/grafana";
import { gitLocator, sourceBranch, type SourceDeps } from "./branches/source";

export type AdapterDeps = {
  /** Without it the source branch is not offered and reports missing evidence. */
  source?: SourceDeps;
  mcp?: McpReader;
  /** Picks the services and method names to search when a report has a company id and a time but no id. */
  pickLogQuery?: GrafanaBranchDeps["pickQuery"];
  prd?: PrdDeps;
  /** Without it the image branch is recorded as unavailable. */
  image?: ImageDeps;
};

/**
 * Adapters for what the listener can reach: stored thread messages, a local
 * checkout, the channel's `host.mcp` (Meegle, read tool only) and
 * `host.files` (saved PRD digest). A source that is not passed stays absent
 * and the coordinator records it as unavailable.
 */
export function createAdapters(deps: AdapterDeps): Partial<Record<BranchId, Branch>> {
  return {
    lark: larkBranch,
    log: logBranch,
    ...(deps.source ? { source: sourceBranch(deps.source) } : {}),
    ...(deps.mcp ? { meegle: meegleBranch(deps.mcp), grafana: grafanaBranch(deps.mcp, { pickRepos: deps.source?.pickRepos, pickQuery: deps.pickLogQuery }) } : {}),
    ...(deps.prd ? { prd: prdBranch(deps.prd) } : {}),
    ...(deps.image ? { image: imageBranch(deps.image) } : {}),
  };
}

export { gitLocator };
