import * as z from "zod/v4";

/** What the model writes. The host adds ids, versions, refs and hash. */
export const ReportBody = z.object({
  summary: z.string().min(1).max(1_200),
  facts: z.array(z.object({ text: z.string().min(1).max(600), evidenceIds: z.array(z.string().min(1)).min(1) })).max(12),
  missing: z.array(z.string().min(1).max(300)).max(10),
  hypotheses: z.array(z.object({ text: z.string().min(1).max(500), confidence: z.number().min(0).max(1) })).max(5),
  codeAreas: z.array(z.string().min(1).max(200)).max(8),
  nextAction: z.string().max(500),
  approvalActions: z.array(z.string().min(1).max(300)).max(5),
});
export type ReportBody = z.infer<typeof ReportBody>;

export const JudgeVerdict = z.object({
  verdict: z.enum(["pass", "revise", "block"]),
  issues: z.array(z.string().max(300)).max(10).default([]),
});
export type JudgeVerdict = z.infer<typeof JudgeVerdict>;

/** Model call: system prompt + request -> text. Same shape as triage. */
export type ReportModel = (system: string, request: string) => Promise<string>;

export class ReportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReportError";
  }
}
