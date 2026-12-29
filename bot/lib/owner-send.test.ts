import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryKv } from "@grok/agent-sdk/kv";
import type { Cli } from "./mention-reply";
import { botSaid, findPlaces, hostTurn, ownerSaid, sendForOwner } from "./owner-send";

process.env.LARK_OWNER_OPEN_ID ??= "ou_owner";
const ok = (data: Record<string, unknown>) => ({ ok: true as const, data });
function lark(over: { external?: boolean; bot?: boolean } = {}) {
  const sent: string[][] = [];
  const cli: Cli = async (args) => {
    if (args[0] === "chats") return ok({ chat_mode: "p2p", external: over.external ?? false });
    if (args[0] === "+messages-search") return ok({ messages: over.bot ? [{}] : [] });
    if (args[0] === "+chat-messages-list") return ok({ messages: [{ message_id: "om_q", chat_id: "oc_n", content: "search khi nào lên?", sender: { id: "ou_n", name: "Do Thi Duc Nghia", sender_i18n_names: { en_us: "Bailey (Nghia)" } } }] });
    if (args[0] === "+messages-mget") return ok({ messages: [{ message_id: "om_x", chat_id: "oc_other", content: "x" }] });
    sent.push(args);
    return ok({ message_id: "om_new" });
  };
  return { cli, sent };
}
let n = 0;
const setup = () => ({ kv: createMemoryKv() as never, token: `dm:oc_dm:${(n += 1)}` });
const input = { chatId: "oc_n", replyTo: "om_q", text: "Mình đói rồi 😅" };

test("owner bảo gửi: lượt kiểm thấy lời owner và nơi nhận, gửi một lần", async () => {
  const { kv, token } = setup();
  const { cli, sent } = lark();
  await ownerSaid(kv, token, "om_1", "trả lời cô ấy là tôi đang đói", "Nghia hỏi khi nào search lên");
  await botSaid(kv, token, "om_1", "Bản nháp: Mình đói rồi 😅");
  await ownerSaid(kv, token, "om_2", "gửi đi");
  let asked = "";
  const model = async (_: string, request: string) => ((asked = request), "ok");
  const r = await sendForOwner({ kv, token, input, cli, model });
  assert.equal(r.ok && r.to, "chat riêng 1-1 với Do Thi Duc Nghia [Bailey (Nghia)]");
  assert.match(asked, /\[LỆNH\] OWNER: gửi đi/);
  assert.match(asked, /BOT: Bản nháp/);
  assert.deepEqual(sent[0]!.slice(0, 3), ["+messages-reply", "--message-id", "om_q"]);
  assert.equal((await sendForOwner({ kv, token, input, cli, model })).ok, true);
  assert.equal(sent.length, 1);
});

test("không gửi khi lượt không do owner nhắn, lượt kiểm giữ lại, hoặc owner đổi ý giữa chừng", async () => {
  const { kv, token } = setup();
  const { cli, sent } = lark();
  const yes = async () => "ok";
  assert.equal((await sendForOwner({ kv, token, input, cli, model: yes })).ok, false);
  const done = await ownerSaid(kv, token, "om_1", "gửi đi");
  for (const said of ["hold: chưa rõ gửi cho ai", "ok nhưng nên xem lại", ""]) assert.equal((await sendForOwner({ kv, token, input, cli, model: async () => said })).ok, false);
  const changed = await sendForOwner({ kv, token, input, cli, model: async () => { (await ownerSaid(kv, token, "om_2", "khoan đã"))(); return "ok"; } });
  assert.equal(changed.ok, false);
  // Lượt của owner còn chạy thì việc nền không làm mất quyền; chạy xong rồi thì mất.
  await hostTurn(kv, token);
  done();
  await hostTurn(kv, token);
  assert.equal((await sendForOwner({ kv, token, input, cli, model: yes })).ok, false);
  assert.equal(sent.length, 0);
});

test("chặn chat ngoài công ty, chat với bot, và replyTo thuộc cuộc chat khác", async () => {
  const { kv, token } = setup();
  await ownerSaid(kv, token, "om_1", "gửi đi");
  const model = async () => "ok";
  for (const over of [{ external: true }, { bot: true }]) {
    const { cli, sent } = lark(over);
    assert.equal((await sendForOwner({ kv, token, input, cli, model })).ok, false);
    assert.equal(sent.length, 0);
  }
  const { cli, sent } = lark();
  assert.equal((await sendForOwner({ kv, token, input: { ...input, replyTo: "om_x" }, cli, model })).ok, false);
  assert.equal(sent.length, 0);
});

test("findPlaces: thiếu quyền tìm người thì chỉ cách khác và vẫn trả nhóm", async () => {
  const r = await findPlaces("Nghia", async () => ok({ chats: [{ chat_id: "oc_g", name: "Nhóm Nghia" }] }), async () => ({ ok: false, error: "missing contact:user:search" }));
  assert.deepEqual(r.places, [{ name: "Nhóm Nghia", chatId: "oc_g", kind: "group" }]);
  assert.match(r.note!, /trả lời vào một tin/);
});
