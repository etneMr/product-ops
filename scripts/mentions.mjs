// Thử phần đọc tin tag và soạn nháp mà không gửi gì: in ra terminal thay vì DM, không lưu trạng thái.
// usage: npm run mentions             10 tin tag gần nhất, đọc Lark thật
//        npm run mentions -- --cases  các tình huống tự soạn trong bot/lib/fixtures/mention-cases.json; thêm --attempts 2 để chạy lặp
import { readFileSync } from "node:fs";
import { createMemoryKv } from "@grok/agent-sdk/kv";
import { tsImport } from "tsx/esm/api";

const { askVerdict, claudeModel, mentionRequest, scanMentions } = await tsImport("../bot/lib/mention-reply.ts", import.meta.url);

if (process.argv.includes("--cases")) {
  const cases = JSON.parse(readFileSync(new URL("../bot/lib/fixtures/mention-cases.json", import.meta.url), "utf8"));
  const times = Number(process.argv[process.argv.indexOf("--attempts") + 1]) || 1;
  const queue = Array.from({ length: times }, () => cases).flat();
  const total = queue.length;
  let failed = 0;
  const worker = async () => {
    for (let c = queue.shift(); c; c = queue.shift()) {
      const tag = { messageId: `om_${c.id}`, chatId: "oc_x", chatName: "Nhóm dự án", senderName: "Bình", at: "2026-12-28T03:00:00.000Z", content: c.text };
      const before = (c.before ?? []).map((content, i) => ({ message_id: `om_b${i}`, create_time: "2026-12-28T02:00:00Z", content, sender: { id: "ou_c", name: "Chi" } }));
      let got;
      try {
        got = await askVerdict(claudeModel, mentionRequest(tag, before, "ou_owner", c.prd));
      } catch (error) {
        got = { verdict: `lỗi: ${error.message}` };
      }
      const ok = c.expect.includes(got.verdict) && (!c.draft || Boolean(got.reply?.trim()));
      if (!ok) failed += 1;
      console.log(`${ok ? "PASS" : "FAIL"}  ${c.id}  ${got.verdict}${got.reply ? `  «${got.reply}»` : ""}`);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  console.log(`\n${total - failed}/${total} đạt`);
  process.exit(failed ? 1 : 0);
}

const { resolveOwnerOpenId } = await tsImport("../bot/lib/report/deliver.ts", import.meta.url);
const owner = await resolveOwnerOpenId();
if (!owner) {
  console.error("Chưa biết open_id của owner. Chạy lark-cli auth login.");
  process.exit(2);
}
const summary = await scanMentions({
  kv: createMemoryKv(),
  owner,
  log: (line) => console.log(`· ${line}`),
  sendDm: async (text) => {
    console.log(`\n──────── DM sẽ gửi cho bạn ────────\n${text}\n`);
    return { ok: true };
  },
});
console.log(`\n${summary.found} tin tag gần nhất: ${summary.drafted} cần báo, ${summary.ignored} bỏ qua, ${summary.failed} lỗi. Chưa gửi gì.`);
