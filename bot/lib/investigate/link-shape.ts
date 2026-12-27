import type { IncomingMessage } from "../contracts";

/**
 * What a reporter pasted as a link, described without the parts that could be a credential. `stripRich` leaves only
 * the host of a link, so a broken path, a missing `?` or a template left next to the link would be lost to every
 * later step. The host states the shape; what it means is for the report model.
 */
/** `odd`: có chữ dán thừa quanh link hoặc tham số trống. Link thường có mã hay tham số đủ giá trị thì không. */
export type LinkShape = { text: string; ids: string[]; odd: boolean };

const URL_RE = /https?:\/\/[^\s)>\]"<]+/g;
/** Work tools: their links are references, not input to the product. */
const TOOL_HOST = /(?:^|\.)(?:larksuite\.com|feishu\.cn|meegle\.com|figma\.com|github\.com)$|grafana|gitlab|^git\./i;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
/** A parameter written after the link instead of inside it: ` user_id= ' ' & user_name = ' '`. */
const LOOSE = /^[ \t]*(?:[?&][ \t]*)?[A-Za-z][\w-]{1,30}[ \t]*=[^\n]{0,120}/;
/** A code at the start of a path segment, and whatever was pasted onto it. */
const CODE = /^([A-Za-z0-9+_-]{16,}={0,2})([\s\S]*)$/;
const OPAQUE = 24;

function decoded(segment: string): string | undefined {
  const text = Buffer.from(segment.replaceAll("-", "+").replaceAll("_", "/"), "base64").toString("utf8");
  return /^[\x20-\x7e]+$/.test(text) ? text : undefined;
}

/** Keeps ids and separators; anything else that is long is reported by its length only. */
function mask(text: string): string {
  return text.split(/([|:;,&\s])/).map((part) => (part.length < OPAQUE || new RegExp(`^${UUID.source}$`, "i").test(part) ? part : `<${part.length} ký tự>`)).join("");
}

const value = (raw: string) => {
  const bare = raw.trim().replace(/^(['"])(.*)\1$/s, "$2");
  return bare.trim() === "" ? (raw === "" ? "trống" : `chỉ có ${JSON.stringify(raw.trim())}`) : `${bare.length} ký tự`;
};

/** Names are kept, filled values are not. */
function loose(text: string): string {
  return text.trim().split("&").map((pair) => {
    const eq = pair.indexOf("=");
    if (eq < 0) return mask(pair.trim());
    return `${pair.slice(0, eq).trim()} = (${value(pair.slice(eq + 1))})`;
  }).join(" & ");
}

function describe(url: string, after: string): LinkShape | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (TOOL_HOST.test(parsed.host)) return undefined;
  const ids: string[] = [];
  let odd = false;
  let pasted = false;
  const path = parsed.pathname.split("/").filter(Boolean).map((raw) => {
    let segment = raw;
    try {
      segment = decodeURIComponent(raw);
    } catch { /* keep the raw text: a broken escape is part of what was pasted */ }
    ids.push(...(segment.match(UUID) ?? []));
    const [, code = segment, extra = ""] = CODE.exec(segment) ?? [];
    const inner = code.length >= OPAQUE ? decoded(code) : undefined;
    if (inner) ids.push(...(inner.match(UUID) ?? []));
    if (extra) pasted = true;
    if (inner || extra || segment.length >= OPAQUE) odd = true;
    const shown = inner ? `<mã base64 ${code.length} ký tự, giải mã: ${mask(inner)}>` : mask(code);
    return extra ? `${shown} rồi dính thêm chữ trong đường dẫn: ${loose(extra)}` : shown;
  });
  const params = [...parsed.searchParams].map(([k, v]) => `${k} (${value(v)})`);
  const rest = LOOSE.exec(after)?.[0];
  if (!odd && params.length === 0 && !rest) return undefined;
  const text = [
    `${parsed.host}/${path.join("/")}`,
    params.length ? `tham số sau dấu ?: ${params.join(", ")}` : url.includes("?") ? "có dấu ? nhưng không có tham số" : "không có dấu ?, nên link không mang tham số nào",
    ...(rest ? [`ngay sau link còn chữ nằm ngoài link: ${loose(rest)}`] : []),
    // Không có dấu ? thì trình duyệt coi mọi thứ sau tên miền là đường dẫn, nên đoạn dán thừa làm hỏng chính mã trong link.
    ...(rest && !url.includes("?") && !/^[ \t]*\?/.test(rest) ? ["nếu nơi nhúng dán cả đoạn đó liền sau link thì nó thành một phần của đường dẫn, không phải tham số, và mã trong đường dẫn bị đọc sai"] : []),
  ].join("; ");
  return { text, ids: [...new Set(ids.map((id) => id.toLowerCase()))], odd: pasted || rest !== undefined || [...parsed.searchParams].some(([, v]) => v.replace(/['"\s]/g, "") === "") };
}

export function linkShapes(messages: readonly IncomingMessage[], max = 3): LinkShape[] {
  const out = new Map<string, LinkShape>();
  for (const m of messages) {
    if (m.deleted) continue;
    for (const hit of m.content.matchAll(URL_RE)) {
      const url = hit[0].replace(/[.,;:!']+$/, "");
      const shape = describe(url, m.content.slice(hit.index + hit[0].length));
      if (shape && !out.has(shape.text)) out.set(shape.text, shape);
    }
  }
  return [...out.values()].slice(0, max);
}
