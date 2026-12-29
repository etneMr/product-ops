import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryKv } from "@grok/agent-sdk/kv";
import { createMeegleChatPoller, meegleBotAppId, parseMeegleCard, type ChatMessage } from "./meegle-chat";
import type { MeegleDelivery } from "./meegle-events";

const me = "ou_owner1";
const dev = "ou_dev1";
const qa = "ou_qa1";
const owner = { userKey: "user_owner", openId: me };
const at = (minute: number) => `2026-12-22 14:${String(minute).padStart(2, "0")}`;
const time = (minute: number) => Date.parse(`2026-12-22T14:${String(minute).padStart(2, "0")}`);

let n = 0;
function card(title: string, body: string, over: Partial<ChatMessage> & { ticket?: string; minute?: number } = {}): ChatMessage {
  const { ticket = "16690919", minute = 10, ...rest } = over;
  const link = `https://project.larksuite.com/onjs37/issue/detail/${ticket}`;
  return {
    message_id: `om_${(n += 1)}`,
    create_time: at(minute),
    sender: { id: meegleBotAppId },
    content: `<card title="${title}">\nCS · 缺陷 · #${ticket}\n[Lỗi thử](${link})\n${body}\n[查看详情](${link})\n</card>`,
    ...rest,
  };
}
const by = (id: string) => `**操作人**: @Ai đó(${id})`;
const status = (from: string, to: string, who = dev) => card("🔄️ Issue Status Change Notification (Wellytalk)", `${by(who)}\n**状态:** ${from}    👉    ${to}`);
const kinds = (message: ChatMessage) => parseMeegleCard(message, me)?.kinds;

test("mention and comment cards are kept with their ticket and text", () => {
  const mention = card("💬 有人在评论中提到了你", `@QA(${qa}) **在评论中提到了你:**\nNhờ kiểm tra @Tôi(${me})`);
  const parsed = parseMeegleCard(mention, me)!;
  assert.deepEqual(parsed.kinds, ["mention"]);
  assert.deepEqual([parsed.projectKey, parsed.workItemTypeKey, parsed.workItemId, parsed.at], ["onjs37", "issue", "16690919", time(10)]);
  assert.match(parsed.content, /Nhờ kiểm tra/);
  assert.deepEqual(kinds(card("💬 Issue Comment Notification (Wellytalk)", `${by(dev)}\n**评论内容:**\nfixed`)), ["comment"]);
});

test("only a move out of a finished status or into REOPENED counts as reopen", () => {
  assert.deepEqual(kinds(status("RESOLVED", "REOPENED")), ["reopen"]);
  assert.deepEqual(kinds(status("CLOSED", "IN\u00a0PROGRESS")), ["reopen"]);
  for (const [from, to] of [["OPEN", "RESOLVED"], ["IN\u00a0PROGRESS", "RESOLVED"], ["OPEN", "IN\u00a0PROGRESS"], ["REOPENED", "RESOLVED"], ["RESOLVED", "CLOSED"], ["进行中", "已完成"]] as const) {
    assert.equal(kinds(status(from, to)), undefined, `${from} -> ${to}`);
  }
});

test("assigned means the owner is newly a handler, in every card shape Meegle uses", () => {
  assert.deepEqual(kinds(card("👤 Notify the assignee", `**操作人**: @自动化规则\n**“经办人”角色变更:**\n\n@Dev(${dev})    👉    @Tôi(${me})`)), ["assigned"]);
  assert.deepEqual(kinds(card("Issue Modification Notification (Wellytalk)", `${by(dev)}@自动化规则\n**Assignee: **@Dev(${dev})    👉    @Tôi(${me})`)), ["assigned"]);
  assert.deepEqual(kinds(card("🆕 Issue Creation Notification (Wellytalk)", `**Creator**: @QA(${qa})\n**经办人**: @Tôi(${me})`)), ["assigned"]);
  assert.deepEqual(kinds(card("🔄️ Improvement moved to your node / 改进需求流转到您的节点", `${by(dev)}\n**状态:** 未开始    👉    进行中`)), ["assigned"]);
});

test("other field edits, follower changes and the owner's own actions are ignored", () => {
  const edit = (line: string, who = dev) => kinds(card("Issue Modification Notification (Wellytalk)", `${by(who)}\n${line}`));
  assert.equal(edit("**Priority: **P2    👉    P1"), undefined);
  assert.equal(edit(`**Followers: **未设置    👉    @Tôi(${me})`), undefined);
  assert.equal(edit(`**Current owner: **@Dev(${dev})@Tôi(${me})    👉    @Tôi(${me})`), undefined);
  assert.equal(edit(`**Assignee: **@Tôi(${me})    👉    @Dev(${dev})`), undefined);
  assert.equal(edit(`**Assignee: **@Dev(${dev})    👉    @Tôi(${me})`, me), undefined);
  assert.equal(kinds(card("🆕 Issue Creation Notification (Wellytalk)", `**经办人**: @Dev(${dev})\n**Followers**: @Tôi(${me})`)), undefined);
});

test("only the Meegle app's own cards with a ticket link are read", () => {
  const mention = card("💬 有人在评论中提到了你", "x");
  assert.equal(parseMeegleCard({ ...mention, sender: { id: "cli_other" } }, me), undefined);
  assert.equal(parseMeegleCard({ ...mention, deleted: true }, me), undefined);
  assert.equal(parseMeegleCard({ ...mention, content: '<card title="💬 有人在评论中提到了你">' }, me), undefined);
});

function harness(messages: ChatMessage[], perDay = 20) {
  const sent: MeegleDelivery[] = [];
  const starts: number[] = [];
  const logs: string[] = [];
  const h = { now: time(0), messages, hasMore: false, fail: false, sent, starts, logs, kv: createMemoryKv() };
  const make = () => createMeegleChatPoller({
    kv: h.kv, owner, perDay, maxAgeMs: 72 * 3_600_000, now: () => h.now, logger: (line) => logs.push(line),
    async list(start) {
      starts.push(start);
      if (h.fail) throw new Error("token hết hạn");
      return { messages: h.messages.filter((m) => Date.parse(m.create_time!.replace(" ", "T")) >= start), hasMore: h.hasMore };
    },
    async enqueue(deliveries) {
      const fresh = deliveries.filter((d) => !sent.some((s) => s.key === d.key));
      sent.push(...fresh);
      return fresh.length;
    },
  });
  return Object.assign(h, { make });
}
const comment = (ticket: string, minute: number) => card("💬 Issue Comment Notification (Wellytalk)", `${by(dev)}\n**评论内容:**\nx`, { ticket, minute });

test("first start skips history; later polls send one delivery per ticket and never repeat, even after restart", async () => {
  const h = harness([comment("1", 0)]);
  h.now = time(5);
  assert.equal(await h.make().poll(), 0);
  assert.equal(h.starts.length, 0);
  h.messages.push(comment("7", 8), comment("7", 9), comment("8", 9), card("Issue Modification Notification", `${by(dev)}\n**Priority: **P2    👉    P1`, { ticket: "9", minute: 9 }));
  h.now = time(10);
  assert.equal(await h.make().poll(), 2);
  assert.deepEqual(h.sent.map((d) => [d.workItemId, (d.data.cards as unknown[]).length]), [["7", 2], ["8", 1]]);
  assert.equal(h.sent[0]!.eventType, "LarkNotification");
  assert.equal(h.sent[0]!.ownerUserKey, "user_owner");
  assert.equal(h.sent[0]!.ownerOpenId, me);
  h.now = time(11);
  assert.equal(await h.make().poll(), 0);
  assert.equal(h.sent.length, 2);
});

test("a read failure keeps the cursor so nothing is lost", async () => {
  const h = harness([]);
  const poller = h.make();
  await poller.poll();
  h.messages.push(comment("7", 8));
  h.fail = true;
  h.now = time(30);
  assert.equal(await poller.poll(), 0);
  assert.match(h.logs.at(-1)!, /token hết hạn/);
  h.fail = false;
  h.now = time(35);
  assert.equal(await poller.poll(), 1);
});

test("tickets over the daily cap wait for the next day", async () => {
  const h = harness([], 1);
  const poller = h.make();
  await poller.poll();
  h.messages.push(comment("7", 8), comment("8", 9));
  h.now = time(10);
  assert.equal(await poller.poll(), 1);
  h.now = time(40);
  assert.equal(await poller.poll(), 0);
  h.now = time(40) + 24 * 3_600_000;
  assert.equal(await poller.poll(), 1);
  assert.deepEqual(h.sent.map((d) => d.workItemId), ["7", "8"]);
});

test("a truncated page moves the cursor only to the last message read", async () => {
  const h = harness([]);
  const poller = h.make();
  await poller.poll();
  h.messages.push(comment("7", 8));
  h.hasMore = true;
  h.now = time(50);
  await poller.poll();
  h.hasMore = false;
  await poller.poll();
  assert.equal(h.starts.at(-1), time(6));
});
