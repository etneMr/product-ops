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
 * Conclusions kept in a file. A `## om_xxx …` heading binds its block to that forward; blocks without an id
 * fall back to the old rule (block i answers the i-th of the latest N unbound forwards, oldest first).
 * Throws on an id that is not a forward in the chat, so a typo never silently drops a case.
 * `## om_local_xxx` is a case that was never forwarded: its `Tin gốc:` text (up to the first field line) becomes
 * a text-only message, so it has no images, files or thread for the branches to read.
 */
function localSource(block: string): string | undefined {
  const lines = block.split(/\r?\n/);
  const start = lines.findIndex((l) => /^\s*tin goc\s*[:：]/i.test(foldAccents(l)));
  if (start < 0) return undefined;
  const out = [lines[start]!.replace(/^[^:：]*[:：]\s*/, "")];
  for (const l of lines.slice(start + 1)) {
    if (LINE.test(foldAccents(l))) break;
    out.push(l);
  }
  return out.join("\n").trim() || undefined;
}

export function bindExpectations(text: string, messages: readonly LarkRawMessage[]): CandidateCase[] {
  const forwards = messages.filter((m) => m.msg_type === "merge_forward" && m.message_id && !(m.root_id && m.root_id !== m.message_id));
  const byId = new Map(forwards.map((m) => [m.message_id as string, m]));
  const blocks = text.split(/^(?=## )/m).filter((b) => b.startsWith("## ")).flatMap((b) => {
    const c = parseConclusion(b.slice(b.indexOf("\n") + 1));
    return c ? [{ id: /^## .*?\b(om_[A-Za-z0-9_]+)/.exec(b)?.[1], c, source: localSource(b) }] : [];
  });
  for (const b of blocks) {
    if (!b.id?.startsWith("om_local_")) continue;
    if (!b.source) throw new Error(`file expect: ${b.id} thiếu dòng "Tin gốc:"`);
    byId.set(b.id, { message_id: b.id, msg_type: "text", content: b.source, create_time: String(Date.now()), sender: { name: "", sender_type: "user" } });
  }
  for (const b of blocks) if (b.id && !byId.has(b.id)) throw new Error(`file expect: ${b.id} không phải tin forward trong nhóm`);
  const bound = new Set(blocks.flatMap((b) => (b.id ? [b.id] : [])));
  const loose = blocks.filter((b) => !b.id);
  const unbound = forwards.filter((m) => !bound.has(m.message_id as string));
  const rest = loose.length ? unbound.slice(-loose.length) : [];
  const strip = (m: LarkRawMessage) => {
    const { thread_replies: _r, thread_has_more: _h, thread_replies_error: _e, ...forward } = m;
    return forward;
  };
  let li = 0;
  return blocks.flatMap((b) => {
    const m = b.id ? byId.get(b.id) : rest[li++];
    return m ? [{ messageId: m.message_id as string, forward: strip(m), expected: b.c, conclusionMessageIds: [] }] : [];
  });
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
