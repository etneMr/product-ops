import { CLASSIFY_ID, JUDGE_ID, OUTPUT_ID, ROOM_NODES, type RoomKind } from "./department";
import type { SessionTrail } from "./bot-roster";
import type { RoomCard } from "./room-card";
import { escapeAttr, escapeText, renderShell, type BoardPart } from "./ui-shell";

const KIND_LABEL: Record<RoomKind, string> = {
  classify: "Phân loại",
  specialist: "Chuyên môn",
  judge: "Kiểm tra",
  output: "Đầu ra",
  outside: "Ngoài phòng",
};

const RUN_COLORS = ["#3370ff", "#1f8a3a", "#b25c00", "#0f6e6e", "#c2410c", "#4e5969"];

export function renderRoomPage(input: {
  playgroundBase: string;
  cards: RoomCard[];
  sessions: SessionTrail[];
  selected?: string;
}): string {
  const part = renderRoomPart(input);
  return renderShell({
    base: input.playgroundBase,
    title: "Phòng",
    description: "Sơ đồ phòng tiếp nhận, hồ sơ từng agent và đường đi của từng phiên.",
    body: part.body,
    css: part.css,
    script: part.script,
  });
}

export function renderRoomPart(input: {
  playgroundBase: string;
  cards: RoomCard[];
  sessions: SessionTrail[];
  selected?: string;
}): BoardPart {
  const base = input.playgroundBase;
  const selected = input.cards.some((card) => card.id === input.selected)
    ? input.selected ?? CLASSIFY_ID
    : (input.cards.find((card) => card.id === CLASSIFY_ID)?.id ?? input.cards[0]?.id ?? "");
  const labels = new Map(input.cards.map((card) => [card.id, card.label]));
  const count = input.sessions.length;
  const fact = count === 0 ? "Chưa có phiên nào trên máy này." : `${count} phiên gần nhất, mỗi phiên một màu.`;
  const body = `<div class="wrap" id="room-app" data-label="${escapeAttr(`${base}/v1/channels/map/label`)}" data-trail="${escapeAttr(`${base}/v1/channels/map/trail`)}" data-turn="${escapeAttr(`${base}/v1/channels/map/turn`)}">
    <header class="page-head">
      <div>
        <h2>Phòng tiếp nhận</h2>
        <p class="lede">${input.cards.length} agent trên sơ đồ. ${escapeText(fact)} Chọn một phiên để thấy đường đã chạy. Chọn một agent để đọc hồ sơ.</p>
      </div>
    </header>
    <p class="trail" id="room-trail">${count === 0 ? "Toàn bộ workflow · chưa có phiên" : `Toàn bộ workflow · ${count} phiên`}</p>
    <div class="room">
      ${renderRuns(input.sessions, labels)}
      ${renderFlow(input.cards, input.sessions, selected)}
      <section class="dossier" aria-labelledby="dossier-title">
        <h2 id="dossier-title">Hồ sơ</h2>
        <div class="panel panel-pad turn-result" id="turn-result" hidden></div>
        ${input.cards.map((card) => renderCard(card, card.id === selected)).join("")}
      </section>
    </div>
    <script type="application/json" id="room-sessions">${sessionsJson(input.sessions)}</script>
  </div>`;
  return { body, css: ROOM_CSS, script: ROOM_SCRIPT };
}

function renderRuns(sessions: SessionTrail[], labels: Map<string, string>): string {
  const rows = sessions.length === 0
    ? `<p class="empty">Chưa có phiên nào trên máy này.</p>`
    : sessions.map((session, index) => renderRun(session, index, labels)).join("");
  return `<section class="runs" aria-labelledby="runs-title">
    <h2 id="runs-title">Phiên</h2>
    <div id="run-list">
      <button type="button" class="run-all is-on" data-session="all" aria-pressed="true">Toàn bộ workflow</button>
      ${rows}
    </div>
  </section>`;
}

function renderRun(session: SessionTrail, index: number, labels: Map<string, string>): string {
  const color = RUN_COLORS[index % RUN_COLORS.length] ?? RUN_COLORS[0];
  return `<article class="run" data-session="${escapeAttr(session.id)}" data-names="${escapeAttr(session.names.join(" "))}" style="--run:${color}">
    <button type="button" class="run-pick" aria-pressed="false">
      <span class="run-meta"><span class="run-time">${escapeText(when(session.at))}</span><span class="run-id">${escapeText(session.id.slice(-6))}</span></span>
      <span class="run-preview">${escapeText(session.preview || "Không có chữ.")}</span>
      <span class="run-path">${escapeText(pathText(session.names, (id) => labels.get(id) ?? id))}</span>
    </button>
    <a class="run-open" href="#hoi-thoai" data-open-session="${escapeAttr(session.id)}">Mở phiên</a>
  </article>`;
}

function renderFlow(cards: RoomCard[], sessions: SessionTrail[], selected: string): string {
  const byId = new Map(cards.map((card) => [card.id, card]));
  const known = new Set(ROOM_NODES.map((node) => node.id));
  const specialists = [
    ...ROOM_NODES.filter((node) => node.kind === "specialist").map((node) => node.id),
    ...cards.filter((card) => card.inRoom && !known.has(card.id)).map((card) => card.id),
  ];
  const columns = [
    { title: "Phân loại", ids: [CLASSIFY_ID] },
    { title: "Chuyên môn", ids: specialists },
    { title: "Kiểm tra", ids: [JUDGE_ID] },
    { title: "Đầu ra", ids: [OUTPUT_ID] },
  ];
  const lanes = columns
    .map((column) => {
      const agents = column.ids.map((id) => byId.get(id)).filter((card): card is RoomCard => card !== undefined);
      if (agents.length === 0) return "";
      return `<section class="lane">
        <h2 class="lane-title">${escapeText(column.title)}</h2>
        ${columnNote(column.title)}
        <div class="lane-agents">${agents.map((card) => renderAgent(card, sessions, card.id === selected)).join("")}</div>
      </section>`;
    })
    .join("");
  const outside = cards.filter((card) => !card.inRoom);
  const out = outside.length === 0
    ? ""
    : `<section class="outside">
        <h2 class="lane-title">Ngoài phòng</h2>
        <div class="outside-row">${outside.map((card) => renderAgent(card, sessions, card.id === selected)).join("")}</div>
      </section>`;
  return `<div class="flow" id="room-flow">
    <div class="lanes">${lanes}</div>
    ${out}
  </div>`;
}

const ENTRY: Record<string, string> = {
  "find-bug": "Log đã có trong yêu cầu.",
  "check-bug": "Bug đã có tiêu đề, mô tả, và source hoặc dự án. Chưa có where và excerpt thì cửa ngõ gọi trace-repo trước.",
  "prd-digest": "Lập hoặc cập nhật mục lục PRD.",
  "summarize-report": "Tóm tắt hội thoại hoặc report đã có nội dung.",
  clarify: "Yêu cầu lệch với PRD đã lưu.",
  coding: "Yêu cầu sửa code, viết patch, hoặc mở pull request.",
};

function columnNote(title: string): string {
  if (title === "Chuyên môn") {
    return `<ul class="rule-list">
      <li>Phân loại chọn đúng một route.</li>
      <li>fyi và need-input bỏ cột này, đi thẳng Đầu ra.</li>
      <li>Route còn lại vào đúng một ô. Không sang ô chuyên môn khác. Xong thì Kiểm tra.</li>
    </ul>
    <p class="route-now" id="route-now" hidden></p>`;
  }
  if (title === "Kiểm tra") {
    return `<ul class="rule-list">
      <li>pass sang Đầu ra.</li>
      <li>retry chạy lại đúng chuyên môn đó một lần.</li>
      <li>Lần hai vẫn trượt hoặc ask thì Đầu ra hỏi trong phiên và không gửi Lark.</li>
      <li>Đạt khi bản trả đúng việc được giao, bám phần cửa ngõ đã đưa, không thêm sự kiện, không sửa code, không gửi.</li>
    </ul>`;
  }
  return "";
}

function renderAgent(card: RoomCard, sessions: SessionTrail[], selected: boolean): string {
  return `<article class="agent${selected ? " is-selected" : ""}" data-id="${escapeAttr(card.id)}" data-label="${escapeAttr(card.label)}" data-state="free">
    <button type="button" class="agent-pick" aria-pressed="${selected ? "true" : "false"}">
      <span class="agent-dot" aria-hidden="true"></span>
      <span class="agent-copy">
        <span class="agent-label">${escapeText(card.label)}</span>
        <span class="agent-id">${escapeText(card.id)}</span>
        ${ENTRY[card.id] === undefined ? "" : `<span class="agent-when">${escapeText(ENTRY[card.id])}</span>`}
      </span>
      <span class="step" data-step hidden></span>
      ${marks(card.id, sessions)}
    </button>
  </article>`;
}

function marks(cardId: string, sessions: SessionTrail[]): string {
  const hits: { index: number; steps: number[]; title: string }[] = [];
  sessions.forEach((session, index) => {
    const steps: number[] = [];
    session.names.forEach((name, step) => {
      if (name === cardId) steps.push(step + 1);
    });
    if (steps.length === 0) return;
    hits.push({
      index,
      steps,
      title: `${when(session.at)} · ${session.preview || "Không có chữ."}`,
    });
  });
  if (hits.length === 0) return "";
  const dots = hits.slice(0, 8).map((hit) => {
    const color = RUN_COLORS[hit.index % RUN_COLORS.length] ?? RUN_COLORS[0];
    const session = sessions[hit.index];
    const stamp = session === undefined ? "" : session.id.slice(-4);
    return `<span class="mark-dot" style="--run:${color}" title="${escapeAttr(`${hit.steps.join("·")} · ${hit.title}`)}">${escapeText(stamp)}</span>`;
  }).join("");
  const more = hits.length > 8 ? `<span class="pass-more">+${hits.length - 8}</span>` : "";
  return `<span class="marks">${dots}${more}</span>`;
}

function renderCard(card: RoomCard, selected: boolean): string {
  const place = card.inRoom ? "Trong phòng" : "Ngoài phòng";
  const chips = (title: string, values: string[]) =>
    `<section><h3>${escapeText(title)}</h3>${values.length === 0 ? `<p class="muted-line">Không khai báo.</p>` : `<p class="chips">${values.map((value) => `<span class="chip">${escapeText(value)}</span>`).join("")}</p>`}</section>`;
  const gates = card.gates
    .map(
      (gate) =>
        `<li><span class="pill ${gate.open ? "ok" : ""}">${gate.open ? "Mở" : "Chặn"}</span> ${escapeText(gate.tool)} <span class="muted-line">${escapeText(gate.detail)}</span></li>`,
    )
    .join("");
  const hints = card.hints.length === 0
    ? `<p class="muted-line">Không thấy lỗ nào trong khai báo.</p>`
    : `<ul class="hints">${card.hints.map((hint) => `<li>${escapeText(hint)}</li>`).join("")}</ul>`;
  return `<article class="panel panel-pad card" data-card="${escapeAttr(card.id)}"${selected ? "" : " hidden"}>
    <p class="kicker">${escapeText(place)} · ${escapeText(KIND_LABEL[card.kind])}</p>
    <form data-label-form data-id="${escapeAttr(card.id)}">
      <label class="field" for="label-${escapeAttr(card.id)}">Tên hiển thị
        <input class="input" id="label-${escapeAttr(card.id)}" name="label" value="${escapeAttr(card.label)}" maxlength="80" />
      </label>
      <button class="btn btn--sm" type="submit">Lưu tên</button>
    </form>
    <p class="mono">${escapeText(card.id)}</p>
    <section><h3>Định nghĩa</h3><p>${escapeText(card.description || "Chưa có description.")}</p></section>
    <section><h3>Prompt</h3><pre class="prompt">${escapeText(card.prompt || "Chưa có instructions.md.")}</pre></section>
    ${chips("Tool", card.tools)}
    ${chips("Skill", card.skills)}
    ${chips("MCP của agent", card.mcp)}
    <section><h3>MCP đang nối</h3><p class="chips">${card.connections.length === 0 ? `<span class="muted-line">Không có connection.</span>` : card.connections.map((name) => `<span class="chip">${escapeText(name)}</span>`).join("")}</p></section>
    <section><h3>lark-cli</h3><p>${card.larkCli ? "Prompt được dùng lark-cli." : "Không khai báo lark-cli."}</p></section>
    <section><h3>Quyền</h3><ul class="gates">${gates}</ul></section>
    <section><h3>Gợi ý</h3>${hints}</section>
  </article>`;
}

function pathText(names: string[], labelOf: (id: string) => string): string {
  return names.length === 0 ? "Chưa gọi agent" : names.map((id) => labelOf(id)).join(" → ");
}

function when(at: number): string {
  return new Intl.DateTimeFormat("vi-VN", {
    hour: "2-digit",
    minute: "2-digit",
    day: "2-digit",
    month: "2-digit",
    timeZone: "Asia/Ho_Chi_Minh",
  }).format(new Date(at));
}

function sessionsJson(sessions: SessionTrail[]): string {
  return JSON.stringify(sessions).replace(/</g, "\\u003c");
}

const ROOM_CSS = `
#room-app { max-width: 1520px; }
.trail { margin: 16px 0 0; color: var(--ink-2); font-size: 13px; }
.room { display: grid; grid-template-columns: 260px minmax(0, 1fr) 300px; gap: 16px; margin-top: 16px; align-items: start; }
.runs h2, .dossier > h2, .lane-title { margin: 0 0 10px; font-size: 12px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; color: var(--muted); }
#run-list { display: grid; gap: 8px; }
.runs, .dossier { max-height: calc(100vh - 168px); overflow: auto; }
.run-all, .run-pick, .agent-pick { font: inherit; color: inherit; text-align: left; cursor: pointer; }
.run-all, .run, .agent { transition: transform 150ms var(--ease), border-color 150ms var(--ease), box-shadow 150ms var(--ease); }
.run-all:hover, .run:hover, .agent:hover { transform: translateY(-2px); }
.run-all:active, .run:active, .agent:active { transform: translateY(1px); }
.run-all { width: 100%; min-height: 44px; padding: 0 12px; border: 1px solid var(--line); border-radius: var(--r-lg); background: #fff; font-weight: 600; }
.run-all.is-on { border-color: var(--accent); background: var(--accent-soft); }
.run { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px; align-items: stretch; }
.run-pick { display: grid; gap: 2px; min-height: 44px; padding: 8px 10px 8px 12px; border: 1px solid var(--line); border-left: 3px solid var(--run, var(--line)); border-radius: var(--r-lg); background: #fff; }
.run.is-on .run-pick { border-color: var(--accent); background: var(--accent-soft); border-left-color: var(--run, var(--accent)); }
.run-meta { display: flex; justify-content: space-between; gap: 8px; color: var(--muted); font-size: 12px; }
.run-preview { font-weight: 600; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.run-path { color: var(--ink-2); font-size: 12px; }
.run-open { align-self: center; display: inline-flex; align-items: center; min-height: 44px; padding: 0 8px; font-size: 13px; font-weight: 500; text-decoration: none; }
.lanes { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.lane, .outside { min-width: 0; padding: 12px; border: 1px solid var(--line); border-radius: var(--r-xl); background: var(--surface); }
.lane { position: relative; }
.lane:not(:last-child)::after { content: ""; position: absolute; right: -8px; top: 22px; width: 7px; height: 7px; border-top: 1.5px solid var(--line-2); border-right: 1.5px solid var(--line-2); transform: rotate(45deg); }
.lane-agents, .outside-row { display: grid; gap: 8px; }
.outside { margin-top: 12px; }
.outside-row { grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); }
.rule-list { margin: 0 0 10px; padding-left: 16px; display: grid; gap: 4px; color: var(--ink-2); font-size: 12px; }
.route-now { margin: 0 0 10px; color: var(--ink); font-size: 13px; font-weight: 600; }
.agent-when { display: block; margin-top: 4px; color: var(--ink-2); font-size: 12px; font-weight: 400; line-height: 1.4; }
.turn-result { display: grid; gap: 6px; margin-bottom: 12px; }
.turn-result p { margin: 0; white-space: pre-wrap; }
.agent { border: 1px solid var(--line); border-radius: var(--r-lg); background: #fff; }
.agent.is-selected { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
.agent.is-on { box-shadow: inset 3px 0 0 var(--run, var(--ok)); }
.agent.is-selected.is-on { box-shadow: inset 3px 0 0 var(--run, var(--ok)), 0 0 0 3px var(--accent-soft); }
.agent.is-quiet { background: #f7f8fa; }
.agent.is-quiet .agent-label { color: var(--ink-2); }
.agent-pick { display: grid; grid-template-columns: 8px minmax(0, 1fr) auto; grid-template-areas: "dot copy step" "marks marks marks"; gap: 6px 8px; width: 100%; min-height: 44px; padding: 8px 10px; border: 0; border-radius: var(--r-lg); background: transparent; }
.agent-dot { grid-area: dot; width: 8px; height: 8px; margin-top: 6px; border-radius: 99px; background: #c3c6cc; }
.agent[data-state="running"] .agent-dot { background: var(--ok); box-shadow: 0 0 0 3px var(--ok-soft); }
.agent-copy { grid-area: copy; min-width: 0; }
.agent-label { display: block; font-weight: 600; font-size: 14px; }
.agent-id { display: block; color: var(--muted); font: 500 11px var(--font-mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.step { grid-area: step; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 99px; background: var(--run, var(--ok)); color: #fff; font-size: 11px; font-weight: 700; display: grid; place-items: center; }
.marks { grid-area: marks; display: flex; flex-wrap: wrap; gap: 4px; }
.mark-dot { min-width: 18px; height: 18px; padding: 0 5px; border-radius: 99px; background: var(--run); color: #fff; font: 700 10px var(--font-mono); display: inline-grid; place-items: center; }
.pass-more { color: var(--muted); font-size: 12px; align-self: center; }
.card { display: grid; gap: 14px; }
.card h3 { margin: 0 0 6px; font-size: 13px; font-weight: 600; color: var(--ink-2); letter-spacing: 0; text-transform: none; }
.card p { margin: 0; }
.card form { display: grid; gap: 8px; }
.kicker { color: var(--muted); font-size: 12px; font-weight: 500; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.prompt { margin: 0; max-height: 220px; overflow: auto; padding: 12px; border-radius: var(--r-md); background: var(--surface-2); white-space: pre-wrap; }
.gates, .hints { margin: 0; padding-left: 18px; display: grid; gap: 8px; }
.muted-line { color: var(--muted); }
@media (prefers-reduced-motion: reduce) {
  .run-all, .run, .agent { transition: none; }
  .run-all:hover, .run:hover, .agent:hover, .run-all:active, .run:active, .agent:active { transform: none; }
}
@media (max-width: 1180px) {
  .room { grid-template-columns: 240px minmax(0, 1fr); }
  .dossier { grid-column: 1 / -1; max-height: none; }
  .lanes { grid-template-columns: 1fr 1fr; }
  .lane::after { content: none; }
}
@media (max-width: 860px) {
  .room { grid-template-columns: 1fr; }
  .runs, .dossier { max-height: none; }
  .lane::after { content: none; }
}
@media (max-width: 560px) {
  .lanes, .outside-row { grid-template-columns: 1fr; }
}
`;

const ROOM_SCRIPT = `
(() => {
  const root = document.getElementById("room-app");
  const flow = document.getElementById("room-flow");
  const runs = document.getElementById("run-list");
  const trail = document.getElementById("room-trail");
  const data = document.getElementById("room-sessions");
  if (!root || !flow || !runs || !data) return;
  const colors = ["#3370ff", "#1f8a3a", "#b25c00", "#0f6e6e", "#c2410c", "#4e5969"];
  let sessions = [];
  try { sessions = JSON.parse(data.textContent || "[]"); } catch { sessions = []; }
  let current = "all";
  let signature = JSON.stringify(sessions);
  const labels = new Map();
  for (const agent of flow.querySelectorAll(".agent")) {
    labels.set(agent.dataset.id, agent.dataset.label || agent.dataset.id);
  }
  const when = (at) => new Date(at).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit", timeZone: "Asia/Ho_Chi_Minh" });
  const pathOf = (names) => names.length ? names.map((id) => labels.get(id) || id).join(" → ") : "Chưa gọi agent";
  const stepsOf = (names, id) => names.reduce((found, name, index) => { if (name === id) found.push(index + 1); return found; }, []);
  let picked = "";
  for (const agent of flow.querySelectorAll(".agent.is-selected")) picked = agent.dataset.id || picked;
  let resultKey = "";
  const show = (id) => {
    picked = id;
    for (const card of root.querySelectorAll("[data-card]")) {
      if (card instanceof HTMLElement) card.hidden = card.dataset.card !== id;
    }
    for (const agent of flow.querySelectorAll(".agent")) {
      const on = agent.dataset.id === id;
      agent.classList.toggle("is-selected", on);
      const pick = agent.querySelector(".agent-pick");
      if (pick) pick.setAttribute("aria-pressed", String(on));
    }
    showResult();
  };
  const fillMarks = (agent, id, hide) => {
    const pick = agent.querySelector(".agent-pick");
    if (!pick) return;
    let marks = pick.querySelector(".marks");
    if (hide) {
      if (marks) marks.hidden = true;
      return;
    }
    if (!marks) {
      marks = document.createElement("span");
      marks.className = "marks";
      pick.appendChild(marks);
    }
    marks.replaceChildren();
    const hits = [];
    sessions.forEach((session, index) => {
      const steps = stepsOf(session.names || [], id);
      if (steps.length) hits.push({ session, index, steps });
    });
    hits.slice(0, 8).forEach((hit) => {
      const dot = document.createElement("span");
      dot.className = "mark-dot";
      dot.style.setProperty("--run", colors[hit.index % colors.length]);
      dot.textContent = String(hit.session.id || "").slice(-4);
      dot.title = hit.steps.join("·") + " · " + when(hit.session.at) + " · " + (hit.session.preview || "Không có chữ.");
      marks.appendChild(dot);
    });
    if (hits.length > 8) {
      const more = document.createElement("span");
      more.className = "pass-more";
      more.textContent = "+" + (hits.length - 8);
      marks.appendChild(more);
    }
    marks.hidden = hits.length === 0;
  };
  const showResult = async () => {
    const box = document.getElementById("turn-result");
    const routeNow = document.getElementById("route-now");
    const key = current + "|" + picked;
    if (key === resultKey) return;
    resultKey = key;
    if (current === "all" || !root.dataset.turn) {
      if (box) box.hidden = true;
      if (routeNow) routeNow.hidden = true;
      return;
    }
    const sessionId = current;
    const loadTurn = async (agent) => {
      const res = await fetch(root.dataset.turn + "?session=" + encodeURIComponent(sessionId) + "&agent=" + encodeURIComponent(agent), { cache: "no-store" });
      if (!res.ok) return null;
      return res.json();
    };
    try {
      const classify = await loadTurn("classify");
      if (current + "|" + picked !== key) return;
      if (routeNow) {
        const route = classify && typeof classify.route === "string" ? classify.route : "";
        routeNow.hidden = route === "";
        routeNow.textContent = route === "" ? "" : "Phiên này chọn " + route + ".";
      }
      if (!box) return;
      if (picked !== "classify" && picked !== "judge" && picked !== "output") {
        box.hidden = true;
        return;
      }
      const data = picked === "classify" ? classify : await loadTurn(picked);
      if (current + "|" + picked !== key) return;
      box.replaceChildren();
      const title = document.createElement("p");
      title.className = "kicker";
      title.textContent = "Câu kết";
      box.appendChild(title);
      const lines = !data || data.kind === "absent" || data.kind === "static"
        ? ["Phiên này không gọi agent này."]
        : (data.lines || []);
      for (const line of lines) {
        const p = document.createElement("p");
        p.textContent = line;
        box.appendChild(p);
      }
      box.hidden = false;
    } catch {
      resultKey = "";
    }
  };
  const paint = () => {
    const session = current === "all" ? null : sessions.find((row) => row.id === current) || null;
    if (!session && current !== "all") current = "all";
    const active = current === "all" ? null : session;
    const color = active ? colors[Math.max(0, sessions.indexOf(active)) % colors.length] : "";
    for (const el of runs.querySelectorAll("[data-session]")) {
      const on = el.dataset.session === current;
      el.classList.toggle("is-on", on);
      if (el instanceof HTMLButtonElement) el.setAttribute("aria-pressed", String(on));
      const pick = el.querySelector(".run-pick");
      if (pick) pick.setAttribute("aria-pressed", String(on));
    }
    for (const agent of flow.querySelectorAll(".agent")) {
      const id = agent.dataset.id || "";
      const steps = active ? stepsOf(active.names || [], id) : [];
      const on = steps.length > 0;
      agent.classList.toggle("is-on", on);
      agent.classList.toggle("is-quiet", active !== null && !on);
      if (on) agent.style.setProperty("--run", color);
      else agent.style.removeProperty("--run");
      const stepEl = agent.querySelector("[data-step]");
      if (stepEl) {
        stepEl.hidden = !on;
        stepEl.textContent = steps.join("·");
      }
      fillMarks(agent, id, active !== null);
    }
    if (trail) {
      trail.textContent = active
        ? when(active.at) + " · " + pathOf(active.names || [])
        : "Toàn bộ workflow · " + (sessions.length ? sessions.length + " phiên" : "chưa có phiên");
    }
    showResult();
  };
  const renderRuns = () => {
    const play = "#hoi-thoai";
    runs.replaceChildren();
    const all = document.createElement("button");
    all.type = "button";
    all.className = "run-all";
    all.dataset.session = "all";
    all.textContent = "Toàn bộ workflow";
    runs.appendChild(all);
    if (sessions.length === 0) {
      const empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent = "Chưa có phiên nào trên máy này.";
      runs.appendChild(empty);
      return;
    }
    sessions.forEach((session, index) => {
      const row = document.createElement("article");
      row.className = "run";
      row.dataset.session = session.id;
      row.dataset.names = (session.names || []).join(" ");
      row.style.setProperty("--run", colors[index % colors.length]);
      const pick = document.createElement("button");
      pick.type = "button";
      pick.className = "run-pick";
      const meta = document.createElement("span");
      meta.className = "run-meta";
      const time = document.createElement("span");
      time.className = "run-time";
      time.textContent = when(session.at);
      const sid = document.createElement("span");
      sid.className = "run-id";
      sid.textContent = String(session.id || "").slice(-6);
      meta.append(time, sid);
      const preview = document.createElement("span");
      preview.className = "run-preview";
      preview.textContent = session.preview || "Không có chữ.";
      const path = document.createElement("span");
      path.className = "run-path";
      path.textContent = pathOf(session.names || []);
      pick.append(meta, preview, path);
      const link = document.createElement("a");
      link.className = "run-open";
      link.href = play;
      link.dataset.openSession = session.id || "";
      link.textContent = "Mở phiên";
      row.append(pick, link);
      runs.appendChild(row);
    });
  };
  flow.addEventListener("click", (event) => {
    const pick = event.target instanceof Element ? event.target.closest(".agent-pick") : null;
    if (!(pick instanceof HTMLElement)) return;
    const agent = pick.closest(".agent");
    if (agent instanceof HTMLElement && agent.dataset.id) show(agent.dataset.id);
  });
  runs.addEventListener("click", (event) => {
    if (!(event.target instanceof Element) || event.target.closest("a")) return;
    const row = event.target.closest("[data-session]");
    if (!(row instanceof HTMLElement) || !row.dataset.session) return;
    current = row.dataset.session;
    paint();
  });
  root.addEventListener("submit", async (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || form.dataset.labelForm === undefined) return;
    event.preventDefault();
    const id = form.dataset.id || "";
    const label = String(new FormData(form).get("label") || "");
    try {
      const res = await fetch(root.dataset.label || "", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, label }),
      });
      const body = await res.json();
      if (!res.ok) {
        window.poToast(body.error || "Chưa lưu được tên.", "bad");
        return;
      }
      labels.set(id, body.label);
      const agent = flow.querySelector('.agent[data-id="' + CSS.escape(id) + '"]');
      if (agent instanceof HTMLElement) {
        agent.dataset.label = body.label;
        const text = agent.querySelector(".agent-label");
        if (text) text.textContent = body.label;
      }
      for (const row of runs.querySelectorAll(".run")) {
        const path = row.querySelector(".run-path");
        const names = (row.dataset.names || "").split(" ").filter(Boolean);
        if (path) path.textContent = pathOf(names);
      }
      paint();
      window.poToast("Đã lưu tên.", "ok");
    } catch {
      window.poToast("Chưa lưu được tên.", "bad");
    }
  });
  const syncRun = () => {
    for (const agent of flow.querySelectorAll(".agent")) {
      const row = document.querySelector('.bot[data-bot="' + CSS.escape(agent.dataset.id || "") + '"]');
      if (row instanceof HTMLElement) agent.dataset.state = row.dataset.state || "free";
    }
  };
  const load = async () => {
    if (!root.dataset.trail) return;
    try {
      const res = await fetch(root.dataset.trail, { cache: "no-store" });
      if (!res.ok) return;
      const body = await res.json();
      if (!Array.isArray(body.sessions)) return;
      const next = JSON.stringify(body.sessions);
      if (next === signature) return;
      signature = next;
      resultKey = "";
      sessions = body.sessions;
      if (current !== "all" && !sessions.some((row) => row.id === current)) current = "all";
      renderRuns();
      paint();
    } catch {}
  };
  paint();
  syncRun();
  load();
  setInterval(() => { if (!document.hidden) { syncRun(); load(); } }, 4000);
})();
`;
