import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createMemoryKv } from "@grok/agent-sdk/kv";
import { asksOwner, parseGrade, saveFeedback } from "./dm-feedback";
import { bindDm, botText, startDm, stopDm, wakeDm } from "./dm-listener";
import { larkDmSender } from "./report/deliver";

test("parseGrade nhận câu chấm rõ ràng", () => {
  assert.deepEqual(parseGrade(" Đúng rồi. "), { verdict: "dung", reason: "", explicit: false });
  assert.deepEqual(parseGrade("đúng".normalize("NFD")), { verdict: "dung", reason: "", explicit: false });
  assert.deepEqual(parseGrade("Sai"), { verdict: "sai", reason: "", explicit: false });
  assert.deepEqual(parseGrade("sai, vì nhầm repo\nphải là workbench"), { verdict: "sai", reason: "nhầm repo\nphải là workbench", explicit: false });
  assert.deepEqual(parseGrade("sai do: đọc bản cũ"), { verdict: "sai", reason: "đọc bản cũ", explicit: false });
  assert.deepEqual(parseGrade("/sai nhầm repo"), { verdict: "sai", reason: "nhầm repo", explicit: true });
  assert.deepEqual(parseGrade("/dung"), { verdict: "dung", reason: "", explicit: true });
});

test("parseGrade để yêu cầu đi tiếp tới bot", () => {
  for (const text of ["đúng, sửa đi", "sai repo rồi, làm lại đi", "sai ở đâu?", "sửa đi", "tái hiện", "không đúng", "saikhông", "/saigon", ""])
    assert.equal(parseGrade(text), undefined, text);
});

test("asksOwner: câu trả lời kết thúc bằng câu hỏi", () => {
  assert.equal(asksOwner("Đã xem.\nBạn muốn sửa ở repo nào? Trả lời đúng hoặc sai."), true);
  assert.equal(asksOwner(`Vì sao lỗi? ${"a".repeat(400)}`), false);
});

test("saveFeedback: chấm lại thay bản cũ, id lạ bị từ chối, token bị che", async () => {
  const dir = path.join(mkdtempSync(path.join(tmpdir(), "fb-")), "feedback");
  const item = { answerId: "om_a", gradeId: "om_g", gradedAt: "t", answer: "x", verdict: "dung" as const, reason: "", explicit: false };
  await saveFeedback(dir, item);
  const file = await saveFeedback(dir, { ...item, verdict: "sai", reason: "lộ u-abcdefghijkl" });
  const row = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  assert.equal(row.verdict, "sai");
  assert.equal(row.reason, "lộ [redacted]");
  assert.equal("explicit" in row, false);
  await assert.rejects(saveFeedback(dir, { ...item, answerId: "../x" }));
});

test("botText chỉ đọc tin do bot gửi", () => {
  const out = (type?: string) => JSON.stringify({ data: { messages: [{ message_id: "om_r", content: "<p>Báo cáo</p>", ...(type ? { sender: { sender_type: type } } : {}) }] } });
  assert.equal(botText(out("app"), "om_r"), "Báo cáo");
  assert.equal(botText(out("user"), "om_r"), undefined);
  assert.equal(botText(out(), "om_r"), undefined);
  assert.equal(botText("lỗi", "om_r"), undefined);
});

test("cả luồng: chấm không tốn lượt model, 'đúng' cho câu hỏi vẫn tới bot, máy thức thì đọc bù tin lỡ", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "grade-"));
  const owner = "ou_owner1";
  const file = (name: string) => path.join(dir, name);
  const user = (id: string, content: string, reply_to?: string) => ({ message_id: id, content, reply_to, deleted: false, msg_type: "text", sender: { id: owner, sender_type: "user" } });
  const list = (messages: object[]) => writeFileSync(file("list.json"), JSON.stringify({ ok: true, data: { messages } }));
  writeFileSync(file("sent"), "");
  writeFileSync(file("starts"), "");
  list([user("om_q", "điều tra")]);
  const fake = file("lark-cli");
  writeFileSync(fake, `#!/usr/bin/env node
const fs = require("fs"), a = process.argv.slice(2), dir = ${JSON.stringify(dir)};
if (a.includes("consume")) {
  fs.appendFileSync(dir + "/starts", "x");
  // Nghe lại sau khi thức: một DM mới tới trước khi đọc bù xong.
  if (fs.readFileSync(dir + "/starts", "utf8") === "xx") setTimeout(() => console.log(JSON.stringify({ message_id: "om_new", chat_id: "oc_dm", chat_type: "p2p", sender_id: "ou_owner1", sender_type: "user", message_type: "text", content: "tin mới", create_time: "1" })), 500);
  setInterval(() => {}, 1000);
}
else if (a.includes("+chat-messages-list")) {
  const start = a[a.indexOf("--start") + 1];
  fs.appendFileSync(dir + "/reads", start + "\\n");
  // Lần đọc đầu sau khi thức: chưa có mạng.
  if (fs.readFileSync(dir + "/reads", "utf8").trim().split("\\n").length === 2) { console.error("network down"); process.exit(1); }
  process.stdout.write(fs.readFileSync(dir + "/list.json"));
}
else if (a.includes("+messages-mget")) {
  const id = a[a.indexOf("--message-ids") + 1];
  process.stdout.write(JSON.stringify({ data: { messages: [{ message_id: id, content: id === "om_report" ? "Báo cáo incident" : "tin khác", sender: { sender_type: "app" } }] } }));
}
else if (a.includes("+messages-send")) {
  const key = a[a.indexOf("--idempotency-key") + 1];
  fs.appendFileSync(dir + "/sent", JSON.stringify(a) + "\\n");
  process.stdout.write(JSON.stringify({ ok: true, data: { message_id: "om_ans_" + key.replace(/-/g, "_") } }));
}
else process.exit(2);
`);
  chmodSync(fake, 0o755);
  const env = { LARK_CLI: process.env.LARK_CLI, LARK_OWNER_OPEN_ID: process.env.LARK_OWNER_OPEN_ID };
  process.env.LARK_CLI = fake;
  process.env.LARK_OWNER_OPEN_ID = owner;
  const kv = createMemoryKv();
  await kv.put("dm/last", { chatId: "oc_dm", at: Date.now() - 60_000 });
  const turns: string[] = [];
  const send = (async (_text: string, opts: { deliveryId: string }) => {
    turns.push(opts.deliveryId);
    return {
      id: "ses", coalesced: false,
      getEventStream: async () => new ReadableStream({ start: (c) => c.close() }),
      waitForCompletion: async () => ({ status: "finished", result: opts.deliveryId === "om_ask" ? "Bạn muốn sửa luôn không?" : "Lỗi ở cs-frontend." }),
    };
  }) as never;
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 300 && !ok(); i += 1) await new Promise((done) => setTimeout(done, 100));
  };
  const saved = file("feedback");
  const answered = (id: string) => readFileSync(file("sent"), "utf8").includes(`"dm-${id}-0"`);
  try {
    bindDm({ send, kv: kv as never, logger: () => {}, feedbackDir: saved });
    assert.equal((await startDm()).ok, true);
    await until(() => answered("om_q"));
    await until(() => readFileSync(file("starts"), "utf8") === "x");
    // Các tin dưới đến lúc máy sleep: lark-cli còn sống nhưng không báo gì.
    list([
      user("om_q", "điều tra"),
      user("om_g1", "sai, vì nhầm repo", "om_ans_dm_om_q_0"),
      user("om_g2", "đúng", "om_report"),
      user("om_ask", "xem giúp"),
      user("om_yes", "đúng", "om_ans_dm_om_ask_0"),
    ]);
    wakeDm(3_600_000);
    await until(() => answered("om_yes"));
    assert.equal(readFileSync(file("starts"), "utf8"), "xx");
    assert.deepEqual(turns, ["om_q", "om_new", "om_ask", "om_yes"]);
    // DM mới đã đẩy dm/last lên, nhưng lần thử lại vẫn đọc từ mốc trước lúc sleep.
    const reads = readFileSync(file("reads"), "utf8").trim().split("\n");
    assert.equal(reads.length, 3);
    assert.equal(reads[1], reads[2]);
    const row = JSON.parse(readFileSync(path.join(saved, "om_ans_dm_om_q_0.json"), "utf8")) as Record<string, unknown>;
    assert.deepEqual([row.verdict, row.reason, row.question, row.answer, row.sessionId], ["sai", "nhầm repo", "điều tra", "Lỗi ở cs-frontend.", "ses"]);
    assert.equal((JSON.parse(readFileSync(path.join(saved, "om_report.json"), "utf8")) as { answer: string }).answer, "Báo cáo incident");
    assert.equal(existsSync(path.join(saved, "om_ans_dm_om_ask_0.json")), false);
  } finally {
    await stopDm();
    for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test("larkDmSender: khóa dài của tin tiến độ và câu trả lời không trùng nhau", async () => {
  const fake = path.join(mkdtempSync(path.join(tmpdir(), "key-")), "lark-cli");
  // Trả lại chính khóa đã nhận làm id tin, như Lark: cùng khóa thì cùng một tin.
  writeFileSync(fake, `#!/usr/bin/env node
const a = process.argv.slice(2);
process.stdout.write(JSON.stringify({ ok: true, data: { message_id: a[a.indexOf("--idempotency-key") + 1] } }));
`);
  chmodSync(fake, 0o755);
  const old = process.env.LARK_CLI;
  process.env.LARK_CLI = fake;
  try {
    const send = larkDmSender("ou_owner1");
    const keyOf = async (key: string) => ((await send("x", key)) as { externalId?: string }).externalId!;
    const turn = "dm-mention-ask-om_x100b7c7a5f6d60a0ff715d00661985e";
    const keys = [await keyOf(`${turn}-p`), await keyOf(`${turn}-0`), await keyOf(`${turn}-1`)];
    assert.equal(new Set(keys).size, 3);
    assert.ok(keys.every((key) => key.length <= 50));
    assert.equal(await keyOf(`${turn}-0`), keys[1]);
    assert.equal(await keyOf("dm-om_a-0"), "dm-om_a-0");
  } finally {
    if (old === undefined) delete process.env.LARK_CLI; else process.env.LARK_CLI = old;
  }
});
