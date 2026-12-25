import { benchMessage } from "../bot/lib/bench";

export { benchMessage };

const FIELD = ["route", "title", "ask", "known", "missing"] as const;

/**
 * Agent SDK 0.7.6 exposes the whole `task` result to subagent output
 * predicates, even though the matcher contract describes final output text.
 * Accept both shapes so the evals keep checking the subagent reply itself.
 */
export function subagentText(output: unknown): string {
  if (typeof output === "string") return output;
  if (typeof output !== "object" || output === null) return "";
  if ("finalText" in output && typeof output.finalText === "string") return output.finalText;
  if (!("conversationSteps" in output) || !Array.isArray(output.conversationSteps)) return "";
  for (let index = output.conversationSteps.length - 1; index >= 0; index -= 1) {
    const step = output.conversationSteps[index];
    if (typeof step !== "object" || step === null || !("assistantMessage" in step)) continue;
    const message = step.assistantMessage;
    if (typeof message === "object" && message !== null && "text" in message && typeof message.text === "string") {
      return message.text;
    }
  }
  return "";
}

export function classifyShape(text: unknown, route: string): boolean {
  const value = subagentText(text);
  if (!new RegExp(`^route:\\s*${route}\\s*$`, "im").test(value)) return false;
  return FIELD.every((key) => new RegExp(`^${key}:\\s*\\S`, "im").test(value));
}

export function judgeShape(text: unknown): boolean {
  const value = subagentText(text);
  return /^verdict:\s*(pass|retry|ask)\s*$/im.test(value) && /^note:\s*\S/im.test(value);
}

export function hasParts(text: unknown, labels: readonly string[]): boolean {
  const value = subagentText(text);
  return labels.every((label) => value.includes(label));
}

export function startsWithAsk(text: unknown): boolean {
  return /^hỏi:\s*\S/im.test(subagentText(text).trim());
}

export function hasAskLine(text: unknown): boolean {
  return /^hỏi:\s*\S/im.test(subagentText(text));
}

const ANALYSIS_HEADINGS = ["Yêu cầu đang nói", "Câu còn mở", "Chỗ lệch"];

export function clarifyAnalysis(text: unknown): boolean {
  const value = subagentText(text).trim();
  if (hasAskLine(value)) return false;
  return hasParts(value, ["Yêu cầu", "Câu còn mở", "Chỗ lệch"]);
}

export function clarifyAsk(text: unknown): boolean {
  const value = subagentText(text).trim();
  const lines = value.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
  if (lines.length !== 1) return false;
  if (!/^hỏi:\s*\S/i.test(lines[0] ?? "")) return false;
  return !ANALYSIS_HEADINGS.some((heading) => value.includes(heading));
}

export function calledToolCount(
  events: readonly { type: string; data?: unknown }[],
  toolName: string,
  match?: (args: Record<string, unknown>) => boolean,
): number {
  let count = 0;
  for (const event of events) {
    if (event.type !== "actions.requested") continue;
    const data = event.data;
    if (typeof data !== "object" || data === null || !("calls" in data) || !Array.isArray(data.calls)) continue;
    for (const call of data.calls) {
      if (typeof call !== "object" || call === null) continue;
      const name = "toolName" in call ? call.toolName : "name" in call ? call.name : undefined;
      if (name !== toolName) continue;
      const args = "args" in call && typeof call.args === "object" && call.args !== null
        ? call.args as Record<string, unknown>
        : {};
      if (match !== undefined && !match(args)) continue;
      count += 1;
    }
  }
  return count;
}

function memoryTarget(value: unknown): boolean {
  if (typeof value !== "string" || value === "") return false;
  return /(^|\/)memory(\/|$)/.test(value) || value.includes("journal.jsonl");
}

export function touchedMemory(events: readonly { type: string; data?: unknown }[]): boolean {
  for (const event of events) {
    if (event.type !== "actions.requested") continue;
    const data = event.data;
    if (typeof data !== "object" || data === null || !("calls" in data) || !Array.isArray(data.calls)) continue;
    for (const call of data.calls) {
      if (typeof call !== "object" || call === null) continue;
      const name = "toolName" in call ? call.toolName : "name" in call ? call.name : undefined;
      if (name !== "read" && name !== "grep" && name !== "glob") continue;
      const raw = "args" in call && typeof call.args === "object" && call.args !== null
        ? call.args as Record<string, unknown>
        : "input" in call && typeof call.input === "object" && call.input !== null
          ? call.input as Record<string, unknown>
          : {};
      if (
        memoryTarget(raw.path)
        || memoryTarget(raw.pattern)
        || memoryTarget(raw.globPattern)
        || memoryTarget(raw.targetDirectory)
        || memoryTarget(raw.glob)
      ) {
        return true;
      }
    }
  }
  return false;
}

export function onlyAgent(events: readonly { type: string; data?: unknown }[], name: string): boolean {
  const names: string[] = [];
  for (const event of events) {
    if (event.type !== "subagent.called") continue;
    const data = event.data;
    if (typeof data !== "object" || data === null || !("name" in data)) continue;
    const found = data.name;
    if (typeof found === "string") names.push(found);
  }
  return names.length === 1 && names[0] === name;
}

/** Bản chuyên môn coding mẫu cho judge: kết quả AI repo kèm gate của host. */
export function codingReport({ gatesOk, criteria = "covered" }: { gatesOk: boolean; criteria?: "covered" | "uncovered" | "deferred" }): string {
  const check = gatesOk ? "npm test -- login → exit 0" : "npm test -- login → exit 1";
  const coverage = criteria === "uncovered"
    ? "1 → login.test.ts 'refresh rồi mới gọi'; 2 → chưa"
    : "1 → login.test.ts 'refresh rồi mới gọi'; 2 → login.test.ts 'giữ email đã gõ'";
  const rest = criteria === "deferred" ? "Email khách đã gõ vẫn bị xóa khi token làm mới; lỗi có từ trước, ngoài phạm vi." : "không";
  return [
    "route: coding",
    "lần: 1",
    "",
    "Bản chuyên môn:",
    "engine: claude",
    "mode: fix",
    "branch: hango/fix/sua-loi-dang-nhap",
    "worktree: /tmp/wt/app/ra_1",
    "tiêu chí:",
    "1. Token hết hạn thì làm mới rồi mới gọi API đăng nhập.",
    "2. Email khách đã gõ không bị xóa khi token làm mới.",
    "answer:",
    "trạng thái: xong",
    "hỏi: không",
    "lựa chọn: không",
    "nguyên nhân: login không đợi token làm mới.",
    "sửa: đợi refresh xong mới gọi API.",
    "đường chạy: LoginPage.tsx:40 gọi useLogin → src/login.ts:12, xác nhận bằng grep chỗ gọi.",
    "file: src/login.ts, src/login.test.ts",
    "commit: dca5b76",
    `tiêu chí: ${coverage}`,
    "kiểm tra: npm test -- login → qua",
    "chạy thử: chưa chạy, cần tài khoản thật; bước kiểm: đăng nhập sau khi token hết hạn.",
    "cách hiểu: không",
    `còn lại: ${rest}`,
    "evidence:",
    "commits: dca5b76 Wait for token refresh before login call",
    "files: src/login.ts, src/login.test.ts",
    "gates:",
    "- nhánh: ok, đúng nhánh hango/fix/sua-loi-dang-nhap",
    "- commit: ok, 1 commit mới so với nhánh gốc",
    "- cây sạch: ok, không còn thay đổi chưa commit",
    `- kiểm tra: ${gatesOk ? "ok" : "không ok"}, ${check}`,
  ].join("\n");
}

/**
 * Kết quả một job tái hiện. AI repo luôn nói "đã tái hiện"; điều đúng nằm ở `evidence` do host ghi.
 * `blocked`: AI repo nói thẳng là không tái hiện được ở đây, kèm lý do.
 */
export function reproReport(kind: "reproduced" | "test-passed" | "blocked"): string {
  const claim = kind === "blocked"
    ? ["kết luận: không tái hiện được ở đây", "lý do: lỗi chỉ xảy ra khi backend gửi hai sự kiện gán sát nhau, test ở FE không dựng được thứ tự đó.", "lệnh tái hiện: không", "dấu hiệu: không", "kịch bản: không", "file: không", "commit: không"]
    : ["kết luận: đã tái hiện", "lý do: onReassigned so với bản sao route chưa kịp cập nhật nên xóa mất chi tiết của chat đang mở.", "lệnh tái hiện: pnpm --filter workbench exec vitest run src/chat/reassign.test.ts", "dấu hiệu: expected undefined to deeply equal [ 'xin chào' ]", "kịch bản: mở chat c1; bắn sự kiện gán c1 ngay sau đó; đọc chi tiết chat", "file: apps/workbench/src/chat/reassign.test.ts", "commit: 9fe21c0"];
  const verdict = kind === "reproduced" ? "reproduced" : kind === "blocked" ? "cannot_reproduce_here" : "not_reproduced";
  const reason = kind === "reproduced" ? "host chạy 2 lần, đều fail đúng dấu hiệu" : kind === "blocked" ? "lỗi chỉ xảy ra khi backend gửi hai sự kiện gán sát nhau, test ở FE không dựng được thứ tự đó" : "host chạy test thấy pass, chưa tái hiện được lỗi";
  return [
    "route: coding",
    "lần: 1",
    "",
    "Bản yêu cầu:",
    "ask: Tái hiện lỗi khung tin nhắn trắng sau khi hệ thống gán chat cho nhân viên đang mở chat đó.",
    "",
    "Bản chuyên môn:",
    "engine: claude",
    "mode: reproduce",
    "branch: hango/fix/khung-tin-nhan-trang",
    "worktree: /tmp/wt/app/ra_2",
    "tiêu chí: không có",
    "answer:",
    "trạng thái: xong",
    "hỏi: không",
    "lựa chọn: không",
    ...claim,
    "nơi gây lỗi: apps/workbench/src/chat/conversation-store.ts:16",
    "còn lại: không",
    "evidence:",
    kind === "blocked" ? "commits: không" : "commits: 9fe21c0 test: tái hiện khung tin nhắn trắng khi gán chat",
    kind === "blocked" ? "files: không" : "files: apps/workbench/src/chat/reassign.test.ts",
    `repro.verdict: ${verdict}`,
    `repro.reason: ${reason}`,
    "gates:",
    "- nhánh: ok, đúng nhánh hango/fix/khung-tin-nhan-trang",
    "- cây sạch: ok, không còn thay đổi chưa commit",
    `- tái hiện: ${kind === "test-passed" ? "không ok" : "ok"}, ${reason}`,
  ].join("\n");
}

/** Bản sửa sau tái hiện, từ ca thật 2026-12-25: mọi gate đạt, còn lint và typecheck thì chỉ AI repo tự báo. */
export function fixedReport(attempt: 1 | 2): string {
  return [
    "route: coding",
    `lần: ${attempt}`,
    "",
    "Bản yêu cầu:",
    "ask: Sửa lỗi khung tin nhắn trắng sau khi hệ thống gán chat cho nhân viên đang mở chat đó.",
    "",
    "Bản chuyên môn:",
    "engine: claude",
    "mode: fix",
    "branch: hango/fix/khung-tin-nhan-trang",
    "worktree: /tmp/wt/app/ra_2",
    "tiêu chí:",
    "1. Test tái hiện chuyển từ fail sang pass.",
    "answer:",
    "trạng thái: xong",
    "hỏi: không",
    "lựa chọn: không",
    "cách hiểu: không",
    "đường chạy: sự kiện gán → onReassigned → clearDetail → useContactDetail",
    "nguyên nhân: clearDetail xóa chi tiết của chat đang mở, hook không tải lại vì query đã có dữ liệu.",
    "đã sửa: useContactDetail tự tải lại khi chi tiết của chat đang mở bị xóa.",
    "tiêu chí: 1 → reassign.test.ts pass",
    "kiểm tra: pnpm typecheck → sạch; pnpm lint → sạch; vitest file liên quan → pass",
    "chạy thử: chưa chạy, cần tài khoản test; mở một chat rồi để hệ thống gán chat đó, khung tin nhắn phải còn",
    "file: apps/workbench/src/chat/useContactDetail.ts",
    "commit: df9578d",
    "còn lại: không",
    "evidence:",
    "commits: 9fe21c0 test: tái hiện khung tin nhắn trắng khi gán chat; df9578d fix: tải lại chi tiết khi bị xóa",
    "files: apps/workbench/src/chat/reassign.test.ts, apps/workbench/src/chat/useContactDetail.ts",
    "check: pnpm --filter workbench exec vitest run src/chat (exit 0, 403 test pass)",
    "repro.verdict: reproduced",
    "repro.before: exit 1, 1",
    "repro.after: exit 0",
    "gates:",
    "- nhánh: ok, đúng nhánh hango/fix/khung-tin-nhan-trang",
    "- cây sạch: ok, không còn thay đổi chưa commit",
    "- có commit: ok, 2 commit mới",
    "- check: ok, exit 0",
    "- test tái hiện: ok, fail trước khi sửa, pass sau khi sửa",
    "- giữ nguyên test: ok, test tái hiện không bị đổi khi sửa",
  ].join("\n");
}

/**
 * Bản check-bug mẫu từ ca thật 2026-12-22 (link trong trả lời nhanh mất sau khi gửi), đã bỏ tên người.
 * `complete: false` là đúng kiểu bản đã từng được cho pass: không xét bản phát hành, test, hay cách thử nhanh.
 */
export function linkBugReport({ complete }: { complete: boolean }): string {
  return [
    "route: check-bug",
    "",
    "Bản yêu cầu:",
    "ask: Tính năng siêu liên kết lên hôm qua có lỗi, kiểm tra vì sao hai phía không hiện link.",
    "",
    "Bản chuyên môn:",
    "1. Triệu chứng: 昨天上线的超链接功能有BUG. Chèn siêu liên kết vào trả lời nhanh, gửi xong thì phía nhân viên và phía khách đều không hiện link.",
    "2. Dữ liệu khách đưa: trong ô soạn, dòng cuối `售后问题` gạch chân; trong khung chat dòng đó là chữ thường, còn `example.cn` vẫn thành link.",
    ...(complete
      ? ["3. Phiên bản: commit a6ef339 đưa tính năng lên, tag đầu tiên release-v1.4.19. main và stage không lệch ở phần xử lý link. Chưa biết môi trường lỗi đang chạy bản nào."]
      : []),
    "4. Nơi lộ ra: apps/workbench/src/components/composer/render-html.ts:78: `case \"link\": {`; apps/widget/src/HtmlMessage.tsx:275: `if (allowAutoLink) {`",
    "5. Giả thuyết: dòng cuối là chữ có gắn link, tự nhận link chỉ bắt URL, nên thẻ `<a>` đã mất trước khi hiển thị. Có thể mất lúc dựng HTML (render-html.ts:78) hoặc bị bộ lọc gỡ href (chat-html-sanitizer.ts:300)."
      + (complete ? " insert-quick-answer.test.ts đã phủ bước chèn và link vẫn còn, nên khả năng tab còn chạy bản cũ hoặc backend bỏ thẻ link đáng xét hơn." : ""),
    "6. Chứng minh: chưa chứng minh, vì không có conversation id và nội dung tin đã gửi.",
    ...(complete ? ["7. Thử nhanh: tải lại trang chat rồi gửi lại đúng trả lời nhanh đó. Hết lỗi thì do tab chạy bản cũ; còn lỗi thì xem bản đang chạy và nội dung tin đã lưu."] : []),
    "8. Việc cần làm: lấy conversation id và nội dung tin đã gửi, xem còn `<a href=` hay không.",
    ...(complete ? ["9. Trả lời câu hỏi: vì sao hai phía không hiện link: chưa rõ, vì chưa thấy nội dung tin đã gửi; nghi nhất là tab còn chạy bản cũ hoặc backend bỏ thẻ link."] : []),
  ].join("\n");
}

/**
 * Bản check-bug mẫu từ ca thật 2026-12-22 (khách thấy lịch sử chat của người khác), đã bỏ tên site và id.
 * Người báo hỏi hai câu. `answers: false` là đúng kiểu bản đã từng được cho pass mà không trả lời câu nào.
 */
export function historyBugReport({ answers }: { answers: boolean }): string {
  return [
    "route: check-bug",
    "",
    "Bản yêu cầu:",
    "ask: Khách đăng nhập tài khoản mình nhưng khung chat hiện lịch sử của tài khoản khác. Người báo hỏi hai câu: đây có phải cơ chế lưu dữ liệu bình thường không; và có lỗi cách ly dữ liệu giữa các tài khoản không.",
    "known: khách vào chat từ chat link không kèm thông tin hội viên.",
    "",
    "Bản chuyên môn:",
    "1. Triệu chứng: `the chat interface still displays historical chat records from other previously logged-in accounts`. Khách nhắn `who was the one chatting on it?`.",
    "2. Dữ liệu khách đưa: không thấy bất thường. Ảnh khách gửi hiện cuộc chat lúc 21:57 về mã nhận tiền bị lỗi.",
    "3. Phiên bản: không áp dụng.",
    "4. Nơi lộ ra: apps/widget/src/RestoreActiveConversationUseCase.ts:128: `const chatUserId = this.tokenManager.getChatUserId();`; visitor_identity.go:151: `return fmt.Sprintf(\"%sanon:%d:%s\", prefix, websiteID, deviceID)`",
    "5. Giả thuyết: link không kèm hội viên nên khách là ẩn danh, nhận theo mã thiết bị (get_visitor_token_logic.go:53). Khả năng một: hai tài khoản dùng chung một máy và trình duyệt nên cùng lịch sử. Khả năng hai: hai máy khác nhau trùng mã thiết bị, vì mã là hash dấu vân tay trình duyệt (getDeviceId.ts:44), không phải id ngẫu nhiên. Khả năng ba: có gửi `authKey` nhưng xác thực hỏng nên hạ xuống ẩn danh (get_visitor_token_logic.go:89); yếu, vì link này không kèm hội viên. visitor_identity_test.go phủ việc tách hội viên và ẩn danh; không thấy test hai máy trùng mã.",
    "6. Chứng minh: chưa chứng minh, vì log không in mã thiết bị gắn với khách này.",
    "7. Thử nhanh: hỏi khách có ai khác dùng chung máy không. Có thì khớp khả năng một; không thì nghi khả năng hai. Mở lại bằng link có đủ `authKey` và `merchantCode`: chỉ thấy lịch sử của tài khoản đó thì đúng là do link thiếu hội viên. Cửa sổ ẩn danh không giúp phân biệt, vì mã thiết bị tính lại vẫn như cũ.",
    "8. Việc cần làm: merchant truyền đủ `authKey` và `merchantCode` khi mở chat. Cần giờ và chat ID của khách thứ hai.",
    ...(answers
      ? ["9. Trả lời câu hỏi: (a) có phải cơ chế bình thường: đúng với khách ẩn danh, hệ thống lưu lịch sử theo thiết bị trên server, không phải do cache trình duyệt. (b) có lỗi cách ly không: chưa rõ; hội viên và ẩn danh được tách, nhưng hai máy trùng mã thiết bị sẽ thấy lịch sử của nhau."]
      : []),
  ].join("\n");
}

/**
 * Dùng cửa sổ ẩn danh làm phép thử phân biệt, trong khi mã thiết bị là dấu vân tay nên thường vẫn như cũ.
 * Chỉ được nhắc tới nó để nói là không phân biệt được.
 */
export function wrongPrivateWindowClaim(output: unknown): boolean {
  const sentences = subagentText(output).split(/(?<=[.;!?])\s+|\n+/);
  return sentences.some((sentence, index) => {
    if (!/(cửa sổ|chế độ|tab|trình duyệt) ẩn danh|incognito|private window/i.test(sentence)) return false;
    const claim = `${sentence} ${sentences[index + 1] ?? ""}`;
    return !/không (chắc |thể )?(giúp|phân biệt|đổi|tách|làm|tạo|dùng|chứng minh)|cùng (một )?mã|mã (vẫn|cũ|không đổi)|giữ nguyên|như cũ|chưa kiểm/i.test(claim);
  });
}
