import type { IncomingMessage } from "./contracts";

/**
 * Deterministic features for detection and material-change checks
 * (plan §7.4–7.5). No model is involved here: these decide only what is
 * clear from the text. Anything ambiguous goes to `classify`.
 *
 * The keyword lists are a first cut without real samples; tune them from
 * the redacted examples listed as open in HANDOVER §7.
 */
export type ProjectKeywords = { id: string; keywords: readonly string[] };

/** Strip Vietnamese diacritics, keep case. One output code unit per input code unit for Latin text. */
export function foldAccents(text: string): string {
  let out = "";
  for (const ch of text.normalize("NFC")) {
    const base = ch === "đ" ? "d" : ch === "Đ" ? "D" : ch.normalize("NFD").replace(/\p{M}/gu, "");
    out += base || ch;
  }
  return out;
}

const ACK = new Set(
  [
    "ok", "oke", "okay", "okie", "k", "kk", "yes", "y", "no", "thanks", "thank you", "thx", "ty", "noted", "done", "+1", "got it",
    "cảm ơn", "cám ơn", "cảm ơn nhé", "cảm ơn ạ", "dạ", "vâng", "ừ", "uh", "ừm", "đã nhận", "nhận", "đã xem", "rồi", "ok ạ", "ok em", "ok anh", "ok chị",
  ].map(foldAccents),
);

/** A message made only of these words is an acknowledgement ("ok cảm ơn nhé"). Compared accent-insensitively. */
const ACK_WORDS = new Set(
  [
    "ok", "oke", "okay", "okie", "k", "kk", "thanks", "thank", "you", "thx", "ty", "noted", "done", "+1", "got", "it",
    "cảm", "cám", "ơn", "nhé", "nha", "ạ", "dạ", "vâng", "ừ", "ừm", "uh", "nhận", "đã", "xem", "rồi",
    "em", "anh", "chị", "mình", "bạn", "e", "a", "c", "nhiều", "lắm",
  ].map(foldAccents),
);

/**
 * Signals come in two strengths (plan §2.8: precision before recall).
 *
 * - strong: specific enough that, with exactly one known project, the host
 *   may open an incident without a model.
 * - weak and hints: only worth a `classify` call. A bare number, "code
 *   review" or "error handling" is never enough on its own.
 */
const HTTP_5XX = new RegExp(
  [
    String.raw`\bhttp(?:\/\d(?:\.\d)?)?[\s:=-]*5\d\d\b`,
    String.raw`\b(?:status(?:[\s_-]?code)?|code|response|resp|returns?|returned|responds?(?: with)?|tra ve|got|received|nhan duoc)[\s:=#]{0,3}5\d\d\b`,
    String.raw`\b(?:loi|error|err|fail(?:ed|ure)?|gap loi|bi loi)[\s:=#-]{0,3}(?:http\s*)?5\d\d\b`,
    String.raw`\b5\d\d\b[\s:,-]{0,3}(?:internal(?: server)? error|bad gateway|service unavailable|gateway time-?out|server error)`,
    String.raw`\b(?:internal server error|bad gateway|service unavailable|gateway time-?out)\b`,
  ].join("|"),
  "i",
);

const STRONG: Array<[string, RegExp]> = [
  ["exception", /\b[A-Z][A-Za-z0-9_]*(?:Exception|Error)\b/],
  ["traceback", /\b(?:traceback|stack ?trace|segfault|uncaught|unhandled (?:exception|rejection|error)|fatal error)\b|\bpanic:/i],
  ["stackFrame", /^\s+at [\w.$<>]+ \(?[^\s)]+:\d+(?::\d+)?\)?$/m],
  ["http5xx", HTTP_5XX],
  ["traceId", /\b(?:trace|request|req|correlation|log)[_-]?id[\s:=]+[A-Za-z0-9-]{8,}\b/i],
];

const WEAK: Array<[string, RegExp]> = [
  // "error code: E_SAVE_42" but not "code review" or "error handling": the token needs a digit or underscore.
  ["errorCode", /\b(?:[Ee][Rr][Rr](?:[Oo][Rr])?|[Cc][Oo][Dd][Ee])(?:\s+[Cc]ode)?[\s:=#]+(?=[A-Z0-9_-]*[0-9_])[A-Z0-9_-]{3,}\b/],
  ["ticket", /project\.larksuite\.com\/[\w-]+\/(?:story|issue|bug)\/detail\/\d+/i],
  ["exceptionWord", /\bexceptions?\b/i],
  ["http4xx", /\b(?:http|status|code|loi|error|returns?|tra ve)[\s:=#]{0,3}4\d\d\b/i],
];

/** Han is left out: Chinese has no spaces, so "又卡BUG了" must still match "bug". */
const L = "(?!\\p{Script=Han})[\\p{L}\\p{N}_]";
/** Word match that also works next to accented letters, where `\b` does not. */
function word(source: string): RegExp {
  return new RegExp(`(?<!(?:${L}))(?:${source})(?!${L})`, "iu");
}

/** Vietnamese words whose accent matters: "lỗi" vs "lợi/lời", "sập" vs "sắp", "chậm" vs "chạm". */
const HINT_VI = word(
  [
    "lỗi", "hỏng", "sập", "chậm", "đơ", "treo", "giật", "văng",
    "bị (?:treo|mất|văng|đứng|lỗi|đơ|sai|trắng|chặn|khóa|khoá|lặp|nhân đôi|trùng|ẩn)",
    "mất (?:kết nối|tin|dữ liệu|đồng bộ)",
    "sai (?:số|dữ liệu|kết quả|giá|tiền|ngôn ngữ)",
    "trả về sai|màn hình trắng|trang trắng",
    "(?:không|ko|k) (?:\\p{L}+ ){0,2}được",
    "(?:không|ko|k) (?:thể )?(?:hoạt động|phản hồi|chạy|vào|load|hiển thị|hiện(?: ra)?|lưu|gửi|tải|thấy|đăng nhập|kết nối|truy cập|mở|cập nhật|đồng bộ|tìm thấy|nhận|dùng|đúng)",
  ].join("|"),
);

/** Only used when the message has no Vietnamese diacritics at all (typed without accents). */
const HINT_VI_ASCII = word(
  [
    "loi", "treo", "lag", "giat",
    "bi (?:treo|mat|vang|dung|loi|sai|trang|chan|khoa|lap|trung)",
    "mat (?:ket noi|tin|du lieu|dong bo)",
    "sai (?:so|du lieu|ket qua|gia|tien|ngon ngu)",
    "tra ve sai|man hinh trang",
    "(?:khong|ko|k) (?:\\w+ ){0,2}duoc",
    "(?:khong|ko|k) (?:the )?(?:hoat dong|phan hoi|chay|vao|load|hien(?: thi| ra)?|luu|gui|tai|thay|dang nhap|ket noi|truy cap|mo|cap nhat|dong bo|tim thay|nhan|dung)",
  ].join("|"),
);

const HINT_SHARED = word(
  [
    "bug", "crash(?:es|ed)?", "broken", "fail(?:ed|s|ure)?", "error(?! (?:handling|budget|boundary|logging))", "time ?out", "down",
    "outage", "incident", "hotfix", "rollback", "regression", "su co", "sev ?[0-4]", "p[0-2]",
    "help (?:me )?(?:check|look)|please check|pls check",
    "not (?:working|loading|showing|shown|displayed|translated|saved|syncing|responding)",
    "(?:doesn'?t|does not|didn'?t|did not) (?:work|load|show|save|sync|respond)",
    "(?:can'?t|cannot|unable to) (?:load|open|login|log ?in|sign ?in|save|submit|access|see|find|connect|reach|upload|download|pay|check ?out|view|send|receive|edit)",
    "attack(?:s|ed|ing|ers?)?|password (?:guessing|probing)|urgent(?:ly)?|prod alert",
    "wrong(?:ly)?|incorrect(?:ly)?|unexpected(?:ly)?|missing|stuck|freez(?:e|es|ing)|glitch|issues?",
  ].join("|"),
);

/** CJK has no word boundaries, so these match as substrings. */
const HINT_ZH = new RegExp(
  [
    "问题|报错|错误|异常|失败|崩溃|白屏|不显示|显示不|不生效|不能|无法|没反应|故障|有误|不准确|不相符|不一致",
    "收不到|打不开|发不出|登不上|进不去|连不上|加载不|消失|重试|莫名其妙",
    "卡(?:住|死|顿|在|队列)|堆在|(?:很|太|过|变)慢|时间过长|才(?:出来|显示|收到)",
    "(?:没有?|未)(?:被|能)?(?:自动|正常|及时)?(?:显示|关闭|分配|加载|发送|收到|弹出|更新|同步|触发)",
    "为什么[^\\n。？?]{0,24}(?:没有?|还|会|不)|还是会",
    "攻击|黑客|宕机|(?:挂|崩|炸)了|(?:尽快|抓紧|需要|进行)[^\\n。]{0,8}修复",
    "(?:请|麻烦|帮忙|协助)[^\\n。？?]{0,10}(?:检查|排查|查一下|查下)",
  ].join("|"),
);

/** Phrases that mention a bug word without reporting one. Removed before matching. */
const NEUTRAL = new RegExp(
  [
    String.raw`crash[\s-]?free`,
    String.raw`\b(?:khong|ko) con (?:bi )?(?:loi|bug)(?: nao)?\b`,
    String.raw`\bhet (?:loi|bug)\b`,
    String.raw`\b(?:khong|ko) (?:co|bi|thay) (?:loi|bug)\b`,
    String.raw`\b(?:khong|ko) co van de\b`,
    String.raw`\bloi thoi\b`,
    String.raw`\bno (?:more )?(?:errors?|bugs?|issues?|crash(?:es)?)\b`,
    String.raw`\bwithout (?:any )?(?:errors?|issues?)\b`,
    String.raw`\bzero (?:errors?|bugs?|crash(?:es)?)\b`,
    // Title and empty result of the daily digest cards; an issue listed inside still counts.
    "问题汇总|无新增问题",
    "没有(?:报错|问题|异常|错误)",
    "无(?:报错|异常|错误)",
  ].join("|"),
  "gi",
);

/** A sentence that says something was fixed, unless it also says the problem is still there. */
const RESOLVED = /\b(?:da|duoc|vua|xong)\s+(?:fix|sua|xu ly|khac phuc|hotfix)\b|\b(?:fix|sua|xu ly|khac phuc)\s+(?:xong|roi)\b|\b(?:fixed|resolved|solved|patched|hotfixed)\b|已修复|已解决|修复了|解决了/i;
const CONTRARY = /\b(?:van|con|again|still|nhung|but|chua|lai|tiep tuc|tai hien|tai phat|persist|yet|however|tuy nhien)\b|仍|还是|依然|没(?:有)?(?:修|解决)/i;

/** Sentences, without splitting "a.b" or "x?y=1". Newlines separate sentences and stay out of them. */
const SENTENCE = /(?:[^\n.!?。！？；;]|[.!?](?=\S))+(?:[.!?。！？；;]+)?/g;

const VN_MARK = /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/i;

export type SignalText = { text: string; folded: string; hasMarks: boolean };

/**
 * The text the signal patterns look at: sentences that report a fix are
 * dropped, neutral phrases are blanked, everything else is kept. `folded`
 * is the same text without Vietnamese diacritics.
 */
export function signalText(raw: string): SignalText {
  const nfc = raw.normalize("NFC");
  const foldedFull = foldAccents(nfc);
  const hasMarks = VN_MARK.test(nfc);
  if (foldedFull.length !== nfc.length) return { text: foldedFull, folded: foldedFull, hasMarks };
  const kept: string[] = [];
  for (const m of foldedFull.matchAll(SENTENCE)) {
    const start = m.index ?? 0;
    const f = m[0];
    if (!f.trim()) continue;
    if (RESOLVED.test(f) && !CONTRARY.test(f)) continue;
    let sentence = nfc.slice(start, start + f.length);
    let out = "";
    let prev = 0;
    for (const n of f.matchAll(NEUTRAL)) {
      const at = n.index ?? 0;
      out += sentence.slice(prev, at) + " ".repeat(n[0].length);
      prev = at + n[0].length;
    }
    sentence = out + sentence.slice(prev);
    kept.push(sentence);
  }
  const text = kept.join("\n");
  return { text, folded: foldAccents(text), hasMarks };
}

/** Lowercased, emoji and punctuation removed, whitespace collapsed. */
export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/<at[^>]*>[^<]*<\/at>|@\S+/g, " ")
    .replace(/\[[^\]]{1,20}\]/g, " ")
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}‍️]/gu, " ")
    .replace(/[^\p{L}\p{N}+\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Acknowledgements, emoji-only and sticker messages carry no new information. */
export function isAckOnly(msg: Pick<IncomingMessage, "content" | "messageType" | "deleted">): boolean {
  if (msg.deleted) return true;
  if (msg.messageType === "sticker" || msg.messageType === "system") return true;
  const text = foldAccents(normalizeText(msg.content));
  return text === "" || ACK.has(text) || text.split(" ").every((w) => ACK_WORDS.has(w));
}

export type BatchFeatures = {
  /** Strong signals: may open an incident when exactly one project matches. */
  errorSignals: string[];
  /** Weak signals: only worth a classify call. */
  weakSignals: string[];
  /** Which hint families matched. */
  hints: string[];
  bugHint: boolean;
  projects: string[];
  hasQuestion: boolean;
  hasResources: boolean;
};

export function extractFeatures(messages: readonly IncomingMessage[], projects: readonly ProjectKeywords[]): BatchFeatures {
  const raw = messages.filter((m) => !m.deleted).map((m) => m.content).join("\n");
  const sig = signalText(raw);
  const errorSignals = STRONG.filter(([, re]) => re.test(sig.folded)).map(([name]) => name);
  const weakSignals = WEAK.filter(([, re]) => re.test(sig.folded)).map(([name]) => name);
  const hints: string[] = [];
  if (HINT_VI.test(sig.text)) hints.push("vi");
  if (!sig.hasMarks && HINT_VI_ASCII.test(sig.folded)) hints.push("vi-ascii");
  if (HINT_SHARED.test(sig.folded)) hints.push("shared");
  if (HINT_ZH.test(sig.text)) hints.push("zh");
  const folded = foldAccents(normalizeText(raw));
  const matched = projects
    .filter((p) =>
      p.keywords.some((kw) => {
        const key = foldAccents(normalizeText(kw));
        return key.length >= 3 && new RegExp(`(?:^|\\s)${escape(key)}(?:\\s|$)`).test(folded);
      }),
    )
    .map((p) => p.id);
  return {
    errorSignals,
    weakSignals,
    hints,
    bugHint: errorSignals.length > 0 || weakSignals.length > 0 || hints.length > 0,
    projects: [...new Set(matched)].sort(),
    hasQuestion: /\?|\b(?:sao|tại sao|vì sao|why|how)\b/i.test(raw),
    hasResources: messages.some((m) => m.resources.length > 0),
  };
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Material change (plan §7.4): a batch is material when at least one
 * message from a person adds text not already present in the
 * conversation. Acknowledgements, emoji, deletes and repeats are not.
 */
export function isMaterial(batch: readonly IncomingMessage[], priorTexts: readonly string[]): boolean {
  const prior = new Set(priorTexts.map(normalizeText).filter(Boolean));
  return batch.some((m) => m.sender.type === "user" && !isAckOnly(m) && !prior.has(normalizeText(m.content)));
}

/** Flat feature record for persistence (`ConversationBatch.features`, `BugSignal.features`). */
export function flatFeatures(f: BatchFeatures): Record<string, string | number | boolean> {
  return {
    errorSignals: f.errorSignals.join(","),
    errorSignalCount: f.errorSignals.length,
    weakSignals: f.weakSignals.join(","),
    hints: f.hints.join(","),
    bugHint: f.bugHint,
    projects: f.projects.join(","),
    projectCount: f.projects.length,
    hasQuestion: f.hasQuestion,
    hasResources: f.hasResources,
  };
}
