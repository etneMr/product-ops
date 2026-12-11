import { ref } from "vue";

export const toast = ref<{ text: string; tone: "" | "ok" | "bad" } | null>(null);

let timer = 0;

export function pushToast(text: string, tone: "" | "ok" | "bad" = "") {
  toast.value = { text, tone };
  window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    toast.value = null;
  }, tone === "bad" ? 6000 : 2400);
}
