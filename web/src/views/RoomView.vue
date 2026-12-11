<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import BotAvatar from "@/components/BotAvatar.vue";
import { AGENT_INPUT, COLUMNS, ENTRY, RUN_COLORS } from "@/data/room";
import { api } from "@/lib/api";
import { formatWhen } from "@/lib/format";
import { pushToast } from "@/lib/toast";
import type { AgentResult, BotSnapshot, RoomCard, SessionTrail, TraceTurn } from "@/types";

const route = useRoute();
const router = useRouter();
const cards = ref<RoomCard[]>([]);
const sessions = ref<SessionTrail[]>([]);
const states = ref<Record<string, string>>({});
const current = ref("all");
const picked = ref("");
const open = ref(false);
const tab = ref("ho-so");
const turnInput = ref("");
const turnLines = ref<string[]>([]);
const routeNow = ref("");
const trace = ref<TraceTurn[]>([]);
const traceTurn = ref(0);
const traceNote = ref("");
const traceWish = ref("");
const traceGrade = ref(0);
const ready = ref(false);

const byId = computed(() => new Map(cards.value.map((card) => [card.id, card])));
const card = computed(() => byId.value.get(picked.value));
const active = computed(() => (current.value === "all" ? undefined : sessions.value.find((row) => row.id === current.value)));
const activeColor = computed(() => {
  const index = sessions.value.findIndex((row) => row.id === current.value);
  return index < 0 ? "" : RUN_COLORS[index % RUN_COLORS.length];
});
const shownTurn = computed(() => trace.value.find((row) => row.index === traceTurn.value) ?? trace.value.at(-1));

function stepsOf(id: string): number[] {
  const names = active.value?.names ?? [];
  const steps: number[] = [];
  names.forEach((name, index) => {
    if (name === id) steps.push(index + 1);
  });
  return steps;
}

function marks(id: string) {
  if (active.value) return [];
  const hits: { id: string; color: string; title: string }[] = [];
  sessions.value.forEach((session, index) => {
    const steps = session.names.map((name, step) => (name === id ? step + 1 : 0)).filter((step) => step > 0);
    if (steps.length === 0) return;
    hits.push({
      id: session.id.slice(-4),
      color: RUN_COLORS[index % RUN_COLORS.length] ?? RUN_COLORS[0],
      title: `${steps.join("·")} · ${formatWhen(session.at)} · ${session.preview || "Không có chữ."}`,
    });
  });
  return hits.slice(0, 8);
}

const trailText = computed(() => {
  if (!active.value) return `Toàn bộ workflow · ${sessions.value.length ? `${sessions.value.length} phiên` : "chưa có phiên"}`;
  const names = active.value.names.map((id) => byId.value.get(id)?.label ?? id);
  return `${formatWhen(active.value.at)} · ${names.length ? names.join(" → ") : "Chưa gọi agent"}`;
});

async function loadCards() {
  const data = await api<{ cards: RoomCard[] }>("/map/board/home");
  cards.value = data.cards;
}

async function loadSessions() {
  const data = await api<{ sessions: SessionTrail[] }>("/map/trail");
  sessions.value = data.sessions;
  if (current.value !== "all" && !data.sessions.some((row) => row.id === current.value)) current.value = "all";
}

async function loadStates() {
  const data = await api<{ bots: BotSnapshot[] }>("/map/bots");
  states.value = Object.fromEntries(data.bots.map((bot) => [bot.id, bot.state]));
}

async function refresh() {
  await Promise.all([loadSessions().catch(() => undefined), loadStates().catch(() => undefined)]);
  if (open.value && current.value !== "all" && tab.value === "ho-so") await loadTurn();
}

function choose(id: string) {
  picked.value = id;
  tab.value = "ho-so";
  open.value = true;
  void loadTurn();
}

async function loadTurn() {
  routeNow.value = "";
  turnInput.value = "";
  turnLines.value = [];
  if (current.value === "all" || picked.value === "") return;
  try {
    const classify = await api<AgentResult>(`/map/turn?session=${encodeURIComponent(current.value)}&agent=classify`);
    routeNow.value = classify.route ?? "";
    const data = picked.value === "classify" ? classify : await api<AgentResult>(`/map/turn?session=${encodeURIComponent(current.value)}&agent=${encodeURIComponent(picked.value)}`);
    turnInput.value = data.input || "Phiên không còn tin người dùng.";
    turnLines.value = data.kind === "absent" ? (data.lines.length ? data.lines : ["Phiên này không gọi agent này."]) : data.lines;
  } catch {
    turnLines.value = ["Không đọc được phiên."];
  }
}

async function loadTrace() {
  trace.value = [];
  if (current.value === "all" || picked.value === "") return;
  const body = await api<{ turns: TraceTurn[] }>(`/map/trace?session=${encodeURIComponent(current.value)}`);
  trace.value = body.turns;
  traceTurn.value = body.turns.at(-1)?.index ?? 0;
}

async function saveCase(scope: "agent" | "session", agent: string) {
  if (traceGrade.value < 1) {
    pushToast("Chọn điểm từ 1 đến 5.", "bad");
    return;
  }
  try {
    const saved = await api<{ path?: string }>("/map/case", {
      method: "POST",
      body: JSON.stringify({
        session: current.value,
        turn: shownTurn.value?.index ?? traceTurn.value,
        scope,
        agent: agent || undefined,
        grade: traceGrade.value,
        note: traceNote.value,
        wish: traceWish.value,
      }),
    });
    pushToast(`Đã ghi ${saved.path || "hồ sơ"}.`, "ok");
  } catch (error) {
    pushToast(error instanceof Error ? error.message : "Chưa ghi được hồ sơ.", "bad");
  }
}

async function copyLog(text: string) {
  if (text.trim() === "") {
    pushToast("Log trống.", "bad");
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    pushToast("Đã chép log.", "ok");
  } catch {
    pushToast("Trình duyệt chặn clipboard.", "bad");
  }
}

watch(tab, (next) => {
  if (next === "trace-log") loadTrace().catch((error: unknown) => pushToast(error instanceof Error ? error.message : "Không đọc được log.", "bad"));
});

watch(current, () => {
  if (!open.value) return;
  void loadTurn();
  if (tab.value === "trace-log") loadTrace().catch((error: unknown) => pushToast(error instanceof Error ? error.message : "Không đọc được log.", "bad"));
});

let timer = 0;
onMounted(async () => {
  const legacy = route.query.id;
  if (typeof legacy === "string" && legacy !== "") {
    await router.replace({ path: `/agent/${legacy}` });
    return;
  }
  try {
    await loadCards();
  } catch (error) {
    pushToast(error instanceof Error ? error.message : "Không đọc được phòng.", "bad");
  }
  await refresh();
  ready.value = true;
  timer = window.setInterval(() => {
    if (!document.hidden) void refresh();
  }, 4000);
});
onUnmounted(() => window.clearInterval(timer));
</script>

<template>
  <div class="px-6 py-6 lg:px-10">
    <header class="border-b pb-4">
      <h1 class="text-2xl font-semibold">Phòng</h1>
      <p class="mt-1 text-sm text-muted-foreground">Sơ đồ phòng tiếp nhận. Chọn một phiên để thấy đường agent đã đi. Bấm một agent để xem việc nó làm, đầu vào, đầu ra, và trace.</p>
      <p class="mt-3 text-sm">{{ trailText }}</p>
    </header>
    <div class="mt-4 grid items-start gap-4 lg:grid-cols-[240px_minmax(0,1fr)]">
      <aside class="grid content-start gap-1 lg:sticky lg:top-6 lg:max-h-[calc(100vh-3rem)] lg:overflow-auto">
        <Button variant="outline" class="justify-start" :class="current === 'all' ? 'border-[#C4B5FD]! bg-[#F3F0FF]!' : ''" @click="current = 'all'">Toàn bộ workflow</Button>
        <p v-if="!ready" class="border border-dashed border-[#E6E7EB] p-4 text-center text-sm text-muted-foreground">Đang đọc phiên…</p>
        <p v-else-if="sessions.length === 0" class="border border-dashed border-[#E6E7EB] p-4 text-center text-sm text-muted-foreground">Chưa có phiên nào trên máy này.</p>
        <div
          v-for="(session, index) in sessions"
          :key="session.id"
          class="border border-[#E6E7EB] border-l-4 bg-white px-2 py-2 text-left text-sm hover:border-[#C4B5FD] hover:bg-[#F3F0FF]"
          :class="session.id === current ? 'bg-[#F3F4F6]' : ''"
          :style="{ borderLeftColor: RUN_COLORS[index % RUN_COLORS.length] }"
        >
          <button type="button" class="w-full text-left" @click="current = session.id">
            <span class="block text-xs text-muted-foreground">{{ formatWhen(session.at) }} · {{ session.id.slice(-6) }} <span v-if="session.running">· đang chạy</span></span>
            <span class="line-clamp-2">{{ session.preview || "Không có chữ." }}</span>
          </button>
          <RouterLink class="text-xs text-primary" :to="{ path: '/hoi-thoai', query: { session: session.id } }">Việc đã làm</RouterLink>
        </div>
      </aside>
      <div>
        <div class="grid gap-3 xl:grid-cols-4">
          <section v-for="column in COLUMNS" :key="column.kind" class="rounded-xl border bg-white p-3">
            <h2 class="text-sm font-semibold">{{ column.title }}</h2>
            <p v-if="column.kind === 'specialist' && routeNow" class="mt-1 text-xs text-primary">Phiên này chọn {{ routeNow }}.</p>
            <div class="mt-2 grid gap-2">
              <button
                v-for="agent in cards.filter((row) => row.kind === column.kind)"
                :key="agent.id"
                type="button"
                class="border bg-white px-2 py-2 text-left text-sm"
                :class="[
                  picked === agent.id ? 'border-[#6D4AFF] bg-[#F3F0FF]' : 'border-[#E6E7EB] hover:border-[#C4B5FD] hover:bg-[#F3F0FF]',
                  active && stepsOf(agent.id).length ? 'ring-2 ring-[#6D4AFF]' : active ? 'opacity-50' : '',
                ]"
                :style="active && stepsOf(agent.id).length ? { borderColor: activeColor } : undefined"
                @click="choose(agent.id)"
              >
                <span class="flex items-center gap-2">
                  <BotAvatar :id="agent.id" />
                  <span v-if="states[agent.id] === 'running'" class="size-2 rounded-full bg-[#16A34A]" title="Đang chạy" />
                  <span class="font-medium">{{ agent.label }}</span>
                  <span v-if="stepsOf(agent.id).length" class="ml-auto text-xs">{{ stepsOf(agent.id).join('·') }}</span>
                </span>
                <span class="mt-0.5 block text-xs text-muted-foreground">{{ agent.id }}</span>
                <span v-if="ENTRY[agent.id]" class="mt-1 block text-xs text-muted-foreground">{{ ENTRY[agent.id] }}</span>
                <span class="mt-1 flex flex-wrap gap-1">
                  <span v-for="mark in marks(agent.id)" :key="mark.id" class="rounded px-1 font-mono text-[10px] text-white" :style="{ background: mark.color }" :title="mark.title">{{ mark.id }}</span>
                </span>
              </button>
            </div>
          </section>
        </div>
        <section v-if="cards.some((row) => !row.inRoom)" class="mt-4 rounded-xl border p-3">
          <h2 class="text-sm font-semibold">Ngoài phòng</h2>
          <div class="mt-2 flex flex-wrap gap-2">
            <button
              v-for="agent in cards.filter((row) => !row.inRoom)"
              :key="agent.id"
              type="button"
              class="border bg-white px-3 py-2 text-left text-sm"
              :class="picked === agent.id ? 'border-[#6D4AFF] bg-[#F3F0FF]' : 'border-[#E6E7EB] hover:border-[#C4B5FD] hover:bg-[#F3F0FF]'"
              @click="choose(agent.id)"
            >
              <span class="inline-flex items-center gap-2 font-medium"><BotAvatar :id="agent.id" />{{ agent.label }}</span>
              <span class="ml-2 text-xs text-muted-foreground">{{ agent.id }}</span>
            </button>
          </div>
        </section>
      </div>
    </div>

    <Dialog :open="open" @update:open="open = $event">
      <DialogContent class="max-h-[88vh] overflow-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{{ card?.label }}</DialogTitle>
          <DialogDescription>{{ card?.inRoom ? "Trong phòng" : "Ngoài phòng" }} · {{ card?.id }}</DialogDescription>
        </DialogHeader>
        <RouterLink
          v-if="picked"
          class="text-sm text-[#6D4AFF] hover:underline"
          :to="`/agent/${picked}`"
          @click="open = false"
        >
          Trang quản lý
        </RouterLink>
        <Tabs v-model="tab">
          <TabsList>
            <TabsTrigger value="ho-so">Hồ sơ</TabsTrigger>
            <TabsTrigger value="trace-log">Trace log</TabsTrigger>
          </TabsList>
          <TabsContent value="ho-so" class="grid gap-3 pt-3">
            <section class="border border-[#E6E7EB] bg-white p-3">
              <h2 class="text-[11px] font-semibold tracking-wide text-[#6B7280] uppercase">Làm gì</h2>
              <p class="mt-2 text-sm">{{ card?.description || "Chưa có mô tả." }}</p>
              <p v-if="ENTRY[picked]" class="mt-2 text-sm text-[#6B7280]">{{ ENTRY[picked] }}</p>
            </section>
            <section class="border border-[#E6E7EB] bg-white p-3">
              <h2 class="text-[11px] font-semibold tracking-wide text-[#6B7280] uppercase">Chạy</h2>
              <p class="mt-2 text-sm"><span class="font-medium">Tool. </span>{{ card?.tools.join(", ") || "Không gọi." }}</p>
              <p class="mt-1 text-sm"><span class="font-medium">Skill. </span>{{ card?.skills.join(", ") || "Không nhắc." }}</p>
            </section>
            <section class="grid gap-3 sm:grid-cols-2">
              <div class="border border-[#E6E7EB] bg-white p-3">
                <h2 class="text-[11px] font-semibold tracking-wide text-[#6B7280] uppercase">Đầu vào</h2>
                <p class="mt-2 text-sm whitespace-pre-wrap">{{ AGENT_INPUT[picked] || "Tin người dùng và phần cửa ngõ đã xử lý." }}</p>
                <p class="mt-3 text-xs font-medium text-[#6B7280]">Phiên này</p>
                <p v-if="current === 'all'" class="mt-1 text-sm text-[#6B7280]">Chọn một phiên ở cột trái để xem đầu vào của lượt này.</p>
                <p v-else class="mt-1 text-sm whitespace-pre-wrap">{{ turnInput || "Chưa có đầu vào." }}</p>
              </div>
              <div class="border border-[#E6E7EB] bg-white p-3">
                <h2 class="text-[11px] font-semibold tracking-wide text-[#6B7280] uppercase">Đầu ra</h2>
                <pre class="mt-2 max-h-40 overflow-auto text-xs whitespace-pre-wrap">{{ card?.shape || "Chưa có khuôn kết quả." }}</pre>
                <p class="mt-3 text-xs font-medium text-[#6B7280]">Phiên này</p>
                <p v-if="current === 'all'" class="mt-1 text-sm text-[#6B7280]">Chọn một phiên ở cột trái để xem đầu ra của lượt này.</p>
                <p v-else class="mt-1 text-sm whitespace-pre-wrap">{{ turnLines.join("\n") || "Chưa có đầu ra." }}</p>
              </div>
            </section>
          </TabsContent>
          <TabsContent value="trace-log" class="grid gap-3 pt-3">
            <p v-if="current === 'all'" class="text-sm text-muted-foreground">Chọn một phiên ở cột trái, rồi mở tab này.</p>
            <template v-else-if="shownTurn">
              <div class="flex flex-wrap gap-1">
                <Button v-for="turn in trace" :key="turn.index" size="sm" :variant="turn.index === shownTurn.index ? 'default' : 'outline'" @click="traceTurn = turn.index">Lượt {{ turn.index }}</Button>
              </div>
              <section class="rounded-md border p-3">
                <h3 class="text-sm font-semibold">Cả phiên</h3>
                <p class="text-sm text-muted-foreground">{{ shownTurn.preview || "Không có chữ." }}</p>
                <pre class="mt-2 max-h-48 overflow-auto text-xs whitespace-pre-wrap">{{ shownTurn.log }}</pre>
                <Button size="sm" variant="outline" class="mt-2" @click="copyLog(shownTurn.log)">Chép log</Button>
                <div class="mt-3 flex flex-wrap items-center gap-1">
                  <Button v-for="grade in 5" :key="grade" size="sm" :variant="traceGrade === grade ? 'default' : 'outline'" @click="traceGrade = grade">{{ grade }}</Button>
                  <Button size="sm" @click="saveCase('session', '')">Ghi cả phiên</Button>
                </div>
                <Textarea v-model="traceNote" class="mt-2" rows="2" :placeholder="traceGrade && traceGrade <= 3 ? 'Điểm sai. Bắt buộc khi điểm từ 1 đến 3.' : 'Điểm sai, không bắt buộc.'" />
                <Textarea v-model="traceWish" class="mt-2" rows="2" placeholder="Output mong muốn, không bắt buộc." />
              </section>
              <section v-for="agent in shownTurn.agents" :key="agent.id" class="rounded-md border p-3" :class="agent.id === picked ? 'border-primary' : ''">
                <h3 class="text-sm font-semibold">{{ byId.get(agent.id)?.label || agent.id }}</h3>
                <pre class="mt-2 max-h-48 overflow-auto text-xs whitespace-pre-wrap">{{ agent.log }}</pre>
                <Button size="sm" variant="outline" class="mt-2" @click="copyLog(agent.log)">Chép log</Button>
                <Button size="sm" class="mt-2 ml-2" @click="saveCase('agent', agent.id)">Ghi agent này</Button>
              </section>
            </template>
            <p v-else class="text-sm text-muted-foreground">Phiên này chưa có lượt nào.</p>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  </div>
</template>
