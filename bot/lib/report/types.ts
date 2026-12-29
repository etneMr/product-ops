import * as z from "zod/v4";

/** Where the investigation stands for the owner; becomes the colour and headline of the card. */
export const ReportOutcome = z.enum(["cause_found", "not_a_bug", "need_data", "need_owner"]);
export type ReportOutcome = z.infer<typeof ReportOutcome>;

/** What the model writes. The host adds ids, versions, refs and hash. */
export const ReportBody = z.object({
  /** Short name of the problem, for the card headline. */
  title: z.string().max(120).default(""),
  outcome: ReportOutcome.default("need_data"),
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
  /** Where the faulty claims are, e.g. "summary", "hypotheses[0]". Used only when the rewrite failed too. */
  remove: z.array(z.string().max(60)).max(20).default([]),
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
