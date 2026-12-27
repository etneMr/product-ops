// Mốc tìm (needle) có xếp hạng rút từ thread và evidence. Thuần, không gọi model, không chạm hệ thống file.
export type NeedleKind = "message" | "code" | "route" | "i18n" | "symbol";
export type Needle = { kind: NeedleKind; value: string; weight: number };

const WEIGHT: Record<NeedleKind, number> = { code: 90, route: 85, message: 80, i18n: 70, symbol: 50 };
const CAP: Record<NeedleKind, number> = { code: 3, route: 3, message: 4, i18n: 3, symbol: 3 };
const MAX_TOTAL = 8;
const GENERIC = new Set([
  "error", "failed", "failure", "fail", "success", "undefined", "null", "none", "unknown", "exception", "warning", "timeout",
  "not found", "bad request", "internal server error", "network error", "something went wrong", "request failed", "loading", "ok",
]);
const FILE_EXT = /\.(?:tsx?|jsx?|mjs|cjs|go|java|kt|py|rb|php|vue|css|scss|json|ya?ml|md|png|jpe?g|gif|svg|log|txt|sql|proto)$/i;
const TLD = /\.(?:com|net|org|io|vn|cn|dev|app|co|me|sg)$/i;

/** Mốc tìm xếp theo độ đặc hiệu, mỗi loại có trần, bỏ mốc quá chung. */
export function extractNeedles(texts: readonly string[]): Needle[] {
  const found = new Map<string, Needle>();
  const add = (kind: NeedleKind, raw: string) => {
    const value = raw.trim().replace(/^[\s"'`“”‘’「」]+|[\s"'`“”‘’「」.,;:!?]+$/g, "");
    if (value.length < 4 || value.length > 120) return;
    if (GENERIC.has(value.toLowerCase())) return;
    if (/^\d+$/.test(value) && kind !== "code") return;
    if (/^[0-9a-f]{16,}$/i.test(value)) return; // trace/request id: có trong log, không có trong code
    const key = `${kind}:${value}`;
    if (!found.has(key)) found.set(key, { kind, value, weight: WEIGHT[kind] });
  };

  for (const text of texts) {
    for (const m of text.matchAll(/\bERR_[A-Z0-9_]{2,}\b/g)) add("code", m[0]);
    for (const m of text.matchAll(/\b(?:error[_ ]?code|errcode|errno|code|mã lỗi)["'\s:=]+(\d{3,6})\b/gi)) add("code", m[1]!);
    for (const m of text.matchAll(/\b[A-Z][A-Z0-9]+(?:_[A-Z0-9]+){2,}\b/g)) add("code", m[0]); // hằng/enum kiểu ERR_FOO_BAR, CONV_NOT_FOUND
    for (const m of text.matchAll(/\b(?:GET|POST|PUT|PATCH|DELETE)\s+(\/[\w\-./{}:]+)/g)) add("route", normRoute(m[1]!));
    for (const m of text.matchAll(/(?<![\w])(\/(?:cs|passport|helpcenter|billing)\/v\d+\/[\w\-./{}:]+)/g)) add("route", normRoute(m[1]!));
    // Lấy trọn từng cặp ngoặc rồi mới xét độ dài. Lọc độ dài ngay trong mẫu thì một chuỗi ngắn ("10:57") bị bỏ qua, và dấu
    // đóng của nó ghép với dấu mở của chuỗi sau thành mốc rác như `, URL`.
    for (const m of text.matchAll(/"([^"\n]*)"|“([^“”\n]*)”|「([^「」\n]*)」/g)) {
      const quoted = m[1] ?? m[2] ?? m[3] ?? "";
      if (quoted.length >= 6 && quoted.length <= 120 && /^[\p{L}\p{N}\p{Extended_Pictographic}[]/u.test(quoted) && /\p{L}{2}/u.test(quoted)) add("message", quoted);
    }
    // Dấu nháy đơn trong từ (visitor's, don't) không phải ngoặc trích.
    for (const m of text.matchAll(/(?<![\p{L}\p{N}])['‘]([\p{L}\p{N}][^'’\n]{8,118}\S)['’](?![\p{L}\p{N}])/gu)) if (/\s/.test(m[1]!)) add("message", m[1]!);
    for (const m of text.matchAll(/(?<![\w./@-])([a-z][a-z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*){2,})(?![\w(/-])/g)) {
      const v = m[1]!;
      if (!FILE_EXT.test(v) && !TLD.test(v) && !/^(?:www|http|https)\./.test(v) && !/^(?:window|document|console|process|this|e|err|res|req|ctx)\./.test(v)) add("i18n", v);
    }
    for (const m of text.matchAll(/\bat ([\w.$]+\.[\w$]+)\([\w]+\.java:\d+\)/g)) add("symbol", m[1]!);
    for (const m of text.matchAll(/\b((?:[\w-]+\/)+[\w-]+\.[A-Z]\w+)\(/g)) add("symbol", m[1]!.split("/").pop()!);
  }

  const perKind: Record<string, number> = {};
  return [...found.values()]
    .sort((a, b) => b.weight - a.weight || a.value.length - b.value.length)
    .filter((n) => (perKind[n.kind] = (perKind[n.kind] ?? 0) + 1) <= CAP[n.kind])
    .slice(0, MAX_TOTAL);
}

function normRoute(route: string): string {
  return route.replace(/\?.*$/, "").replace(/\/+$/, "");
}
