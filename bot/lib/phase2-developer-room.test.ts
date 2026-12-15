import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryKv } from "@grok/agent-sdk/kv";
import type { BugSignal, ConversationBatch, Incident } from "./contracts";
import { applyBatch, applyClassification, processChatPoll } from "./ingest-pipeline";
import { createIncidentStore } from "./incident-store";
import type { LarkRawMessage } from "./lark-normalize";
import type { FetchThreadPage } from "./thread-poll";

const PROJECTS = [
  { id: "checkout", keywords: ["checkout", "thanh toán"] },
  { id: "admin", keywords: ["admin portal"] },
  { id: "mobile", keywords: ["mobile app"] },
  { id: "realtime", keywords: ["thông báo realtime"] },
];

type ExpectedDecision = "open_incident" | "classify" | "no_work";
type Conversation = {
  id: string;
  root: string;
  replies?: string[];
  /** Product expectation. The test asserts it; a mismatch is a failure, not a recorded fact. */
  expected: ExpectedDecision;
  classification?: Pick<BugSignal, "classification" | "projectCandidates" | "confidence">;
};

type Group = {
  chatId: string;
  name: string;
  conversations: Conversation[];
};

const GROUPS: Group[] = [
  {
    chatId: "oc_backend",
    name: "Backend Developers",
    conversations: [
      {
        id: "sev1_checkout",
        root: "SEV1 production: checkout trả HTTP 503 Service Unavailable, toàn bộ thanh toán thất bại.",
        expected: "open_incident",
      },
      {
        id: "bug_realtime",
        root: "Thông báo realtime không hiển thị sau khi service reconnect.",
        expected: "classify",
        classification: {
          classification: "bug",
          projectCandidates: [{ project: "realtime", score: 0.9 }],
          confidence: 0.9,
        },
      },
      {
        id: "report_backend",
        root: "Báo cáo tuần backend: đã hoàn thành cache warming và giảm 18% thời gian phản hồi.",
        expected: "no_work",
      },
    ],
  },
  {
    chatId: "oc_mobile",
    name: "Mobile Developers",
    conversations: [
      {
        id: "bug_mobile",
        root: "Mobile app bị treo khi mở chi tiết đơn hàng lần thứ hai.",
        expected: "classify",
        classification: {
          classification: "bug",
          projectCandidates: [{ project: "mobile", score: 0.94 }],
          confidence: 0.92,
        },
      },
      {
        id: "feature_mobile",
        root: "Cần thêm tính năng lưu bộ lọc đơn hàng yêu thích trên mobile app.",
        expected: "no_work",
      },
      {
        id: "report_mobile",
        root: "Báo cáo release mobile 6.4: rollout 25%, crash-free rate đang ổn định.",
        expected: "no_work",
      },
    ],
  },
  {
    chatId: "oc_web",
    name: "Web Developers",
    conversations: [
      {
        id: "sev1_admin",
        root: "P0 production: admin portal gặp NullPointerException khi đăng nhập, toàn bộ operator bị chặn.",
        expected: "open_incident",
      },
      {
        id: "feature_admin",
        root: "Đề xuất tính năng export CSV theo múi giờ người dùng trên admin portal.",
        expected: "no_work",
      },
      {
        id: "architecture_question",
        root: "Mọi người chọn REST hay event stream cho luồng đồng bộ tồn kho?",
        expected: "no_work",
      },
    ],
  },
  {
    chatId: "oc_platform",
    name: "Platform and QA",
    conversations: [
      {
        id: "bug_unknown_project",
        root: "Người dùng báo bị lỗi màn hình trắng sau khi bấm Lưu, chưa rõ service nào phụ trách.",
        expected: "classify",
        classification: {
          classification: "uncertain",
          projectCandidates: [],
          confidence: 0.45,
        },
      },
      {
        id: "bug_in_reply",
        root: "QA checkout: kết quả regression sáng nay.",
        replies: ["Bước thanh toán cuối trả HTTP 500 Internal error với đơn có voucher."],
        expected: "open_incident",
      },
      {
        id: "ack_only",
        root: "ok cảm ơn nhé 👍",
        expected: "no_work",
      },
    ],
  },
];

function raw(id: string, content: string, threadId: string, minute: number): LarkRawMessage {
  return {
    message_id: id,
    msg_type: "text",
    content,
    create_time: `2026-12-15 09:${String(minute).padStart(2, "0")}`,
    thread_id: threadId,
    sender: { id: "ou_developer", name: "Developer", sender_type: "user" },
  };
}

test("Phase 2 simulates 12 developer conversations across four Lark groups", async () => {
  const store = createIncidentStore({ kv: createMemoryKv(), now: () => new Date("2026-12-15T03:00:00.000Z") });
  const threadMessages = new Map<string, LarkRawMessage[]>();
  const fetchThreadPage: FetchThreadPage = async (threadId) => ({
    messages: [...(threadMessages.get(threadId) ?? [])].reverse(),
    hasMore: false,
  });
  const batchesByConversation = new Map<string, ConversationBatch>();
  const conversationKeys = new Map<string, string>();
  const chatPages = new Map<string, LarkRawMessage[]>();
  let minute = 0;

  for (const group of GROUPS) {
    const chatMessages: LarkRawMessage[] = [];
    for (const conversation of group.conversations) {
      const threadId = `omt_${conversation.id}`;
      const root = raw(`om_${conversation.id}_root`, conversation.root, threadId, minute++);
      const replies = (conversation.replies ?? []).map((content, index) => {
        const reply = raw(`om_${conversation.id}_reply_${index + 1}`, content, threadId, minute++);
        delete reply.thread_id;
        return reply;
      });
      chatMessages.push(root);
      threadMessages.set(threadId, [root, ...replies]);
      conversationKeys.set(conversation.id, `thread:${group.chatId}:${threadId}`);
    }
    chatPages.set(group.chatId, chatMessages);

    const result = await processChatPoll({
      store,
      chatId: group.chatId,
      chatMessages,
      fetchThreadPage,
      projects: PROJECTS,
      now: new Date("2026-12-15T03:00:00.000Z"),
    });
    for (const batch of result.batches) batchesByConversation.set(batch.conversationKey, batch);
  }

  const actualCounts: Record<ExpectedDecision, number> = { open_incident: 0, classify: 0, no_work: 0 };
  const expectedCounts: Record<ExpectedDecision, number> = { open_incident: 0, classify: 0, no_work: 0 };
  const incidents: Incident[] = [];
  const wrong: string[] = [];

  for (const group of GROUPS) {
    for (const conversation of group.conversations) {
      expectedCounts[conversation.expected] += 1;
      const conversationKey = conversationKeys.get(conversation.id)!;
      const batch = batchesByConversation.get(conversationKey);
      const got: ExpectedDecision = batch?.decision === "open_incident" ? "open_incident" : batch?.decision === "classify" ? "classify" : "no_work";
      actualCounts[got] += 1;
      if (got !== conversation.expected) wrong.push(`${group.name}/${conversation.id}: expected ${conversation.expected}, got ${got}`);
      if (got === "no_work" || !batch) {
        assert.equal(await store.incidentFor(conversationKey), undefined, `${conversation.id} must not own an incident`);
        continue;
      }

      if (batch.decision === "open_incident") {
        incidents.push((await applyBatch(store, batch))!);
      } else if (conversation.classification) {
        const incident = await applyClassification(store, batch, {
          schemaVersion: 1,
          conversationKey,
          ...conversation.classification,
          features: batch.features,
          missing: conversation.classification.classification === "uncertain" ? ["project"] : [],
        });
        if (incident) incidents.push(incident);
      }
      await store.setBatchStatus(batch.batchKey, "done");
    }
  }

  assert.deepEqual(wrong, []);
  assert.deepEqual(expectedCounts, { open_incident: 3, classify: 3, no_work: 6 });
  assert.deepEqual(actualCounts, expectedCounts);
  assert.equal(incidents.filter((incident) => incident.state === "triaged").length, 5);
  assert.equal(incidents.filter((incident) => incident.state === "needs_input").length, 1);
  assert.equal(new Set(incidents.map((incident) => incident.incidentId)).size, 6);

  // Replay every group with the same pages: nothing new, no batch, no second incident.
  for (const group of GROUPS) {
    const replay = await processChatPoll({
      store,
      chatId: group.chatId,
      chatMessages: chatPages.get(group.chatId)!,
      fetchThreadPage,
      projects: PROJECTS,
      now: new Date("2026-12-15T03:30:00.000Z"),
    });
    assert.equal(replay.fresh, 0, `${group.name} replay ingested something new`);
    assert.equal(replay.batches.length, 0, `${group.name} replay created a batch`);
  }
  assert.equal((await store.listOpenBatches()).length, 0);
});
