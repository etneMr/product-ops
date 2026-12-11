import type { RouteRecordRaw } from "vue-router";
import AgentView from "@/views/AgentView.vue";
import PrdView from "@/views/PrdView.vue";
import RelayView from "@/views/RelayView.vue";
import RoomView from "@/views/RoomView.vue";
import TalkView from "@/views/TalkView.vue";
import TokenView from "@/views/TokenView.vue";

export const routes: RouteRecordRaw[] = [
  { path: "/", name: "room", component: RoomView },
  { path: "/agent/:id", name: "agent", component: AgentView },
  { path: "/hoi-thoai", name: "talk", component: TalkView },
  { path: "/prd", name: "prd", component: PrdView },
  { path: "/token", name: "token", component: TokenView },
  { path: "/relay", name: "relay", component: RelayView },
];
