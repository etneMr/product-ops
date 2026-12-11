<script setup lang="ts">
import { computed } from "vue";

const props = defineProps<{ id: string }>();

const tiles: Record<string, string> = {
  classify: "#A78BFA",
  "find-bug": "#FBBF24",
  "check-bug": "#38BDF8",
  "prd-digest": "#34D399",
  "summarize-report": "#FB7185",
  clarify: "#FB923C",
  coding: "#A3E635",
  judge: "#6D28D9",
  output: "#4ADE80",
  "lark-relay": "#60A5FA",
  tuner: "#F43F5E",
  personal: "#F9A8D4",
};

const sprites = import.meta.glob("../assets/bots/*.svg", {
  eager: true,
  import: "default",
  query: "?url",
}) as Record<string, string>;

const src = computed(() => {
  const hit = Object.keys(sprites).find((path) => path.endsWith(`/${props.id}.svg`));
  return hit ? sprites[hit] : "";
});
</script>

<template>
  <span
    class="grid size-8 shrink-0 place-items-center overflow-hidden"
    :style="{ background: tiles[id] ?? '#F3F0FF', borderRadius: '8px' }"
    aria-hidden="true"
  >
    <img v-if="src" :src="src" alt="" class="pixel-sprite size-8" />
  </span>
</template>
