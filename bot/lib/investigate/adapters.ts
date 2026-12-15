import type { Branch, BranchId } from "./branch";
import { larkBranch } from "./branches/lark";
import { logBranch } from "./branches/log";
import { gitLocator, sourceBranch, type SourceDeps } from "./branches/source";

export type AdapterDeps = {
  /** Without it the source branch is not offered and reports missing evidence. */
  source?: SourceDeps;
};

/**
 * Adapters that work from what the listener process can reach: stored
 * thread messages and a local checkout. PRD and Meegle need host files and
 * MCP handles that the channel does not have; they stay absent and the
 * coordinator records them as unavailable.
 */
export function createAdapters(deps: AdapterDeps): Partial<Record<BranchId, Branch>> {
  return {
    lark: larkBranch,
    log: logBranch,
    ...(deps.source ? { source: sourceBranch(deps.source) } : {}),
  };
}

export { gitLocator };
