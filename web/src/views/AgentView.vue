<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import BotAvatar from "@/components/BotAvatar.vue";
import { AGENT_INPUT, BENCH_FIELDS, KIND_LABEL, RULES, benchMessage } from "@/data/room";
import { api } from "@/lib/api";
import { pushToast } from "@/lib/toast";
import type { CaseRow, PlanRow, RoomCard, TalkTranscript } from "@/types";

const route = useRoute();
const cards = ref<RoomCard[]>([]);
const ready = ref(false);
const tab = ref("ho-so");
const benchBody = ref("");
const benchRoom = ref("");
const benchOut = ref("");
const benchBusy = ref(false);
const labelDraft = ref("");
const notes = ref<CaseRow[]>([]);
const openPlan = ref("");
const showSettled = ref(false);
const pickedNotes = ref<string[]>([]);
const plans = ref<PlanRow[]>([]);
const showDone = ref(false);
const planBusy = ref(false);

const agentId = computed(() => (typeof route.params.id === "string" ? route.params.id : ""));
const card = computed(() => cards.value.find((row) => row.id === agentId.value));
const tuner = computed(() => agentId.value === "tuner");
const byId = computed(() => new Map(cards.value.map((row) => [row.id, row])));
const field = computed(() => BENCH_FIELDS[agentId.value] ?? { label: "Input của agent", placeholder: "Dán phần agent này nhận." });

async function loadCards() {
  const data = await api<{ cards: RoomCard[] }>("/map/board/home");
  cards.value = data.cards;
  labelDraft.value = card.value?.label ?? "";
}

async function saveLabel() {
  if (!card.value) return;
  try {
    const saved = await api<{ label: string }>("/map/label", {
      method: "POST",
      body: JSON.stringify({ id: card.value.id, label: labelDraft.value }),
    });
    const row = cards.value.find((item) => item.id === card.value?.id);
    if (row) row.label = saved.label;
    pushToast("Đã lưu tên.", "ok");
  } catch (error) {
    pushToast(error instanceof Error ? error.message : "Chưa lưu được tên.", "bad");
  }
}

async function waitReply(sessionId: string): Promise<string> {
  for (let i = 0; i < 60; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    try {
      const body = await api<TalkTranscript>(`/map/talk?session=${encodeURIComponent(sessionId)}`);
      if (body.status === "running" || body.waiting) continue;
      const says = body.items.filter((item) => item.kind === "say" && item.text);
      if (says.length) return says[says.length - 1]?.text ?? "";
      if (body.status === "failed") return "Phiên lỗi.";
      if (body.status === "cancelled") return "Đã dừng.";
      return "Không thấy câu trả lời.";
    } catch {
      return "Chưa đọc được phiên.";
    }
  }
  return "Vẫn đang chạy. Mở Hội thoại để xem tiếp.";
}

async function runBench(mode: "agent" | "room") {
  if (!card.value) return;
  const message = mode === "room" ? (field.value.room ? benchRoom.value.trim() : benchBody.value.trim()) : benchMessage(card.value.id, benchBody.value.trim());
  if ((mode === "agent" && benchBody.value.trim() === "") || message.trim() === "") {
    pushToast("Điền input trước khi chạy.", "bad");
    return;
  }
  benchBusy.value = true;
  benchOut.value = "Đang chạy…";
  try {
    const sent = await api<{ sessionId: string }>("/map/talk", { method: "POST", body: JSON.stringify({ message }) });
    benchOut.value = await waitReply(sent.sessionId);
  } catch (error) {
    benchOut.value = error instanceof Error ? error.message : "Chưa gửi được.";
    pushToast(benchOut.value, "bad");
  } finally {
    benchBusy.value = false;
  }
}

async function loadNotes() {
  if (agentId.value === "" || agentId.value === "tuner") return;
  const data = await api<{ notes: CaseRow[]; openPlan: string }>(`/map/cases?agent=${encodeURIComponent(agentId.value)}${showSettled.value ? "&all=1" : ""}`);
  notes.value = data.notes;
  openPlan.value = data.openPlan;
}

async function makePlan() {
  if (pickedNotes.value.length === 0) {
    pushToast("Chọn ít nhất một ghi chú.", "bad");
    return;
  }
  planBusy.value = true;
  try {
    const sent = await api<{ sessionId: string }>("/map/plan", {
      method: "POST",
      body: JSON.stringify({ agent: agentId.value, paths: pickedNotes.value }),
    });
    pushToast("Đang viết plan…", "ok");
    pushToast(await waitReply(sent.sessionId), "ok");
    await loadNotes();
  } catch (error) {
    pushToast(error instanceof Error ? error.message : "Chưa lập được plan.", "bad");
  } finally {
    planBusy.value = false;
  }
}

async function loadPlans() {
  const data = await api<{ plans: PlanRow[] }>(`/map/plans${showDone.value ? "?all=1" : ""}`);
  plans.value = data.plans;
}

async function approve(file: string) {
  planBusy.value = true;
  try {
    const sent = await api<{ sessionId: string }>("/map/plan/approve", { method: "POST", body: JSON.stringify({ file }) });
    pushToast(await waitReply(sent.sessionId), "ok");
    await loadPlans();
  } catch (error) {
    pushToast(error instanceof Error ? error.message : "Chưa duyệt được.", "bad");
  } finally {
    planBusy.value = false;
  }
}

async function markDone(file: string) {
  try {
    await api("/map/plan/done", { method: "POST", body: JSON.stringify({ file }) });
    pushToast("Đã ẩn plan và các ghi chú của nó.", "ok");
    await loadPlans();
  } catch (error) {
    pushToast(error instanceof Error ? error.message : "Chưa đánh dấu được.", "bad");
  }
}

function resetDrafts() {
  tab.value = "ho-so";
  benchBody.value = "";
  benchRoom.value = "";
  benchOut.value = "";
  notes.value = [];
  openPlan.value = "";
  pickedNotes.value = [];
  showSettled.value = false;
}

watch(tab, (next) => {
  if (next === "notes") loadNotes().catch((error: unknown) => pushToast(error instanceof Error ? error.message : "Không đọc được ghi chú.", "bad"));
  if (next === "plan") loadPlans().catch((error: unknown) => pushToast(error instanceof Error ? error.message : "Không đọc được plan.", "bad"));
});

watch(agentId, () => {
  resetDrafts();
  labelDraft.value = card.value?.label ?? "";
});

onMounted(async () => {
  try {
    await loadCards();
  } catch (error) {
    pushToast(error instanceof Error ? error.message : "Không đọc được hồ sơ.", "bad");
  } finally {
    ready.value = true;
  }
});
</script>

<template>
  <div class="px-6 py-6 lg:px-10">
    <header class="border-b border-[#E6E7EB] pb-4">
      <div class="flex items-center gap-3">
        <BotAvatar v-if="agentId" :id="agentId" />
        <div class="min-w-0">
          <h1 class="truncate text-2xl font-semibold">{{ card?.label || agentId || "Agent" }}</h1>
          <p class="mt-1 text-sm text-[#6B7280]">
            <template v-if="card">{{ card.inRoom ? `Trong phòng · ${KIND_LABEL[card.kind]}` : "Ngoài phòng" }} · {{ card.id }}</template>
            <template v-else-if="ready">Không thấy agent này trên phòng.</template>
            <template v-else>Đang đọc hồ sơ…</template>
          </p>
        </div>
      </div>
    </header>

    <p v-if="ready && !card" class="mt-6 border border-dashed border-[#E6E7EB] bg-white p-4 text-sm text-[#6B7280]">
      Chưa có hồ sơ cho {{ agentId }}.
    </p>

    <Tabs v-else-if="card" v-model="tab" class="mt-4">
      <TabsList>
        <TabsTrigger value="ho-so">Hồ sơ</TabsTrigger>
        <TabsTrigger v-if="!tuner" value="notes">Ghi chú</TabsTrigger>
        <TabsTrigger v-else value="plan">Plan</TabsTrigger>
      </TabsList>

      <TabsContent value="ho-so" class="grid gap-4 pt-4">
        <section class="border border-[#E6E7EB] bg-white p-3">
          <h2 class="text-[11px] font-semibold tracking-wide text-[#6B7280] uppercase">Làm gì</h2>
          <p class="mt-2 text-sm">{{ card.description || "Chưa có mô tả." }}</p>
          <ul v-if="RULES[card.kind]" class="mt-2 list-disc pl-5 text-sm">
            <li v-for="rule in RULES[card.kind]" :key="rule">{{ rule }}</li>
          </ul>
        </section>

        <section class="border border-[#E6E7EB] bg-white p-3">
          <h2 class="text-[11px] font-semibold tracking-wide text-[#6B7280] uppercase">Chạy</h2>
          <p class="mt-2 text-sm"><span class="font-medium">Tool. </span>{{ card.tools.join(", ") || "Không gọi." }}</p>
          <p class="mt-1 text-sm"><span class="font-medium">Skill. </span>{{ card.skills.join(", ") || "Không nhắc." }}</p>
          <p class="mt-1 text-sm"><span class="font-medium">MCP. </span>{{ card.mcp.join(", ") || "Không nhắc." }}</p>
          <p class="mt-1 text-sm"><span class="font-medium">lark-cli. </span>{{ card.larkCli }}</p>
          <ul class="mt-2 grid gap-1 text-sm">
            <li v-for="gate in card.gates" :key="gate.tool + gate.detail">
              <span class="mr-1 px-1.5 py-0.5 text-xs" :class="gate.open ? 'bg-[#DCFCE7] text-[#166534]' : 'bg-[#F3F4F6] text-[#6B7280]'">{{ gate.open ? "Mở" : "Chặn" }}</span>
              {{ gate.tool }} <span class="text-[#6B7280]">{{ gate.detail }}</span>
            </li>
            <li v-if="card.gates.length === 0" class="text-[#6B7280]">Không có cổng riêng.</li>
          </ul>
        </section>

        <section class="grid gap-3 border border-[#E6E7EB] bg-white p-3 lg:grid-cols-2">
          <div>
            <h2 class="text-[11px] font-semibold tracking-wide text-[#6B7280] uppercase">Đầu vào</h2>
            <p class="mt-2 text-sm whitespace-pre-wrap">{{ AGENT_INPUT[agentId] || "Tin người dùng và phần cửa ngõ đã xử lý." }}</p>
          </div>
          <div>
            <h2 class="text-[11px] font-semibold tracking-wide text-[#6B7280] uppercase">Đầu ra</h2>
            <pre class="mt-2 max-h-64 overflow-auto text-xs whitespace-pre-wrap">{{ card.shape || "Chưa có khuôn kết quả." }}</pre>
          </div>
        </section>

        <section v-if="tuner" class="border border-[#E6E7EB] bg-white p-3 text-sm text-[#6B7280]">
          <p>Tuner viết plan từ ghi chú. Không có ô thử. Mở tab Plan để duyệt.</p>
        </section>
        <section v-else-if="agentId === 'lark-relay'" class="border border-[#E6E7EB] bg-white p-3 text-sm text-[#6B7280]">
          Agent này không có ô thử riêng. Tin listener chạy cả phòng từ Hội thoại.
        </section>
        <section v-else class="border border-[#E6E7EB] bg-white p-3">
          <h2 class="text-[11px] font-semibold tracking-wide text-[#6B7280] uppercase">Ô thử</h2>
          <p class="mt-2 text-sm text-[#6B7280]">Chạy agent này chỉ giao đúng agent đang chọn. Chạy cả phòng đi từ cửa ngõ.</p>
          <label class="mt-3 grid gap-1 text-sm">{{ field.label }}
            <Textarea v-model="benchBody" rows="6" :placeholder="field.placeholder" />
          </label>
          <label v-if="field.room" class="mt-3 grid gap-1 text-sm">{{ field.room }}
            <Textarea v-model="benchRoom" rows="4" placeholder="Tin người dùng. Tin listener dùng ô này để thử gửi Lark." />
          </label>
          <div class="mt-3 flex gap-2">
            <Button size="sm" :disabled="benchBusy" @click="runBench('agent')">Chạy agent này</Button>
            <Button size="sm" variant="outline" :disabled="benchBusy" @click="runBench('room')">Chạy cả phòng</Button>
          </div>
          <pre v-if="benchOut" class="mt-3 overflow-auto bg-[#F3F4F6] p-3 text-xs whitespace-pre-wrap">{{ benchOut }}</pre>
        </section>

        <section class="border border-[#E6E7EB] bg-white p-3">
          <h2 class="text-[11px] font-semibold tracking-wide text-[#6B7280] uppercase">Prompt</h2>
          <pre class="mt-2 max-h-64 overflow-auto text-xs whitespace-pre-wrap">{{ card.prompt || "Chưa có instructions.md." }}</pre>
        </section>

        <ul class="list-disc border border-[#E6E7EB] bg-white p-3 pl-8 text-sm">
          <li v-for="hint in card.hints" :key="hint">{{ hint }}</li>
          <li v-if="card.hints.length === 0" class="list-none -ml-5 text-[#6B7280]">Không thấy lỗ nào trong khai báo.</li>
        </ul>

        <form class="flex flex-wrap items-end gap-2" @submit.prevent="saveLabel">
          <label class="grid gap-1 text-sm">Tên trên sơ đồ
            <Input v-model="labelDraft" maxlength="80" />
          </label>
          <Button type="submit" size="sm" variant="outline">Lưu tên</Button>
        </form>
      </TabsContent>

      <TabsContent value="notes" class="grid gap-3 pt-4">
        <p class="text-sm text-[#6B7280]">{{ openPlan ? `Plan đang mở ${openPlan}. Lập plan sẽ viết lại file đó.` : "Tick ghi chú của agent này rồi bấm Lập plan." }}</p>
        <div class="flex gap-2">
          <Button size="sm" :disabled="planBusy" @click="makePlan">Lập plan</Button>
          <Button size="sm" variant="outline" @click="showSettled = !showSettled; loadNotes()">{{ showSettled ? "Ẩn đã làm" : "Hiện đã làm" }}</Button>
        </div>
        <label v-for="note in notes" :key="note.path" class="flex gap-2 border border-[#E6E7EB] bg-white p-2 text-sm">
          <input v-model="pickedNotes" type="checkbox" :value="note.path" />
          <span>
            <span class="font-medium">{{ note.grade }} · {{ note.path }}</span>
            <span class="mt-1 block text-[#6B7280]">{{ note.wrong ? `Điểm sai: ${note.wrong}` : "Không có điểm sai." }}</span>
            <span class="block text-[#6B7280]">{{ note.wish ? `Mong muốn: ${note.wish}` : "Chưa có output mong muốn." }}</span>
          </span>
        </label>
        <p v-if="notes.length === 0" class="text-sm text-[#6B7280]">Chưa có ghi chú.</p>
      </TabsContent>

      <TabsContent value="plan" class="grid gap-3 pt-4">
        <Button size="sm" variant="outline" @click="showDone = !showDone; loadPlans()">{{ showDone ? "Ẩn đã làm" : "Hiện đã làm" }}</Button>
        <article v-for="plan in plans" :key="plan.path" class="border border-[#E6E7EB] bg-white p-3 text-sm">
          <h3 class="font-semibold">{{ byId.get(plan.agent)?.label || plan.agent }} · {{ plan.status === "approved" ? "Đã duyệt" : plan.status === "done" ? "Đã làm" : "Nháp" }}</h3>
          <p class="text-[#6B7280]">{{ plan.path }} · {{ plan.cases.length }} ghi chú</p>
          <details class="mt-2">
            <summary class="cursor-pointer">Đọc plan</summary>
            <pre class="mt-2 max-h-64 overflow-auto text-xs whitespace-pre-wrap">{{ plan.body || plan.preview }}</pre>
          </details>
          <div v-if="plan.status !== 'done'" class="mt-2 flex gap-2">
            <Button v-if="plan.status === 'draft'" size="sm" :disabled="planBusy" @click="approve(plan.path)">Duyệt</Button>
            <Button size="sm" variant="outline" @click="markDone(plan.path)">Đã làm</Button>
          </div>
        </article>
        <p v-if="plans.length === 0" class="text-sm text-[#6B7280]">Chưa có plan.</p>
      </TabsContent>
    </Tabs>
  </div>
</template>
