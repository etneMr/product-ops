<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { RouterLink } from "vue-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { cursorCharge, formatNum, formatUsd, formatWhen } from "@/lib/format";
import { pushToast } from "@/lib/toast";
import type { UsageSession } from "@/types";

const rows = ref<UsageSession[]>([]);
const query = ref("");
const sortKey = ref<"usd" | "turns" | "inputTokens" | "outputTokens" | "cacheReadTokens" | "updatedAt">("updatedAt");
const sortDir = ref<-1 | 1>(-1);
const loading = ref(true);

const showWrite = computed(() => rows.value.some((row) => row.cacheWriteTokens > 0));
const showReasoning = computed(() => rows.value.some((row) => row.reasoningTokens > 0));

const totals = computed(() =>
  rows.value.reduce(
    (acc, row) => ({
      turns: acc.turns + row.turns,
      inputTokens: acc.inputTokens + row.inputTokens,
      outputTokens: acc.outputTokens + row.outputTokens,
      cacheReadTokens: acc.cacheReadTokens + row.cacheReadTokens,
      cacheWriteTokens: acc.cacheWriteTokens + row.cacheWriteTokens,
      reasoningTokens: acc.reasoningTokens + row.reasoningTokens,
      claude: {
        inputTokens: acc.claude.inputTokens + (row.claude?.inputTokens ?? 0),
        outputTokens: acc.claude.outputTokens + (row.claude?.outputTokens ?? 0),
        cacheReadTokens: acc.claude.cacheReadTokens + (row.claude?.cacheReadTokens ?? 0),
      },
    }),
    { turns: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, claude: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 } },
  ),
);

const charged = computed(() => cursorCharge(totals.value));

const visible = computed(() => {
  const q = query.value.trim().toLowerCase();
  const list = rows.value.filter((row) => {
    const label = `${row.title} ${row.preview} ${row.sessionId} ${row.channelId} ${row.purpose}`.toLowerCase();
    return q === "" || label.includes(q);
  });
  const dir = sortDir.value;
  return [...list].sort((a, b) => {
    if (sortKey.value === "usd") return (cursorCharge(a).usd - cursorCharge(b).usd) * dir;
    if (sortKey.value === "updatedAt") return a.updatedAt < b.updatedAt ? -dir : dir;
    return (a[sortKey.value] - b[sortKey.value]) * dir;
  });
});

async function load(rebuild = false) {
  loading.value = true;
  try {
    const data = await api<{ rows: UsageSession[] }>(`/map/board/token${rebuild ? "?rebuild=1" : ""}`);
    rows.value = data.rows;
  } catch (error) {
    pushToast(error instanceof Error ? error.message : "Không đọc được token.", "bad");
  } finally {
    loading.value = false;
  }
}

function toggleSort(key: typeof sortKey.value) {
  if (sortKey.value === key) sortDir.value = sortDir.value === 1 ? -1 : 1;
  else {
    sortKey.value = key;
    sortDir.value = -1;
  }
}

onMounted(() => load());
</script>

<template>
  <div class="px-6 py-6 lg:px-10">
    <header class="flex flex-wrap items-end justify-between gap-3 border-b pb-4">
      <div>
        <h1 class="text-2xl font-semibold">Token theo hội thoại</h1>
        <p class="mt-1 text-sm text-muted-foreground">
          <template v-if="loading && rows.length === 0">Đang cộng token…</template>
          <template v-else>Cursor trừ {{ formatUsd(charged.usd) }} cho {{ formatNum(rows.length) }} hội thoại, {{ formatNum(totals.turns) }} lượt. Lượt chạy bằng gói Claude không tính tiền ở đây.</template>
        </p>
      </div>
      <Button variant="outline" :disabled="loading" @click="load(true)">Quét lại log</Button>
    </header>
    <dl class="mt-5 grid gap-3 sm:grid-cols-4">
      <div class="rounded-xl bg-primary/10 p-4"><dt class="text-sm">Cursor trừ</dt><dd class="mt-1 text-xl font-semibold text-primary">{{ formatUsd(charged.usd) }}</dd></div>
      <div class="rounded-xl bg-emerald-50 p-4"><dt class="text-sm">Input bị trừ</dt><dd class="mt-1 text-xl font-semibold">{{ formatNum(charged.freshInputTokens) }}</dd></div>
      <div class="rounded-xl bg-orange-50 p-4"><dt class="text-sm">Cache đọc bị trừ</dt><dd class="mt-1 text-xl font-semibold">{{ formatNum(charged.cacheReadTokens) }}</dd></div>
      <div class="rounded-xl bg-stone-100 p-4"><dt class="text-sm">Output bị trừ</dt><dd class="mt-1 text-xl font-semibold">{{ formatNum(charged.outputTokens) }}</dd></div>
    </dl>
    <details class="mt-4 rounded-xl border px-4 py-3 text-sm">
      <summary class="cursor-pointer font-medium">Cách tính tiền</summary>
      <ul class="mt-3 list-disc space-y-1 pl-5 text-muted-foreground">
        <li>Input chưa nằm trong cache: $4 cho 1 triệu token. Cache đọc: $1. Output: $12.</li>
        <li>Input trong log đã gồm phần cache đọc, nên phần cache chỉ được tính một lần.</li>
        <li>Input của một hội thoại là tổng từng lần gọi model.</li>
        <li>Reasoning nằm trong output. Cache ghi không có đơn giá trên model này.</li>
      </ul>
    </details>
    <div class="mt-6 flex flex-wrap items-end justify-between gap-3">
      <h2 class="text-base font-semibold">Từng hội thoại</h2>
      <label v-if="rows.length" class="grid gap-1 text-sm">
        Lọc hội thoại
        <Input v-model="query" type="search" placeholder="Tiêu đề, mã phiên, kênh" class="w-64" />
      </label>
    </div>
    <p v-if="loading && rows.length === 0" class="mt-4 border border-dashed border-[#E6E7EB] p-8 text-center text-muted-foreground">Đang đọc token…</p>
    <p v-else-if="rows.length === 0" class="mt-4 border border-dashed border-[#E6E7EB] p-8 text-center text-muted-foreground">Chưa có hội thoại nào ghi nhận token. Mở hội thoại và gửi một tin, rồi quay lại đây.</p>
    <div v-else class="mt-3 overflow-auto rounded-xl border">
      <table class="w-full border-collapse text-sm">
        <thead class="bg-[#f7f8fa] text-left text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">Hội thoại</th>
            <th class="px-3 py-2 text-right" :aria-sort="sortKey === 'usd' ? (sortDir < 0 ? 'descending' : 'ascending') : 'none'"><button type="button" class="hover:text-[#6D4AFF]" @click="toggleSort('usd')">Cursor trừ<span v-if="sortKey === 'usd'" class="ml-1">{{ sortDir < 0 ? "↓" : "↑" }}</span></button></th>
            <th class="px-3 py-2 font-medium">Kênh</th>
            <th class="px-3 py-2 font-medium">Loại</th>
            <th class="px-3 py-2 text-right" :aria-sort="sortKey === 'turns' ? (sortDir < 0 ? 'descending' : 'ascending') : 'none'"><button type="button" class="hover:text-[#6D4AFF]" @click="toggleSort('turns')">Lượt<span v-if="sortKey === 'turns'" class="ml-1">{{ sortDir < 0 ? "↓" : "↑" }}</span></button></th>
            <th class="px-3 py-2 text-right" :aria-sort="sortKey === 'inputTokens' ? (sortDir < 0 ? 'descending' : 'ascending') : 'none'"><button type="button" class="hover:text-[#6D4AFF]" @click="toggleSort('inputTokens')">Input<span v-if="sortKey === 'inputTokens'" class="ml-1">{{ sortDir < 0 ? "↓" : "↑" }}</span></button></th>
            <th class="px-3 py-2 text-right" :aria-sort="sortKey === 'outputTokens' ? (sortDir < 0 ? 'descending' : 'ascending') : 'none'"><button type="button" class="hover:text-[#6D4AFF]" @click="toggleSort('outputTokens')">Output<span v-if="sortKey === 'outputTokens'" class="ml-1">{{ sortDir < 0 ? "↓" : "↑" }}</span></button></th>
            <th class="px-3 py-2 text-right" :aria-sort="sortKey === 'cacheReadTokens' ? (sortDir < 0 ? 'descending' : 'ascending') : 'none'"><button type="button" class="hover:text-[#6D4AFF]" @click="toggleSort('cacheReadTokens')">Cache đọc<span v-if="sortKey === 'cacheReadTokens'" class="ml-1">{{ sortDir < 0 ? "↓" : "↑" }}</span></button></th>
            <th v-if="showWrite" class="px-3 py-2 text-right">Cache ghi</th>
            <th v-if="showReasoning" class="px-3 py-2 text-right">Reasoning</th>
            <th class="px-3 py-2" :aria-sort="sortKey === 'updatedAt' ? (sortDir < 0 ? 'descending' : 'ascending') : 'none'"><button type="button" class="hover:text-[#6D4AFF]" @click="toggleSort('updatedAt')">Cập nhật<span v-if="sortKey === 'updatedAt'" class="ml-1">{{ sortDir < 0 ? "↓" : "↑" }}</span></button></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in visible" :key="row.sessionId" class="border-t hover:bg-[#F3F0FF]">
            <td class="px-3 py-2">
              <RouterLink class="font-medium text-primary" :to="{ path: '/hoi-thoai', query: { session: row.sessionId } }">{{ row.title || row.preview || row.sessionId }}</RouterLink>
              <span class="mt-0.5 block font-mono text-xs text-muted-foreground">{{ row.sessionId }}</span>
            </td>
            <td class="px-3 py-2 text-right">{{ formatUsd(cursorCharge(row).usd) }}</td>
            <td class="px-3 py-2">{{ row.channelId || "—" }}</td>
            <td class="px-3 py-2">{{ row.purpose || "—" }}</td>
            <td class="px-3 py-2 text-right">{{ formatNum(row.turns) }}</td>
            <td class="px-3 py-2 text-right">{{ formatNum(row.inputTokens) }}</td>
            <td class="px-3 py-2 text-right">{{ formatNum(row.outputTokens) }}</td>
            <td class="px-3 py-2 text-right">{{ formatNum(row.cacheReadTokens) }}</td>
            <td v-if="showWrite" class="px-3 py-2 text-right">{{ formatNum(row.cacheWriteTokens) }}</td>
            <td v-if="showReasoning" class="px-3 py-2 text-right">{{ formatNum(row.reasoningTokens) }}</td>
            <td class="px-3 py-2 whitespace-nowrap">{{ formatWhen(row.updatedAt) }}</td>
          </tr>
        </tbody>
        <tfoot class="border-t bg-[#f7f8fa] font-semibold">
          <tr>
            <td class="px-3 py-2">Tổng {{ formatNum(rows.length) }} hội thoại</td>
            <td class="px-3 py-2 text-right">{{ formatUsd(charged.usd) }}</td>
            <td></td>
            <td></td>
            <td class="px-3 py-2 text-right">{{ formatNum(totals.turns) }}</td>
            <td class="px-3 py-2 text-right">{{ formatNum(totals.inputTokens) }}</td>
            <td class="px-3 py-2 text-right">{{ formatNum(totals.outputTokens) }}</td>
            <td class="px-3 py-2 text-right">{{ formatNum(totals.cacheReadTokens) }}</td>
            <td v-if="showWrite" class="px-3 py-2 text-right">{{ formatNum(totals.cacheWriteTokens) }}</td>
            <td v-if="showReasoning" class="px-3 py-2 text-right">{{ formatNum(totals.reasoningTokens) }}</td>
            <td></td>
          </tr>
        </tfoot>
      </table>
      <p v-if="visible.length === 0" class="p-6 text-center text-sm text-muted-foreground">Không có hội thoại nào khớp bộ lọc.</p>
    </div>
  </div>
</template>
