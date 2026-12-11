<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api";
import { formatClock, formatNum, formatUsd } from "@/lib/format";
import { renderMarkdown } from "@/lib/markdown";
import { pushToast } from "@/lib/toast";
import type { SessionTrail, TalkStatus, TalkTranscript } from "@/types";

const route = useRoute();
const router = useRouter();
const sessions = ref<SessionTrail[]>([]);
const talk = ref<TalkTranscript | null>(null);
const draft = ref("");
const busy = ref(false);
const current = computed(() => (typeof route.query.session === "string" ? route.query.session : ""));

type Pending =
  | { id: string; kind: "image"; name: string; data: string; mimeType: string; url: string }
  | { id: string; kind: "text"; name: string; text: string };
const pending = ref<Pending[]>([]);
const fileInput = ref<HTMLInputElement | null>(null);

const statusText: Record<TalkStatus, string> = {
  running: "Đang chạy",
  done: "Đã xong",
  cancelled: "Đã dừng",
  failed: "Lỗi",
};

const title = computed(() => {
  if (current.value === "") return "Hội thoại mới";
  return sessions.value.find((row) => row.id === current.value)?.preview || "Phiên đang trả lời";
});

const meter = computed(() => {
  const row = talk.value;
  if (!row || current.value === "") return "";
  const bits: string[] = [];
  if (row.startedAt && row.endedAt) {
    const ms = new Date(row.endedAt).getTime() - new Date(row.startedAt).getTime();
    if (ms > 0) bits.push(ms < 1000 ? `${ms} ms` : `${Math.round(ms / 1000)} giây`);
  }
  if (row.meter.calls) {
    bits.push(`${formatNum(row.meter.calls)} lần gọi model`);
    bits.push(`input ${formatNum(row.meter.inputTokens)} cộng dồn`);
    bits.push(`cache đọc ${formatNum(row.meter.cacheReadTokens)}`);
    bits.push(`output ${formatNum(row.meter.outputTokens)}`);
    if (row.meter.reasoningTokens) bits.push(`reasoning ${formatNum(row.meter.reasoningTokens)}`);
    bits.push(formatUsd(row.meter.usd));
  }
  return bits.join(" · ");
});

function presentUser(text: string): { head: string; names: string[] } {
  const imageAt = text.indexOf("Ảnh đã tải lên từ khung playground.");
  const fileAt = text.indexOf("File đã đính kèm.");
  const points = [imageAt, fileAt].filter((at) => at >= 0);
  if (points.length === 0) return { head: text, names: [] };
  const cut = Math.min(...points);
  const tail = text.slice(cut);
  const names: string[] = [];
  for (const match of tail.matchAll(/path\s+(\S+)/g)) {
    const base = match[1]?.split(/[/\\]/).pop();
    if (base) names.push(base);
  }
  for (const match of tail.matchAll(/^###\s+(.+)$/gm)) {
    if (match[1]) names.push(match[1].trim());
  }
  const head = text.slice(0, cut).trim();
  const hidden = new Set(["Ảnh đính kèm.", "File đính kèm.", "Ảnh và file đính kèm."]);
  return { head: hidden.has(head) ? "" : head, names };
}

function htmlOf(text: string): string {
  return renderMarkdown(text);
}

async function loadTrail() {
  try {
    const data = await api<{ sessions: SessionTrail[] }>("/map/trail");
    sessions.value = data.sessions;
  } catch {
    /* poll */
  }
}

async function loadTalk() {
  if (current.value === "") {
    talk.value = null;
    return;
  }
  try {
    talk.value = await api<TalkTranscript>(`/map/talk?session=${encodeURIComponent(current.value)}`);
  } catch {
    /* phiên vừa tạo có thể chưa kịp ghi */
  }
}

async function refresh() {
  await loadTrail();
  await loadTalk();
}

let timer = 0;
onMounted(() => {
  refresh();
  timer = window.setInterval(() => {
    if (!document.hidden) refresh();
  }, 2000);
});
onUnmounted(() => window.clearInterval(timer));
watch(current, () => loadTalk());
watch(
  () => route.query.new,
  (stamp) => {
    if (typeof stamp !== "string" || stamp === "") return;
    draft.value = "";
    pending.value = [];
    router.replace({ path: "/hoi-thoai" });
  },
  { immediate: true },
);

function openSession(id: string) {
  router.push(id === "" ? { path: "/hoi-thoai" } : { path: "/hoi-thoai", query: { session: id } });
}

async function stop() {
  if (current.value === "") return;
  try {
    const body = await api<{ interrupted?: boolean }>("/map/stop", {
      method: "POST",
      body: JSON.stringify({ session: current.value }),
    });
    pushToast(body.interrupted ? "Đã dừng lượt đang chạy." : "Không có lượt đang chạy trên server này.", body.interrupted ? "ok" : "bad");
    await loadTalk();
  } catch (error) {
    pushToast(error instanceof Error ? error.message : "Chưa dừng được.", "bad");
  }
}

const TEXT_EXT = new Set(["txt", "md", "markdown", "log", "csv", "json", "xml", "yml", "yaml"]);

function sniff(bytes: Uint8Array): string {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "image/gif";
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  return "";
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

async function takeFile(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mimeType = sniff(bytes);
  if (mimeType !== "") {
    if (pending.value.filter((item) => item.kind === "image").length >= 3) {
      pushToast("Tối đa 3 ảnh mỗi tin.", "bad");
      return;
    }
    if (file.size > 1_500_000) {
      pushToast("Ảnh lớn hơn 1.5 MB.", "bad");
      return;
    }
    pending.value.push({
      id: Math.random().toString(36).slice(2),
      kind: "image",
      name: file.name || "anh",
      data: toBase64(bytes),
      mimeType,
      url: URL.createObjectURL(new Blob([bytes], { type: mimeType })),
    });
    return;
  }
  const ext = file.name.includes(".") ? file.name.slice(file.name.lastIndexOf(".") + 1).toLowerCase() : "";
  if (!TEXT_EXT.has(ext)) {
    pushToast("Chỉ nhận ảnh png, jpeg, gif, webp, hoặc file chữ txt, md, log, csv, json.", "bad");
    return;
  }
  if (pending.value.filter((item) => item.kind === "text").length >= 3) {
    pushToast("Tối đa 3 file chữ mỗi tin.", "bad");
    return;
  }
  const text = new TextDecoder().decode(bytes);
  if (text.includes("\u0000")) {
    pushToast("Chỉ nhận file chữ.", "bad");
    return;
  }
  const clipped = text.length > 4000 ? `${text.slice(0, 4000)}\n…(đã cắt)` : text;
  pending.value.push({ id: Math.random().toString(36).slice(2), kind: "text", name: file.name || "file.txt", text: clipped });
}

function onFiles(event: Event) {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  for (const file of input.files ?? []) void takeFile(file);
  input.value = "";
}

function onPaste(event: ClipboardEvent) {
  const images = [...(event.clipboardData?.files ?? [])].filter((file) => file.type.startsWith("image/"));
  if (images.length === 0) return;
  event.preventDefault();
  for (const file of images) void takeFile(file);
}

function onDrop(event: DragEvent) {
  event.preventDefault();
  for (const file of event.dataTransfer?.files ?? []) void takeFile(file);
}

function dropPending(id: string) {
  const item = pending.value.find((row) => row.id === id);
  if (item?.kind === "image") URL.revokeObjectURL(item.url);
  pending.value = pending.value.filter((row) => row.id !== id);
}

async function compose(): Promise<string> {
  const images = pending.value.filter((item) => item.kind === "image");
  const texts = pending.value.filter((item) => item.kind === "text");
  let head = draft.value.trim();
  if (head === "") head = images.length > 0 && texts.length > 0 ? "Ảnh và file đính kèm." : images.length > 0 ? "Ảnh đính kèm." : "File đính kèm.";
  const parts = [head];
  if (images.length > 0) {
    const paths: string[] = [];
    for (const shot of images) {
      const saved = await api<{ path: string }>("/upload/save/image", {
        method: "POST",
        body: JSON.stringify({ data: shot.data, mimeType: shot.mimeType }),
      });
      paths.push(saved.path);
    }
    const lines = ["Ảnh đã tải lên từ khung playground. Trước khi xử lý tin nhắn phía trên, hãy lần lượt:"];
    for (const file of paths) lines.push(`- gọi read-image với source "file" và path ${file}`);
    lines.push("Đọc xong mới trả lời hoặc giao agent con. Kèm những gì nhìn thấy trong từng ảnh.");
    parts.push(lines.join("\n"));
  }
  if (texts.length > 0) {
    const blocks = ["File đã đính kèm. Nội dung dưới đây là nguyên văn, không mở lại file."];
    for (const file of texts) blocks.push(`### ${file.name}`, "```", file.text, "```");
    parts.push(blocks.join("\n"));
  }
  return parts.join("\n\n");
}

const canSend = computed(() => !busy.value && (draft.value.trim() !== "" || pending.value.length > 0));

async function send() {
  if (!canSend.value) return;
  busy.value = true;
  try {
    const message = await compose();
    if (message.length > 20000) {
      pushToast("Tin và file dài hơn 20.000 ký tự.", "bad");
      return;
    }
    const body = await api<{ sessionId: string }>("/map/talk", {
      method: "POST",
      body: JSON.stringify(current.value === "" ? { message } : { message, session: current.value }),
    });
    for (const item of pending.value) if (item.kind === "image") URL.revokeObjectURL(item.url);
    pending.value = [];
    draft.value = "";
    openSession(body.sessionId);
    await refresh();
  } catch (error) {
    pushToast(error instanceof Error ? error.message : "Chưa gửi được.", "bad");
  } finally {
    busy.value = false;
  }
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    void send();
  }
}
</script>

<template>
  <div class="px-6 py-6 lg:px-10">
    <header class="flex flex-wrap items-end justify-between gap-3 border-b pb-4">
      <div>
        <h1 class="text-2xl font-semibold">Hội thoại</h1>
        <p class="mt-1 text-sm text-muted-foreground">Gửi chữ, ảnh, hoặc file chữ. Phiên cũ nằm ở Gần đây trên sidebar.</p>
      </div>
      <Button variant="outline" @click="openSession('')">Hội thoại mới</Button>
    </header>
    <section class="mt-4 flex h-[calc(100vh-11rem)] min-h-[560px] min-w-0 flex-col overflow-hidden border border-[#E6E7EB] bg-white">
        <header class="flex items-start justify-between gap-3 border-b px-5 py-3">
          <div class="min-w-0">
            <h2 class="truncate text-sm font-semibold">{{ title }} <span class="font-mono text-xs font-medium text-muted-foreground">{{ current }}</span></h2>
            <p v-if="meter" class="mt-1 text-xs text-muted-foreground">{{ meter }}</p>
          </div>
          <div class="flex items-center gap-2">
            <span v-if="talk && current" class="rounded-md bg-muted px-2 py-1 text-xs">{{ statusText[talk.status] }}</span>
            <Button v-if="talk?.status === 'running'" variant="destructive" size="sm" @click="stop">Dừng</Button>
          </div>
        </header>
        <div v-if="talk && talk.steps.length > 0" class="max-h-40 overflow-auto border-b px-5 py-2 text-sm">
          <p class="mb-1 text-xs text-muted-foreground">Việc đã làm, không gồm các mảnh suy nghĩ. Input ở trên là tổng từng lần gọi model.</p>
          <div v-for="(step, index) in talk.steps" :key="index" class="grid grid-cols-[72px_minmax(0,1fr)_auto] gap-2 py-0.5">
            <span class="font-mono text-xs text-muted-foreground">{{ step.at ? formatClock(step.at) : "" }}</span>
            <span class="truncate">{{ step.detail ? `${step.name} · ${step.detail}` : step.name || "Việc" }}</span>
            <span class="text-xs text-muted-foreground">{{ step.open ? "đang chạy" : step.ms ? `${step.ms} ms` : "" }}</span>
          </div>
        </div>
        <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-6 py-6">
          <template v-for="(item, index) in talk?.items ?? []" :key="index">
            <div v-if="item.kind === 'user'" class="flex justify-end">
              <div class="grid max-w-[78%] justify-items-end gap-1.5">
                <p v-if="presentUser(item.text).head" class="border border-[#E6E7EB] bg-[#F3F0FF] px-3.5 py-2.5 whitespace-pre-wrap">{{ presentUser(item.text).head }}</p>
                <div v-if="presentUser(item.text).names.length" class="flex flex-wrap justify-end gap-1">
                  <span v-for="name in presentUser(item.text).names" :key="name" class="rounded-md border px-2 py-0.5 text-xs">{{ name }}</span>
                </div>
              </div>
            </div>
            <details v-else-if="item.kind === 'thought'" class="mx-auto w-full max-w-3xl text-sm text-muted-foreground">
              <summary>Suy nghĩ</summary>
              <p class="mt-2 whitespace-pre-wrap">{{ item.text }}</p>
            </details>
            <p v-else-if="item.kind === 'run'" class="mx-auto w-full max-w-3xl text-sm text-muted-foreground">{{ item.name }} · {{ item.text }}</p>
            <article v-else class="prose-md mx-auto w-full max-w-3xl text-[15px] leading-relaxed">
              <p class="mb-1 text-xs font-semibold text-muted-foreground">product-ops</p>
              <div v-html="htmlOf(item.text)" />
            </article>
          </template>
          <p v-if="talk?.waiting" class="text-center text-sm text-muted-foreground">Đang trả lời…</p>
        </div>
        <form class="border-t p-3" @submit.prevent="send" @dragover.prevent @drop="onDrop">
          <div v-if="pending.length" class="mb-2 flex flex-wrap gap-2">
            <template v-for="item in pending" :key="item.id">
              <figure v-if="item.kind === 'image'" class="relative">
                <img :src="item.url" :alt="item.name" class="h-16 rounded-md border object-cover" />
                <button type="button" class="absolute -top-1 -right-1 size-5 border border-[#E6E7EB] bg-white text-xs hover:border-[#C4B5FD] hover:bg-[#F3F0FF]" :aria-label="`Bỏ ${item.name}`" @click="dropPending(item.id)">×</button>
              </figure>
              <span v-else class="inline-flex items-center gap-2 rounded-md border px-2 py-1 text-xs">
                {{ item.name }}
                <button type="button" class="px-1 hover:text-[#6D4AFF]" :aria-label="`Bỏ ${item.name}`" @click="dropPending(item.id)">×</button>
              </span>
            </template>
          </div>
          <div class="flex items-end gap-2">
            <Button type="button" variant="outline" size="icon" aria-label="Thêm ảnh hoặc file" @click="fileInput?.click()">+</Button>
            <Textarea v-model="draft" rows="1" maxlength="20000" placeholder="Nhắn cho product-ops, kèm ảnh hoặc file chữ" class="min-h-10 flex-1" @paste="onPaste" @keydown="onKeydown" />
            <Button type="submit" :disabled="!canSend">Gửi</Button>
          </div>
          <input ref="fileInput" type="file" class="hidden" accept="image/png,image/jpeg,image/gif,image/webp,.txt,.md,.markdown,.log,.csv,.json,.xml,.yml,.yaml" multiple @change="onFiles" />
        </form>
    </section>
  </div>
</template>
