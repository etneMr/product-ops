<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from "vue";
import { RouterLink, RouterView, useRoute, useRouter } from "vue-router";
import BotAvatar from "@/components/BotAvatar.vue";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { emptyPrefs, readPrefs, writePrefs, type SidebarPrefs } from "@/lib/sidebar";
import { toast } from "@/lib/toast";
import type { BotSnapshot, SessionTrail } from "@/types";

const route = useRoute();
const router = useRouter();
const bots = ref<BotSnapshot[]>([]);
const sessions = ref<SessionTrail[]>([]);
const menuOpen = ref(false);
const picker = ref(false);
const dragId = ref("");
const prefs = reactive<SidebarPrefs>(emptyPrefs());

const nav = [
  { to: "/", label: "Phòng" },
  { to: "/hoi-thoai", label: "Hội thoại" },
  { to: "/prd", label: "PRD" },
  { to: "/token", label: "Token" },
  { to: "/relay", label: "Relay" },
];

const fresh = computed(() => bots.value.filter((bot) => !prefs.known.includes(bot.id)));
const techRows = computed(() => {
  const byId = new Map(bots.value.map((bot) => [bot.id, bot]));
  const ids = prefs.order.filter((id) => byId.has(id) && prefs.known.includes(id) && !prefs.hidden.includes(id));
  for (const bot of bots.value) {
    if (prefs.known.includes(bot.id) && !prefs.hidden.includes(bot.id) && !ids.includes(bot.id)) ids.push(bot.id);
  }
  return ids.map((id) => byId.get(id)!);
});
const recent = computed(() => sessions.value);

function recentTitle(session: SessionTrail): string {
  const text = session.preview || "Không có chữ.";
  if (session.running) return `Đang chạy. ${text}`;
  if (session.confirm) return `Chờ xác nhận. ${text}`;
  return text;
}

function persist() {
  writePrefs(prefs);
}

function settle(ids: string[]) {
  if (prefs.known.length > 0 || ids.length === 0) return;
  prefs.known = [...ids];
  prefs.order = [...ids];
  prefs.hidden = [];
  persist();
}

async function loadBots() {
  try {
    const data = await api<{ bots: BotSnapshot[] }>("/map/bots");
    bots.value = data.bots;
    settle(data.bots.map((bot) => bot.id));
  } catch {
    /* giữ danh sách cũ khi server chưa lên */
  }
}

async function loadTrail() {
  try {
    const data = await api<{ sessions: SessionTrail[] }>("/map/trail");
    sessions.value = data.sessions;
  } catch {
    /* poll */
  }
}

function showBot(id: string) {
  if (!prefs.known.includes(id)) prefs.known.push(id);
  prefs.hidden = prefs.hidden.filter((item) => item !== id);
  if (!prefs.order.includes(id)) prefs.order.push(id);
  persist();
}

function hideBot(id: string) {
  if (!prefs.known.includes(id)) prefs.known.push(id);
  if (!prefs.hidden.includes(id)) prefs.hidden.push(id);
  persist();
}

function showAll() {
  for (const bot of bots.value) showBot(bot.id);
}

function hideAll() {
  for (const bot of bots.value) hideBot(bot.id);
}

function newChat() {
  menuOpen.value = false;
  picker.value = false;
  router.push({ path: "/hoi-thoai", query: { new: String(Date.now()) } });
}

function openPersonal() {
  menuOpen.value = false;
  router.push({ path: "/hoi-thoai" });
}

function dropOn(id: string) {
  if (dragId.value === "" || dragId.value === id) return;
  const next = techRows.value.map((bot) => bot.id);
  const from = next.indexOf(dragId.value);
  const to = next.indexOf(id);
  if (from < 0 || to < 0) return;
  next.splice(from, 1);
  next.splice(to, 0, dragId.value);
  const rest = prefs.order.filter((item) => !next.includes(item));
  prefs.order = [...next, ...rest];
  dragId.value = "";
  persist();
}

let timer = 0;
function onKey(event: KeyboardEvent) {
  if (event.key === "Escape") picker.value = false;
}
onMounted(() => {
  Object.assign(prefs, readPrefs());
  loadBots();
  loadTrail();
  timer = window.setInterval(() => {
    if (document.hidden) return;
    loadBots();
    loadTrail();
  }, 4000);
  window.addEventListener("keydown", onKey);
});
onUnmounted(() => {
  window.clearInterval(timer);
  window.removeEventListener("keydown", onKey);
});
</script>

<template>
  <div class="min-h-svh bg-[#F4F5F7] text-foreground">
    <header class="sticky top-0 z-40 flex h-12 items-center justify-between border-b border-[#E6E7EB] bg-white px-3 lg:hidden">
      <RouterLink to="/" class="text-sm font-semibold">product-ops</RouterLink>
      <Button variant="outline" size="sm" @click="menuOpen = !menuOpen">{{ menuOpen ? "Đóng" : "Menu" }}</Button>
    </header>
    <aside
      class="fixed inset-y-0 left-0 z-30 flex w-[280px] flex-col border-r border-[#E6E7EB] bg-white p-3"
      :class="menuOpen ? 'max-lg:top-12' : 'max-lg:hidden'"
    >
      <button
        type="button"
        class="mb-4 flex h-9 w-full items-center justify-center gap-2 border border-[#6D4AFF] bg-[#6D4AFF] px-2 text-sm font-medium text-white hover:bg-[#5b3df0]"
        @click="newChat"
      >
        <svg viewBox="0 0 12 12" class="pixel-sprite size-3" aria-hidden="true">
          <path d="M5 0h2v5h5v2H7v5H5V7H0V5h5z" fill="currentColor" />
        </svg>
        Hội thoại mới
      </button>

      <div class="min-h-0 flex-1 overflow-auto pr-1">
        <p class="px-2 text-[11px] font-semibold tracking-wide text-[#6B7280] uppercase">Cá nhân</p>
        <div
          v-if="!prefs.personalHidden"
          class="mt-1 grid grid-cols-[minmax(0,1fr)_16px] items-center hover:bg-[#F3F0FF]"
          :class="route.path === '/hoi-thoai' && route.query.session === undefined ? 'bg-[#F3F4F6]' : ''"
        >
          <button type="button" class="grid grid-cols-[32px_minmax(0,1fr)] items-center gap-2 px-2 py-1.5 text-left text-sm" @click="openPersonal">
            <BotAvatar id="personal" />
            <span class="truncate font-medium">Cá nhân</span>
          </button>
          <button
            type="button"
            class="size-2.5 justify-self-center bg-[#6D4AFF]"
            title="Ẩn khỏi sidebar"
            aria-label="Ẩn Cá nhân khỏi sidebar"
            @click="prefs.personalHidden = true; persist()"
          />
        </div>
        <button
          v-else
          type="button"
          class="mt-1 px-2 py-1.5 text-left text-xs text-[#6D4AFF]"
          @click="prefs.personalHidden = false; persist()"
        >
          Hiện Cá nhân
        </button>

        <div class="mt-4 flex items-center justify-between px-2">
          <p class="text-[11px] font-semibold tracking-wide text-[#6B7280] uppercase">Tech</p>
          <div class="flex items-center gap-1">
            <button
              v-if="fresh.length"
              type="button"
              class="font-pixel border border-[#6D4AFF] bg-[#F3F0FF] px-1.5 py-0.5 text-[10px] text-[#6D4AFF]"
              @click="picker = !picker"
            >
              {{ fresh.length }} new
            </button>
            <button
              type="button"
              class="border border-[#E6E7EB] px-1.5 py-0.5 text-[11px] text-[#6B7280] hover:bg-[#F3F0FF]"
              :aria-expanded="picker"
              aria-label="Hiện hoặc ẩn bot"
              @click="picker = !picker"
            >
              Hiện/ẩn
            </button>
          </div>
        </div>
        <div v-if="picker" class="mt-1 border border-[#E6E7EB] bg-white p-2">
          <p class="px-1 pb-2 text-xs text-[#6B7280]">Bot mới hiện badge. Bấm Hiện hoặc Ẩn để ghi nhớ trên máy này.</p>
          <div v-for="bot in bots" :key="bot.id" class="flex items-center justify-between gap-2 px-1 py-1 text-sm">
            <span class="flex min-w-0 items-center gap-2">
              <BotAvatar :id="bot.id" />
              <span class="truncate">{{ bot.label }}</span>
              <span v-if="!prefs.known.includes(bot.id)" class="font-pixel text-[10px] text-[#6D4AFF]">new</span>
            </span>
            <button
              type="button"
              class="shrink-0 border border-[#E6E7EB] px-2 py-1 text-xs hover:bg-[#F3F0FF]"
              :aria-label="`${prefs.hidden.includes(bot.id) || !prefs.known.includes(bot.id) ? 'Hiện' : 'Ẩn'} ${bot.label}`"
              @click="prefs.hidden.includes(bot.id) || !prefs.known.includes(bot.id) ? showBot(bot.id) : hideBot(bot.id)"
            >
              {{ prefs.hidden.includes(bot.id) || !prefs.known.includes(bot.id) ? "Hiện" : "Ẩn" }}
            </button>
          </div>
          <div class="mt-2 flex gap-2 border-t border-[#E6E7EB] pt-2">
            <button type="button" class="border border-[#E6E7EB] px-2 py-1 text-xs hover:bg-[#F3F0FF]" @click="showAll">Hiện hết</button>
            <button type="button" class="border border-[#E6E7EB] px-2 py-1 text-xs hover:bg-[#F3F0FF]" @click="hideAll">Ẩn hết</button>
          </div>
        </div>
        <ul class="mt-1 grid gap-0.5">
          <li v-for="bot in techRows" :key="bot.id">
            <RouterLink
              v-slot="{ href, navigate }"
              custom
              :to="{ path: `/agent/${bot.id}` }"
            >
              <a
                :href="href"
                draggable="true"
                class="grid grid-cols-[32px_minmax(0,1fr)_8px] items-center gap-2 px-2 py-1.5 text-sm hover:bg-[#F3F0FF]"
                :class="route.params.id === bot.id ? 'bg-[#F3F4F6] font-medium' : ''"
                :aria-current="route.params.id === bot.id ? 'page' : undefined"
                @click="navigate($event); menuOpen = false"
                @dragstart="dragId = bot.id"
                @dragover.prevent
                @drop.prevent="dropOn(bot.id)"
              >
                <BotAvatar :id="bot.id" />
                <span class="truncate">{{ bot.label }}</span>
                <span v-if="bot.state === 'running'" class="size-2 rounded-full bg-[#16A34A]" title="Đang chạy" />
              </a>
            </RouterLink>
          </li>
        </ul>
        <p v-if="techRows.length === 0" class="px-2 py-2 text-xs text-[#6B7280]">Mọi bot đang ẩn. Bấm Hiện hết để lấy lại.</p>

        <p class="mt-4 px-2 text-[11px] font-semibold tracking-wide text-[#6B7280] uppercase">Gần đây</p>
        <ul class="mt-1 grid">
          <li v-for="session in recent" :key="session.id" class="min-w-0">
            <RouterLink v-slot="{ href, navigate }" custom :to="{ path: '/hoi-thoai', query: { session: session.id } }">
              <a
                :href="href"
                class="flex min-w-0 items-center gap-2 px-2 py-1 text-sm hover:bg-[#F3F0FF]"
                :class="route.path === '/hoi-thoai' && route.query.session === session.id ? 'bg-[#F3F4F6] font-medium' : ''"
                :title="recentTitle(session)"
                :aria-label="recentTitle(session)"
                :aria-current="route.path === '/hoi-thoai' && route.query.session === session.id ? 'page' : undefined"
                @click="navigate($event); menuOpen = false"
              >
                <span v-if="session.running" class="inline-flex shrink-0 items-center gap-1 text-[10px] font-semibold text-[#16A34A]">
                  <span class="size-1.5 rounded-full bg-[#16A34A]" />
                  Chạy
                </span>
                <span v-else-if="session.confirm" class="inline-flex shrink-0 items-center gap-1 text-[10px] font-semibold text-[#B45309]">
                  <span class="size-1.5 bg-[#B45309]" />
                  Chờ
                </span>
                <span class="min-w-0 flex-1 truncate">{{ session.preview || "Không có chữ." }}</span>
              </a>
            </RouterLink>
          </li>
          <li v-if="recent.length === 0" class="px-2 py-2 text-xs text-[#6B7280]">Chưa có hội thoại.</li>
        </ul>
      </div>

      <nav class="mt-3 grid grid-cols-2 gap-1 border-t border-[#E6E7EB] pt-3">
        <RouterLink
          v-for="item in nav"
          :key="item.to"
          :to="item.to"
          class="px-2 py-2 text-sm hover:bg-[#F3F0FF]"
          :class="route.path === item.to ? 'bg-[#F3F0FF] font-medium text-[#6D4AFF]' : ''"
          @click="menuOpen = false"
        >
          {{ item.label }}
        </RouterLink>
      </nav>
    </aside>
    <main class="lg:pl-[280px]">
      <RouterView />
    </main>
    <div
      v-if="toast"
      class="fixed right-4 bottom-4 z-50 max-w-sm border bg-white px-3 py-2 text-sm"
      :class="toast.tone === 'bad' ? 'border-red-300 text-red-700' : toast.tone === 'ok' ? 'border-[#16A34A]' : 'border-[#E6E7EB]'"
      role="status"
    >
      {{ toast.text }}
    </div>
  </div>
</template>
