// Kiểm câu trả lời trước khi gửi DM. Link Lark: model hay chép nhầm mã mục (sau dấu #) vào chỗ mã trang, ra một trang không tồn tại.
// Host đối chiếu với link tool đã trả và sửa lại đúng link gốc.

const LARK_DOC = /https:\/\/[\w.-]+\.(?:larksuite\.com|feishu\.cn)\/(?:wiki|docx)\/(\w+)(?:\?[^\s)\]"'<>#\\]*)?(?:#([\w-]+))?/g;

export function larkDocLinks(text: string): string[] {
  return [...new Set([...text.matchAll(LARK_DOC)].map((m) => m[0]))];
}

/** `known`: links seen in the user's messages and tool results. `unknown` lists links that match none of them; they are left as written. */
export function repairLarkLinks(text: string, known: Iterable<string>): { text: string; fixed: number; unknown: string[] } {
  const pages = new Set<string>();
  const byAnchor = new Map<string, string>();
  for (const link of known) {
    for (const [url, page, anchor] of link.matchAll(LARK_DOC)) {
      pages.add(page!);
      if (anchor) byAnchor.set(anchor, url);
    }
  }
  let fixed = 0;
  const unknown: string[] = [];
  const out = text.replace(LARK_DOC, (url: string, page: string) => {
    if (pages.has(page)) return url;
    const right = byAnchor.get(page);
    if (right) fixed += 1;
    else unknown.push(url);
    return right ?? url;
  });
  return { text: out, fixed, unknown };
}

/** The owner cannot read Chinese. The model is told so but still adds the source term as a gloss, "kỳ hạn (账期)": drop a bracket that holds nothing else. */
export function dropHanGloss(text: string): { text: string; left: boolean } {
  const out = text.replace(/[ \t]*[(（][\p{Script=Han}\p{P}\p{Zs}]*\p{Script=Han}[\p{Script=Han}\p{P}\p{Zs}]*?[)）]/gu, "");
  return { text: out, left: /\p{Script=Han}/u.test(out) };
}
