const LIMIT = /(usage|session|weekly|opus|sonnet|5-hour|hour) limit|out of (extra )?usage/i;

export const isClaudeLimit = (detail: string): boolean => LIMIT.test(detail);

let seen: string | undefined;

/** Hết hạn mức thì mọi lượt sau cũng hỏng cho tới giờ mở lại, nên không được coi là "đã tìm mà không thấy". */
export class ClaudeLimitError extends Error {
  constructor(detail: string) {
    super(`Gói Claude hết hạn mức: ${detail.slice(0, 200)}`);
    this.name = "ClaudeLimitError";
    seen = this.message;
  }
}

/** Câu báo hết hạn mức gần nhất trong tiến trình này. Chỉ cho lệnh chạy một lần như candidate. */
export const claudeLimitSeen = (): string | undefined => seen;
