// Owner chấm câu trả lời của bot bằng cách trả lời (reply) vào nó: "đúng", hoặc "sai, vì …".
// Host lưu nguyên văn, không gọi model. Nằm trong .agent-serve (Git bỏ qua) vì có nội dung khách.
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { redact } from "./lark-bin";

export type Verdict = "dung" | "sai";
export type Grade = { verdict: Verdict; reason: string; explicit: boolean };

/** Ghi lúc gửi câu trả lời, để lúc chấm biết nó trả lời câu hỏi nào và ở phiên nào. */
export type AnswerRecord = { answerId: string; question: string; answer: string; sessionId: string; /** Chủ đề DM (`dm-topic.ts`); rỗng là hội thoại chung. */ topic?: string; at: number };

export type Feedback = Grade & {
  answerId: string;
  /** Tin chấm của owner. */
  gradeId: string;
  gradedAt: string;
  answer: string;
  question?: string;
  sessionId?: string;
  answeredAt?: string;
};

const TEXT_MAX = 8_000;

/**
 * Chỉ nhận câu chấm rõ ràng. "sai repo rồi, làm lại đi" hay "đúng, sửa đi" là yêu cầu, phải tới được bot.
 * `/dung` và `/sai` luôn là chấm.
 */
export function parseGrade(text: string): Grade | undefined {
  const t = text.normalize("NFC").trim();
  const command = /^\/(dung|đúng|sai)(?:\s+([\s\S]+))?$/i.exec(t);
  if (command) return { verdict: command[1]!.toLowerCase() === "sai" ? "sai" : "dung", reason: command[2]?.trim() ?? "", explicit: true };
  if (/^đúng(?: rồi)?[.!]*$/i.test(t)) return { verdict: "dung", reason: "", explicit: false };
  if (/^sai(?: rồi)?[.!]*$/i.test(t)) return { verdict: "sai", reason: "", explicit: false };
  const why = /^sai(?: rồi)?\s*[,:.\-–]?\s*(?:vì|do)(?:\s*:\s*|\s+)([\s\S]+)$/i.exec(t);
  if (why) return { verdict: "sai", reason: why[1]!.trim(), explicit: false };
  return undefined;
}

/** Bot đang hỏi thì "đúng" là câu trả lời cho nó, không phải điểm. */
export const asksOwner = (answer: string): boolean => answer.trim().slice(-300).includes("?");

export const clip = (text: string): string => redact(text).slice(0, TEXT_MAX);

export function feedbackDir(): string {
  return fileURLToPath(new URL("../../.agent-serve/feedback", import.meta.url));
}

/** Một file cho mỗi câu trả lời: chấm lại thì bản mới thay bản cũ. */
export async function saveFeedback(dir: string, item: Feedback): Promise<string> {
  if (!/^[A-Za-z0-9_-]+$/.test(item.answerId)) throw new Error("id câu trả lời không hợp lệ");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${item.answerId}.json`);
  const tmp = `${file}.${process.pid}.tmp`;
  const { explicit: _explicit, ...row } = item;
  await writeFile(tmp, `${JSON.stringify({ ...row, reason: clip(item.reason) }, null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, file);
  return file;
}
