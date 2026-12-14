import { defineEvalConfig } from "@grok/agent-sdk/evals";

export default defineEvalConfig({
  // Model catalog lookups and duplicate task retries became unstable at 4-20.
  // Phase 0 favors a reproducible release gate over a faster suite.
  maxConcurrency: 1,
});
