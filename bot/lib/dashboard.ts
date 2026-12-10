import type { SessionTrail } from "./bot-roster";
import { renderPrdPart } from "./prd-view";
import type { SavedPrdFile } from "./prd-store";
import type { RoomCard } from "./room-card";
import { renderRoomPart } from "./room-view";
import { renderTalkPart } from "./talk-view";
import { renderShell, type BoardPart, type ShellPage } from "./ui-shell";
import { renderUsagePart, type UsageSession } from "./usage-index";

export function renderRoomBoard(input: {
  base: string;
  cards: RoomCard[];
  sessions: SessionTrail[];
  selected?: string;
}): string {
  const room = renderRoomPart({
    playgroundBase: input.base,
    cards: input.cards,
    sessions: input.sessions,
    selected: input.selected,
  });
  const talk = renderTalkPart(input.base);
  return page({
    base: input.base,
    current: "room",
    title: "Phòng",
    description: "Sơ đồ phòng tiếp nhận và hội thoại của product-ops.",
    body: `${section("phong", room)}${section("hoi-thoai", talk)}`,
    css: `${DASH_CSS}${scope("phong", room.css)}${scope("hoi-thoai", talk.css)}`,
    script: `${room.script}${talk.script}`,
  });
}

export function renderPrdBoard(input: {
  base: string;
  files: SavedPrdFile[];
  selected?: SavedPrdFile;
  markdown: string;
  unknown: boolean;
}): string {
  const prd = renderPrdPart({
    playgroundBase: input.base,
    files: input.files,
    selected: input.selected,
    markdown: input.markdown,
    unknown: input.unknown,
  });
  return page({
    base: input.base,
    current: "prd",
    title: "PRD",
    description: "File markdown PRD mà prd-digest đã lưu.",
    body: prd.body,
    css: prd.css,
    script: prd.script,
  });
}

export function renderTokenBoard(input: { base: string; usage: UsageSession[] }): string {
  const usage = renderUsagePart({
    rows: input.usage,
    playgroundBase: input.base,
    rebuildHref: "/token?rebuild=1",
  });
  return page({
    base: input.base,
    current: "token",
    title: "Token",
    description: "Token và chi phí Cursor theo từng hội thoại của product-ops.",
    body: usage.body,
    css: usage.css,
    script: usage.script,
  });
}

export function redirectPath(pathname: string): Response {
  return new Response(null, {
    status: 302,
    headers: { location: pathname, "cache-control": "no-store" },
  });
}

function page(input: {
  base: string;
  current: ShellPage;
  title: string;
  description: string;
  body: string;
  css: string;
  script: string;
}): string {
  return renderShell(input);
}

function section(id: string, part: BoardPart): string {
  return `<section id="${id}" class="dash-section">${part.body}</section>`;
}

function scope(id: string, css: string): string {
  return css.trim() === "" ? "" : `@scope (#${id}) {\n${css}\n}`;
}

const DASH_CSS = `
.dash-section { scroll-margin-top: 24px; }
.dash-section + .dash-section { margin-top: 48px; }
`;
