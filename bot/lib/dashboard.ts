import { renderAtlasPart, type AtlasData } from "./atlas";
import type { SessionTrail } from "./bot-roster";
import { renderPrdPart } from "./prd-view";
import type { SavedPrdFile } from "./prd-store";
import { renderRelayPart } from "./relay-view";
import type { RelayDirectory, RelayStatus } from "./relay-runner";
import type { RoomCard } from "./room-card";
import { renderRoomPart } from "./room-view";
import { renderTalkPart } from "./talk-view";
import { renderShell, type BoardPart } from "./ui-shell";
import { renderUsagePart, type UsageSession } from "./usage-index";

export type DashboardInput = {
  base: string;
  cards: RoomCard[];
  sessions: SessionTrail[];
  selected?: string;
  atlas: AtlasData;
  files: SavedPrdFile[];
  selectedFile?: SavedPrdFile;
  markdown: string;
  unknownFile: boolean;
  usage: UsageSession[];
  relay: RelayStatus;
  directory: RelayDirectory;
};

export function renderDashboard(input: DashboardInput): string {
  const room = renderRoomPart({
    playgroundBase: input.base,
    cards: input.cards,
    sessions: input.sessions,
    selected: input.selected,
  });
  const atlas = renderAtlasPart({ data: input.atlas, playgroundBase: input.base });
  const prd = renderPrdPart({
    playgroundBase: input.base,
    files: input.files,
    selected: input.selectedFile,
    markdown: input.markdown,
    unknown: input.unknownFile,
  });
  const usage = renderUsagePart({
    rows: input.usage,
    playgroundBase: input.base,
    rebuildHref: `${input.base}/v1/channels/map/board/home?rebuild=1#token`,
  });
  const relay = renderRelayPart({
    playgroundBase: input.base,
    status: input.relay,
    directory: input.directory,
  });
  const talk = renderTalkPart(input.base);
  const body = `<div class="wrap">
    <header class="page-head">
      <div>
        <h1>Bảng điều khiển</h1>
        <p class="lede">Phòng, hội thoại, bản đồ, file PRD, token và relay trên một trang.</p>
      </div>
    </header>
  </div>
  ${section("phong", room)}
  ${section("hoi-thoai", talk)}
  ${section("ban-do", atlas)}
  ${section("prd-files", prd)}
  ${section("token", usage)}
  ${section("relay", relay)}`;
  return renderShell({
    base: input.base,
    title: "Bảng điều khiển",
    description: "Phòng, hội thoại, bản đồ, file PRD, token và relay của product-ops.",
    body,
    css: `${DASH_CSS}${scope("phong", room.css)}${scope("hoi-thoai", talk.css)}${scope("ban-do", atlas.css)}${scope("prd-files", prd.css)}${scope("token", usage.css)}${scope("relay", relay.css)}`,
    script: `${room.script}${talk.script}${atlas.script}${prd.script}${usage.script}${relay.script}`,
  });
}

export function redirectHome(request: Request, hash: string): Response {
  const url = new URL(request.url);
  const base = url.pathname.replace(/\/v1\/channels\/(?:map|usage|lark-relay)\/board\/[^/]+\/?$/, "");
  return new Response(null, {
    status: 302,
    headers: {
      location: `${base}/v1/channels/map/board/home${url.search}#${hash}`,
      "cache-control": "no-store",
    },
  });
}

function section(id: string, part: BoardPart): string {
  return `<section id="${id}" class="dash-section">${part.body}</section>`;
}

function scope(id: string, css: string): string {
  return css.trim() === "" ? "" : `@scope (#${id}) {\n${css}\n}`;
}

const DASH_CSS = `
.dash-section { scroll-margin-top: 72px; margin-top: 36px; }
`;
