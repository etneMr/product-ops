<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { renderMarkdown } from "@/lib/markdown";
import { pushToast } from "@/lib/toast";
import type { SavedPrdFile } from "@/types";

const route = useRoute();
const router = useRouter();
const files = ref<SavedPrdFile[]>([]);
const selected = ref<SavedPrdFile | null>(null);
const markdown = ref("");
const unknown = ref(false);
const query = ref("");
const booted = ref(false);
const folded = ref<Record<string, boolean>>({});

const groups = [
  { title: "Mục lục", kinds: ["index"] },
  { title: "Thay đổi", kinds: ["change"] },
  { title: "Theo mục", kinds: ["section"] },
  { title: "Từng yêu cầu", kinds: ["item"] },
  { title: "Trang đã đọc", kinds: ["page"] },
] as const;

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  return groups
    .map((group) => ({
      ...group,
      files: files.value.filter((file) => (group.kinds as readonly string[]).includes(file.kind) && (q === "" || file.label.toLowerCase().includes(q))),
    }))
    .filter((group) => group.files.length > 0);
});

const pageHeader = computed(() => {
  if (selected.value?.kind !== "page" || !selected.value.path.endsWith("/index.md")) return null;
  const lines = markdown.value.replace(/\r\n/g, "\n").split("\n");
  let index = 0;
  let url = "";
  let title = selected.value.label;
  if (lines[0]?.startsWith("URL: ")) {
    url = lines[0].slice(5).trim();
    index = 1;
  }
  if (lines[index]?.startsWith("Title: ")) {
    title = lines[index].slice(7).trim() || title;
    index += 1;
  }
  if (lines[index] === "") index += 1;
  return { url, title, text: lines.slice(index).join("\n").trim() };
});
const html = computed(() => renderMarkdown(pageHeader.value ? pageHeader.value.text : markdown.value));

function isOpen(group: { title: string; kinds: readonly string[] }) {
  if (query.value.trim() !== "") return true;
  const choice = folded.value[group.title];
  if (choice !== undefined) return choice;
  if (!selected.value) return group.title === "Mục lục";
  return group.kinds.includes(selected.value.kind);
}

function toggleGroup(group: { title: string; kinds: readonly string[] }) {
  folded.value = { ...folded.value, [group.title]: !isOpen(group) };
}

async function load() {
  try {
    const file = typeof route.query.file === "string" ? route.query.file : "";
    const data = await api<{ files: SavedPrdFile[]; selected: SavedPrdFile | null; markdown: string; unknown: boolean }>(
      `/map/board/prd${file === "" ? "" : `?file=${encodeURIComponent(file)}`}`,
    );
    files.value = data.files;
    selected.value = data.selected;
    markdown.value = data.markdown;
    unknown.value = data.unknown;
  } finally {
    booted.value = true;
  }
}

onMounted(() => {
  load().catch((error: unknown) => pushToast(error instanceof Error ? error.message : "Không đọc được PRD.", "bad"));
});
watch(() => route.query.file, () => {
  load().catch((error: unknown) => pushToast(error instanceof Error ? error.message : "Không đọc được PRD.", "bad"));
});

function openFile(path: string) {
  router.push({ path: "/prd", query: { file: path } });
}

async function removeDoc() {
  if (!selected.value || !pageHeader.value) return;
  const label = pageHeader.value.title || "tài liệu này";
  if (!window.confirm(`Xóa tài liệu «${label}» cùng mọi yêu cầu và nguyên văn đã lưu?`)) return;
  try {
    await api(`/map/remove/prd-doc`, { method: "POST", body: JSON.stringify({ id: selected.value.path }) });
    pushToast("Đã xóa tài liệu.", "ok");
    await router.push({ path: "/prd" });
    await load();
  } catch (error) {
    pushToast(error instanceof Error ? error.message : "Chưa xóa được.", "bad");
  }
}
</script>

<template>
  <div class="px-6 py-6 lg:px-10">
    <header class="border-b pb-4">
      <h1 class="text-2xl font-semibold">File PRD đã lưu</h1>
      <p class="mt-1 max-w-3xl text-sm text-muted-foreground">{{ booted ? `${files.length} file markdown` : "Đang đọc file…" }} do prd-digest ghi: mục lục, thay đổi, từng yêu cầu, nguyên văn và trang đã đọc.</p>
    </header>
    <p v-if="unknown" class="mt-4 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">Không thấy file đã chọn. Đang mở file đầu tiên.</p>
    <div class="mt-6 grid items-start gap-6 lg:grid-cols-[300px_minmax(0,1fr)]">
      <aside class="rounded-xl border bg-white p-4 lg:sticky lg:top-6">
        <label class="grid gap-1 text-sm">
          Lọc file
          <Input v-model="query" type="search" placeholder="Tên mục hoặc mã yêu cầu" />
        </label>
        <nav class="mt-4 grid gap-4">
          <section v-for="group in filtered" :key="group.title">
            <button type="button" class="mb-1 flex w-full items-center justify-between px-2 py-1 text-left text-xs text-muted-foreground hover:bg-[#F3F0FF] hover:text-[#16181D]" :aria-expanded="isOpen(group)" @click="toggleGroup(group)">
              <span>{{ isOpen(group) ? "▾" : "▸" }} {{ group.title }}</span>
              <span>{{ group.files.length }}</span>
            </button>
            <ul v-if="isOpen(group)">
              <li v-for="file in group.files" :key="file.path" class="[content-visibility:auto] [contain-intrinsic-size:auto_36px]">
                <button
                  type="button"
                  class="w-full px-2 py-2 text-left text-sm hover:bg-[#F3F0FF]"
                  :class="file.path === selected?.path ? 'bg-[#F3F0FF] font-medium text-[#6D4AFF]' : ''"
                  @click="openFile(file.path)"
                >
                  {{ file.label }}
                </button>
              </li>
            </ul>
          </section>
          <p v-if="filtered.length === 0" class="text-sm text-muted-foreground">Không có file nào khớp.</p>
        </nav>
      </aside>
      <article class="min-w-0 rounded-xl border bg-white px-6 py-7">
        <p v-if="!booted" class="text-center text-muted-foreground">Đang mở file…</p>
        <p v-else-if="!selected" class="text-center text-muted-foreground">Chưa có file markdown nào. Khi prd-digest ghi PRD, mục lục, thay đổi và từng yêu cầu sẽ hiện ở đây.</p>
        <template v-else>
          <div class="mb-6 flex flex-wrap items-center justify-between gap-3 border-b pb-4">
            <p class="font-mono text-xs text-muted-foreground">{{ selected.path }}</p>
            <div v-if="pageHeader" class="flex gap-2">
              <a v-if="pageHeader.url" class="inline-flex h-8 items-center border border-[#E6E7EB] bg-white px-3 text-sm hover:border-[#C4B5FD] hover:bg-[#F3F0FF]" :href="pageHeader.url" target="_blank" rel="noreferrer">Mở bản gốc</a>
              <Button variant="destructive" size="sm" @click="removeDoc">Xóa tài liệu</Button>
            </div>
          </div>
          <div class="prose-md max-w-[76ch] text-[15px] leading-7">
            <h1 v-if="pageHeader" class="mb-4 text-2xl font-semibold">{{ pageHeader.title }}</h1>
            <div v-html="html" />
          </div>
        </template>
      </article>
    </div>
  </div>
</template>
