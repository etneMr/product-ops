import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryKv } from "@grok/agent-sdk/kv";
import { createIncidentStore } from "./incident-store";
import { dmToken, findingsOf, isProgress, linkTopic, openTopic, setOpenTopic, topicContext, topicLink, topicOfToken } from "./dm-topic";

const line = (type: string, data: object) => JSON.stringify({ type, data });

test("findingsOf giữ tin gốc và bản điều tra cuối, bỏ classify, judge, output", () => {
  const text = findingsOf([
    line("message.received", { text: "message_id: om_src\n对话ID：2137900549475033088" }),
    line("subagent.called", { callId: "a", name: "classify" }),
    line("message.completed", { parentCallId: "a", text: "route: check-bug" }),
    line("subagent.called", { callId: "b", name: "check-bug" }),
    line("message.completed", { parentCallId: "b", text: "bản một" }),
    line("subagent.called", { callId: "c", name: "check-bug" }),
    line("message.completed", { parentCallId: "c", text: "bản hai: Grafana không tới được" }),
    line("message.completed", { text: "câu cuối" }),
    "dòng hỏng",
  ].join("\n"));
  assert.match(text, /2137900549475033088[\s\S]*### Bản của check-bug\nbản hai/);
  assert.doesNotMatch(text, /route:|bản một|câu cuối/);
});

test("bản điều tra chỉ kèm lượt đầu của phiên chủ đề, và kèm lại sau /start", async () => {
  const kv = createMemoryKv();
  await linkTopic(kv, "om_dm", { topic: "om_src", context: "đã thử log" });
  const link = await topicLink(kv, "om_dm");
  const token = dmToken("oc_dm", 0, link!.topic);
  assert.match((await topicContext(kv, token, link)) ?? "", /<ban_dieu_tra>\nđã thử log/);
  assert.equal(await topicContext(kv, token, link), undefined);
  assert.ok(await topicContext(kv, dmToken("oc_dm", 1, link!.topic), link));
  assert.equal(await topicLink(kv, "om_other"), undefined);
});

test("chủ đề đang mở theo từng phiên /start; token đọc ngược ra chủ đề", async () => {
  const kv = createMemoryKv();
  await setOpenTopic(kv, "oc_dm", 0, "om_src");
  assert.deepEqual([await openTopic(kv, "oc_dm", 0), await openTopic(kv, "oc_dm", 1)], ["om_src", ""]);
  assert.deepEqual([topicOfToken(dmToken("oc_dm", 0, "om_src")), topicOfToken(dmToken("oc_dm", 0))], ["om_src", ""]);
  assert.ok(isProgress("Đang làm:\n… room map") && isProgress("Xong sau 18s · 4 bước") && !isProgress("Chưa rõ vì sao"));
});

test("trả lời vào thẻ incident: có tin gốc và các bước đã kiểm tra, kể cả bước lỗi", async () => {
  const kv = createMemoryKv();
  const store = createIncidentStore({ kv });
  const at = "2026-12-29T14:00:00.000Z";
  await store.ingest({ schemaVersion: 1, chatId: "oc_g", messageId: "om_src", sender: { id: "ou_a", name: "Danny", type: "user" }, createdAt: at, updatedAt: at, messageType: "text", content: "对话ID：2137900549475033088", resources: [], deleted: false, edited: false, ingestedAt: at });
  const { incident } = await store.openIncident("msg:oc_g:om_src", { actor: "test", reason: "test" });
  await store.addIncidentMessages(incident.incidentId, "oc_g", ["om_src"]);
  await store.saveEvidence({ schemaVersion: 1, evidenceId: "ev_1", type: "grafana", source: "loki", retrievedAt: at, excerpt: "không tới được", provenance: "test", status: "error" });
  await store.attachEvidence(incident.incidentId, ["ev_1"], (await store.getIncident(incident.incidentId))!.stateVersion);
  const text = await topicContext(kv, "dm:oc_dm:0:x", { topic: incident.incidentId, incidentId: incident.incidentId });
  assert.match(text ?? "", /Danny \(om_src, oc_g\): 对话ID：2137900549475033088[\s\S]*ev_1 grafana \[error\] loki: không tới được/);
});
