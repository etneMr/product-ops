<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { RouterLink } from "vue-router";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { formatStamp } from "@/lib/format";
import { pushToast } from "@/lib/toast";
import type { RelayChat, RelayDirectory, RelayPhase, RelayStatus } from "@/types";

const status = ref<RelayStatus | null>(null);
const directory = ref<RelayDirectory>({ chats: [], subscriptions: [] });
const selected = ref<string[]>([]);
const filter = ref("");
const show = ref("all");
const follow = ref(true);
const message = ref("");
const chatsReady = ref(false);
const logBox = ref<HTMLElement | null>(null);

const phaseLabel: Record<RelayPhase, string> = { stopped: "Đã tắt", starting: "Đang đọc lần đầu", ready: "Đang nghe", exited: "Lỗi" };
const statusLabel = { queued: "Chờ", running: "Đang tóm tắt", sent: "Đã gửi", skipped: "Bỏ qua", failed: "Lỗi" };
const modeLabel: Record<string, string> = { group: "Nhóm", p2p: "Chat riêng", topic: "Chủ đề" };

const running = computed(() => status.value?.phase === "starting" || status.value?.phase === "ready");
const waiting = computed(() => status.value?.phase === "exited" && status.value.retryAt);
const phaseText = computed(() => {
  if (!status.value) return "…";
  return waiting.value ? "Đang chờ thử lại" : phaseLabel[status.value.phase] || status.value.phase;
});

const chatSummary = computed(() => {
  const subs = status.value?.subscriptions ?? [];
  if (subs.length === 0) return "chưa có cuộc hội thoại nào được theo dõi";
  if (subs.length === 1) return subs[0]?.name || subs[0]?.chatId || "";
  return `${subs.length} cuộc hội thoại đang theo dõi`;
});

const intervalText = computed(() => {
  const ms = status.value?.intervalMs ?? 0;
  return ms >= 60000 ? `mỗi ${Math.round(ms / 60000)} phút` : `mỗi ${Math.round(ms / 1000)} giây`;
});

type Row = RelayChat & { subscribed: boolean };

const allRows = computed<Row[]>(() => {
  const subs = directory.value.subscriptions ?? [];
  const subscribed = new Set(subs.map((chat) => chat.chatId));
  const listed = new Set(directory.value.chats.map((chat) => chat.chatId));
  const extra = subs.filter((chat) => !listed.has(chat.chatId));
  return [...extra, ...directory.value.chats]
    .map((chat) => ({ ...chat, subscribed: subscribed.has(chat.chatId) }))
    .sort((a, b) => Number(b.subscribed) - Number(a.subscribed));
});

const visibleRows = computed(() => {
  const q = filter.value.trim().toLowerCase();
  return allRows.value.filter((chat) => {
    if (show.value === "subscribed" && !chat.subscribed) return false;
    if ((show.value === "group" || show.value === "p2p") && chat.mode !== show.value) return false;
    return q === "" || chat.name.toLowerCase().includes(q) || chat.chatId.toLowerCase().includes(q);
  });
});

function logClass(line: string): string {
  if (/lỗi|error|"ok":false/i.test(line)) return "text-red-300";
  if (/đang đọc|đã gửi|tin mới|đọc được|theo dõi/i.test(line)) return "text-emerald-300";
  return "";
}

async function refresh() {
  try {
    const next = await api<RelayStatus>("/lark-relay/status");
    const atBottom = logBox.value ? logBox.value.scrollHeight - logBox.value.scrollTop - logBox.value.clientHeight < 30 : true;
    status.value = next;
    const ids = (list: RelayChat[]) => list.map((chat) => chat.chatId).join(",");
    if (ids(next.subscriptions) !== ids(directory.value.subscriptions)) directory.value.subscriptions = next.subscriptions;
    if (follow.value || atBottom) {
      requestAnimationFrame(() => {
        if (logBox.value) logBox.value.scrollTop = logBox.value.scrollHeight;
      });
    }
  } catch {
    /* poll */
  }
}

async function control(action: string) {
  if (action === "stop" && !window.confirm("Tắt relay? Tin mới trong nhóm sẽ không được tóm tắt cho tới khi bật lại.")) return;
  message.value = "";
  try {
    const data = await api<{ status: RelayStatus; error?: string }>(`/lark-relay/control/${action}`, { method: "POST", body: "{}" });
    status.value = data.status;
    const done: Record<string, string> = { start: "Đã bật relay.", stop: "Đã tắt relay.", restart: "Đã khởi động lại.", check: "Đã kiểm tra quyền.", clear: "Đã xóa log." };
    pushToast(done[action] || "Xong.", "ok");
  } catch (error) {
    message.value = error instanceof Error ? error.message : "Không gọi được server.";
  }
}

async function chatAction(action: string, chatIds: string[] | null) {
  message.value = "";
  try {
    const data = await api<{ directory?: RelayDirectory; status?: RelayStatus }>(`/lark-relay/chats/${action}`, {
      method: "POST",
      body: JSON.stringify(chatIds ? { chatIds } : {}),
    });
    if (data.directory) directory.value = data.directory;
    if (data.status) status.value = data.status;
    for (const id of chatIds ?? []) selected.value = selected.value.filter((item) => item !== id);
    const done: Record<string, string> = { refresh: "Đã lấy danh sách hội thoại.", subscribe: "Đã theo dõi.", unsubscribe: "Đã bỏ theo dõi." };
    pushToast(done[action] || "Xong.", "ok");
  } catch (error) {
    message.value = error instanceof Error ? error.message : "Không gọi được server.";
  }
}

function toggle(id: string, on: boolean) {
  selected.value = on ? [...new Set([...selected.value, id])] : selected.value.filter((item) => item !== id);
}

function toggleAll(on: boolean) {
  const ids = visibleRows.value.map((row) => row.chatId);
  selected.value = on ? [...new Set([...selected.value, ...ids])] : selected.value.filter((id) => !ids.includes(id));
}

let timer = 0;
onMounted(async () => {
  await refresh();
  try {
    directory.value = await api<RelayDirectory>("/lark-relay/chats");
  } catch {
    /* danh sách lấy khi bấm */
  } finally {
    chatsReady.value = true;
  }
  timer = window.setInterval(() => {
    if (!document.hidden) refresh();
  }, 2000);
});
onUnmounted(() => window.clearInterval(timer));
</script>

<template>
  <div class="px-6 py-6 lg:px-10">
    <header class="flex flex-wrap items-end justify-between gap-4 border-b pb-4">
      <div>
        <h1 class="text-2xl font-semibold">Lark relay</h1>
        <p class="mt-2"><Badge :variant="running ? 'default' : 'secondary'">{{ phaseText }}</Badge></p>
        <p class="mt-2 max-w-3xl text-sm text-muted-foreground">
          Đọc <strong>{{ chatSummary }}</strong> bằng user token {{ intervalText }}. Mỗi tin mới đi qua classify rồi output. output gọi relay-forward để bot gửi bản tóm tắt cho bạn. Khởi động lại để đọc ngay.
        </p>
      </div>
      <div class="flex flex-wrap gap-2">
        <Button :variant="running ? 'outline' : 'default'" @click="control(running ? 'stop' : 'start')">{{ running ? "Tắt relay" : "Bật relay" }}</Button>
        <Button variant="outline" @click="control('restart')">Khởi động lại</Button>
        <Button variant="outline" @click="control('check')">Kiểm tra quyền</Button>
      </div>
    </header>
    <p v-if="message" class="mt-4 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800" role="alert">{{ message }}</p>
    <dl class="mt-5 grid gap-3 sm:grid-cols-4">
      <div class="rounded-xl bg-sky-50 p-4"><dt class="text-sm">Tin nhận</dt><dd class="text-xl font-semibold">{{ status?.received ?? 0 }}</dd></div>
      <div class="rounded-xl bg-emerald-50 p-4"><dt class="text-sm">Đã gửi</dt><dd class="text-xl font-semibold">{{ status?.sent ?? 0 }}</dd></div>
      <div class="rounded-xl bg-orange-50 p-4"><dt class="text-sm">Gửi lỗi</dt><dd class="text-xl font-semibold">{{ status?.failed ?? 0 }}</dd></div>
      <div class="rounded-xl bg-stone-100 p-4"><dt class="text-sm">Tin gần nhất</dt><dd class="text-xl font-semibold">{{ status?.lastEventAt ? formatStamp(status.lastEventAt) : "—" }}</dd></div>
    </dl>
    <div class="mt-6 grid gap-6 xl:grid-cols-12">
      <section class="rounded-xl border p-4 xl:col-span-5">
        <h2 class="font-semibold">Trạng thái</h2>
        <p class="mt-3 flex flex-wrap items-center gap-2 rounded-md border bg-[#f7f8fa] px-3 py-2 text-sm">
          <Badge :variant="status?.check && status.check.userReady && status.check.canRead ? 'default' : 'secondary'">
            {{ status?.check ? (status.check.userReady && status.check.canRead ? "Đọc được" : "Cần xử lý") : "Chưa kiểm tra" }}
          </Badge>
          <span>{{ status?.check?.detail || "Bấm Kiểm tra quyền để xem user token còn đọc được nhóm không." }}</span>
        </p>
        <dl v-if="status" class="mt-3 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 text-sm">
          <dt class="border-b py-2 text-muted-foreground">Đang theo dõi</dt>
          <dd class="border-b py-2">{{ status.subscriptions.map((chat) => chat.name || chat.chatId).join(", ") || "—" }}</dd>
          <dt class="border-b py-2 text-muted-foreground">Danh tính</dt>
          <dd class="border-b py-2 font-mono text-xs">{{ status.identity }} token</dd>
          <dt class="border-b py-2 text-muted-foreground">Bắt đầu</dt>
          <dd class="border-b py-2 font-mono text-xs">{{ formatStamp(status.startedAt) }}</dd>
          <dt class="border-b py-2 text-muted-foreground">Sẵn sàng</dt>
          <dd class="border-b py-2 font-mono text-xs">{{ formatStamp(status.readyAt) }}</dd>
          <dt class="border-b py-2 text-muted-foreground">Lần đọc gần nhất</dt>
          <dd class="border-b py-2 font-mono text-xs">{{ formatStamp(status.lastPollAt) }}</dd>
          <dt class="border-b py-2 text-muted-foreground">Lần đọc tiếp theo</dt>
          <dd class="border-b py-2 font-mono text-xs">{{ status.nextPollAt ? formatStamp(status.nextPollAt) : running ? "đang đọc…" : "—" }}</dd>
          <dt class="border-b py-2 text-muted-foreground">Lỗi gần nhất</dt>
          <dd class="border-b py-2 font-mono text-xs" :class="status.lastError ? 'text-red-700' : ''">{{ status.lastError || "—" }}</dd>
          <dt class="py-2 text-muted-foreground">Tự bật khi chạy</dt>
          <dd class="py-2 font-mono text-xs">{{ status.autoStart ? "có (LARK_RELAY_LISTEN=1)" : "không" }}</dd>
        </dl>
      </section>
      <section class="xl:col-span-7">
        <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 class="font-semibold">Terminal</h2>
          <div class="flex items-center gap-3 text-sm">
            <label class="flex items-center gap-2"><input v-model="follow" type="checkbox" /> Cuộn theo log</label>
            <Button variant="outline" size="sm" @click="control('clear')">Xóa log</Button>
          </div>
        </div>
        <div ref="logBox" class="h-[420px] overflow-auto rounded-lg bg-[#1f2329] p-4 font-mono text-xs leading-relaxed text-[#dee0e3]" role="log" tabindex="0">
          <p v-if="!status || status.logs.length === 0" class="text-[#8f959e]">Chưa có log. Bật relay để bắt đầu.</p>
          <div v-for="(line, index) in status?.logs ?? []" :key="index">
            <span class="mr-2 text-[#8f959e]">{{ formatStamp(line.at) }}</span>
            <span :class="logClass(line.line)">{{ line.line }}</span>
          </div>
        </div>
      </section>
    </div>
    <section class="mt-8">
      <div class="mb-3 flex flex-wrap items-end justify-between gap-2">
        <h2 class="font-semibold">Cuộc hội thoại</h2>
        <p class="text-sm text-muted-foreground">{{ directory.at ? `Lấy lúc ${formatStamp(directory.at)}` : "Chưa lấy danh sách" }}</p>
      </div>
      <div class="mb-3 flex flex-wrap items-end gap-3">
        <Button @click="chatAction('refresh', null)">Lấy danh sách</Button>
        <label class="grid gap-1 text-sm">Lọc <Input v-model="filter" type="search" placeholder="Tên hoặc chat_id" /></label>
        <label class="grid gap-1 text-sm">
          Hiển thị
          <select v-model="show" class="h-8 border border-[#E6E7EB] bg-white px-2 text-sm hover:border-[#C4B5FD]">
            <option value="all">Tất cả</option>
            <option value="subscribed">Đang theo dõi</option>
            <option value="group">Nhóm</option>
            <option value="p2p">Chat riêng</option>
          </select>
        </label>
        <Button variant="outline" @click="chatAction('subscribe', selected)">Theo dõi đã chọn</Button>
        <Button variant="outline" @click="chatAction('unsubscribe', selected)">Bỏ theo dõi đã chọn</Button>
        <span class="text-sm text-muted-foreground">{{ allRows.filter((row) => row.subscribed).length }} đang theo dõi / {{ allRows.length }} cuộc<span v-if="selected.length"> · đã chọn {{ selected.length }}</span></span>
      </div>
      <p v-if="visibleRows.length === 0" class="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
        {{ !chatsReady ? "Đang lấy danh sách…" : allRows.length === 0 ? "Chưa có danh sách. Bấm Lấy danh sách." : "Không có cuộc hội thoại nào khớp bộ lọc." }}
      </p>
      <div v-else class="max-h-[460px] overflow-auto rounded-xl border">
        <table class="w-full border-collapse text-sm">
          <thead class="bg-[#f7f8fa] text-left text-xs text-muted-foreground">
            <tr>
              <th class="w-10 px-3 py-2"><input type="checkbox" aria-label="Chọn tất cả" :checked="visibleRows.every((row) => selected.includes(row.chatId))" @change="toggleAll(($event.target as HTMLInputElement).checked)" /></th>
              <th class="px-3 py-2">Tên</th>
              <th class="px-3 py-2">Loại</th>
              <th class="px-3 py-2">chat_id</th>
              <th class="px-3 py-2">Trạng thái</th>
              <th class="px-3 py-2"></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="chat in visibleRows" :key="chat.chatId" class="border-t hover:bg-[#F3F0FF]">
              <td class="px-3 py-2"><input type="checkbox" :aria-label="`Chọn ${chat.name}`" :checked="selected.includes(chat.chatId)" @change="toggle(chat.chatId, ($event.target as HTMLInputElement).checked)" /></td>
              <td class="px-3 py-2">{{ chat.name }}<small v-if="chat.external" class="block text-xs text-muted-foreground">Ngoài tổ chức</small></td>
              <td class="px-3 py-2">{{ modeLabel[chat.mode] || chat.mode }}</td>
              <td class="max-w-[170px] truncate px-3 py-2 font-mono text-xs" :title="chat.chatId">{{ chat.chatId }}</td>
              <td class="px-3 py-2"><Badge :variant="chat.subscribed ? 'default' : 'secondary'">{{ chat.subscribed ? "Đang theo dõi" : "Chưa theo dõi" }}</Badge></td>
              <td class="px-3 py-2"><Button size="sm" variant="outline" @click="chatAction(chat.subscribed ? 'unsubscribe' : 'subscribe', [chat.chatId])">{{ chat.subscribed ? "Bỏ theo dõi" : "Theo dõi" }}</Button></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
    <section class="mt-8">
      <h2 class="font-semibold">Tin gần đây</h2>
      <p class="mb-3 text-sm text-muted-foreground">Mở phiên để xem agent đã tóm tắt gì.</p>
      <p v-if="!status || status.recent.length === 0" class="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">Chưa có tin nào từ các cuộc hội thoại đang theo dõi.</p>
      <div v-else class="overflow-auto rounded-xl border">
        <table class="w-full border-collapse text-sm">
          <thead class="bg-[#f7f8fa] text-left text-xs text-muted-foreground">
            <tr>
              <th class="px-3 py-2">Lúc</th>
              <th class="px-3 py-2">Hội thoại</th>
              <th class="px-3 py-2">Người gửi</th>
              <th class="px-3 py-2">Nội dung</th>
              <th class="px-3 py-2">Trạng thái</th>
              <th class="px-3 py-2">Phiên</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in status.recent" :key="item.messageId" class="border-t hover:bg-[#F3F0FF]">
              <td class="px-3 py-2 font-mono text-xs">{{ formatStamp(item.at) }}</td>
              <td class="px-3 py-2">{{ item.chatName || item.chatId || "—" }}</td>
              <td class="px-3 py-2">{{ item.senderName || "—" }}<small class="block font-mono text-[11px] text-muted-foreground">{{ item.messageId }}</small></td>
              <td class="max-w-[420px] truncate px-3 py-2" :title="item.preview">{{ item.preview }}</td>
              <td class="px-3 py-2"><Badge variant="secondary">{{ statusLabel[item.status] }}</Badge> <span v-if="item.note" class="font-mono text-xs">{{ item.note }}</span></td>
              <td class="px-3 py-2">
                <RouterLink v-if="item.sessionId" class="font-medium text-primary" :to="{ path: '/hoi-thoai', query: { session: item.sessionId } }">Mở phiên</RouterLink>
                <span v-else>—</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>
