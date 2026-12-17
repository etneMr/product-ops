import type { LarkRawMessage } from "../lark-normalize";
import { foldAccents } from "../signal-features";

/** The owner's reply under a forwarded report. Only `conclusion` is required. */
export type Conclusion = {
  type?: string;
  repo: string[];
  prd?: string;
  conclusion: string;
  action?: string;
  how?: string;
};

const KEYS: Record<string, keyof Omit<Conclusion, "repo"> | "repo"> = {
  loai: "type", repo: "repo", prd: "prd", "ket luan": "conclusion", "hanh dong": "action", "cach tim": "how",
};
const LINE = /^\s*(loai|repo|prd|ket luan|hanh dong|cach tim)\s*[:：]\s*(.*)$/i;

/** Parse the reply format. Tolerant of missing accents and full-width colons. Undefined when there is no `Kết luận`. */
export function parseConclusion(text: string): Conclusion | undefined {
  const fields: Record<string, string> = {};
  let current: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const folded = foldAccents(line);
    const m = LINE.exec(folded);
    if (m) {
      current = KEYS[m[1]!.toLowerCase()];
      // foldAccents keeps one code unit per input unit for precomposed text, so offsets carry over.
      const value = folded.length === line.length ? line.slice(line.length - m[2]!.length) : m[2]!;
      fields[current!] = value.trim();
    } else if (current && line.trim()) {
      fields[current] = `${fields[current] ?? ""}\n${line.trim()}`.trim();
    }
  }
  if (!fields.conclusion) return undefined;
  const repo = (fields.repo ?? "").split(/[,;\n]/).map((r) => r.trim()).filter((r) => r && !/^(khong|none|-)$/i.test(foldAccents(r)));
  return {
    conclusion: fields.conclusion,
    repo,
    ...(fields.type ? { type: fields.type } : {}),
    ...(fields.prd && !/^(khong co|khong|none|-)$/i.test(foldAccents(fields.prd)) ? { prd: fields.prd } : {}),
    ...(fields.action ? { action: fields.action } : {}),
    ...(fields.how ? { how: fields.how } : {}),
  };
}

export type CandidateCase = {
  messageId: string;
  /** The forwarded message exactly as Lark shows it, without any reply. This is all the pipeline may see. */
  forward: LarkRawMessage;
  expected: Conclusion;
  conclusionMessageIds: string[];
};

function repliesOf(root: LarkRawMessage, all: readonly LarkRawMessage[]): LarkRawMessage[] {
  const id = root.message_id;
  const seen = new Set<string>();
  const out: LarkRawMessage[] = [];
  const add = (m: LarkRawMessage) => {
    if (!m.message_id || m.message_id === id || seen.has(m.message_id)) return;
    seen.add(m.message_id);
    out.push(m);
  };
  for (const m of root.thread_replies ?? []) add(m);
  for (const m of all) if (m.root_id === id || m.parent_id === id) add(m);
  return out.sort((a, b) => String(a.create_time).localeCompare(String(b.create_time)));
}

/** Forwards (or any root message) that have a conclusion reply. The latest parseable conclusion wins (owners edit and re-post). */
export function extractCases(messages: readonly LarkRawMessage[]): CandidateCase[] {
  const out: CandidateCase[] = [];
  for (const m of messages) {
    if (!m.message_id || (m.root_id && m.root_id !== m.message_id)) continue;
    const parsed = repliesOf(m, messages).flatMap((r) => {
      const c = r.deleted ? undefined : parseConclusion(r.content ?? "");
      return c ? [{ id: r.message_id as string, c }] : [];
    });
    const last = parsed.at(-1);
    if (!last) continue;
    const { thread_replies: _r, thread_has_more: _h, thread_replies_error: _e, ...forward } = m;
    out.push({ messageId: m.message_id, forward, expected: last.c, conclusionMessageIds: parsed.map((p) => p.id) });
  }
  return out;
}

/**
 * The run must be blind. Throws when the forward itself already carries the expected conclusion
 * (the owner pasted it into the forward), because then the "result" would only be a copy.
 */
export function assertBlind(c: CandidateCase): void {
  const probe = c.expected.conclusion.replace(/\s+/g, " ").slice(0, 60);
  const body = (c.forward.content ?? "").replace(/\s+/g, " ");
  if (probe.length >= 30 && body.includes(probe)) throw new Error(`tin forward ${c.messageId} đã chứa nguyên văn kết luận; không thể chạy mù`);
}
