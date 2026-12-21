import { BENCH_MARK } from "./bench";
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
    current: "room",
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
  const selected = input.cards.some((card) => card.id === input.selected) ? (input.selected ?? "") : "";
  const pickedCard = input.cards.find((card) => card.id === selected);
  const sheetOpen = pickedCard !== undefined;
  const tunerSheet = pickedCard?.id === "tuner";
  const labels = new Map(input.cards.map((card) => [card.id, card.label]));
  const count = input.sessions.length;
  const fact = count === 0 ? "Chưa có phiên nào trên máy này." : `${count} phiên gần nhất, mỗi phiên một màu.`;
  const sheetLabel = pickedCard?.label ?? "Hồ sơ";
  const sheetSub = pickedCard === undefined
    ? ""
    : `${pickedCard.id} · ${pickedCard.inRoom ? "Trong phòng" : "Ngoài phòng"} · ${KIND_LABEL[pickedCard.kind]}`;
  const body = `<div class="wrap${sheetOpen ? " is-sheet" : ""}" id="room-app" data-label="${escapeAttr(`${base}/v1/channels/map/label`)}" data-trail="${escapeAttr(`${base}/v1/channels/map/trail`)}" data-turn="${escapeAttr(`${base}/v1/channels/map/turn`)}" data-talk="${escapeAttr(`${base}/v1/channels/map/talk`)}" data-stop="${escapeAttr(`${base}/v1/channels/map/stop`)}" data-bench-mark="${escapeAttr(BENCH_MARK)}" data-trace="${escapeAttr(`${base}/v1/channels/map/trace`)}" data-case="${escapeAttr(`${base}/v1/channels/map/case`)}" data-cases="${escapeAttr(`${base}/v1/channels/map/cases`)}" data-plans="${escapeAttr(`${base}/v1/channels/map/plans`)}" data-plan="${escapeAttr(`${base}/v1/channels/map/plan`)}" data-plan-approve="${escapeAttr(`${base}/v1/channels/map/plan/approve`)}" data-plan-done="${escapeAttr(`${base}/v1/channels/map/plan/done`)}">
    <header class="page-head">
      <div>
        <h2>Phòng tiếp nhận</h2>
        <p class="lede">${input.cards.length} agent trên sơ đồ. ${escapeText(fact)} Chọn một phiên để thấy đường đã chạy. Chọn một node để mở hồ sơ và ô thử.</p>
      </div>
    </header>
    <p class="trail" id="room-trail">${count === 0 ? "Toàn bộ workflow · chưa có phiên" : `Toàn bộ workflow · ${count} phiên`}</p>
    <div class="room">
      ${renderRuns(input.sessions, labels)}
      ${renderFlow(input.cards, input.sessions, selected)}
    </div>
    <div class="sheet-back" id="sheet-back"></div>
    <aside class="node-sheet" id="node-sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title" aria-hidden="${sheetOpen ? "false" : "true"}"${sheetOpen ? "" : " inert"}>
      <header class="sheet-head">
        <div class="sheet-id">
          <span class="sheet-mark" id="sheet-mark" aria-hidden="true">${escapeText(sheetLabel.slice(0, 1).toUpperCase())}</span>
          <div class="sheet-name">
            <h2 id="sheet-title">${escapeText(sheetLabel)}</h2>
            <p class="sheet-sub" id="sheet-sub">${escapeText(sheetSub)}</p>
          </div>
        </div>
        <button type="button" class="icon-btn sheet-close" id="sheet-close" aria-label="Đóng hồ sơ"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></button>
      </header>
      <div class="sheet-tabs" role="tablist" aria-label="Hồ sơ agent">
        <button type="button" class="sheet-tab${tunerSheet ? "" : " is-on"}" data-sheet-tab="ho-so" aria-pressed="${tunerSheet ? "false" : "true"}"${tunerSheet ? " hidden" : ""}>Hồ sơ</button>
        <button type="button" class="sheet-tab" data-sheet-tab="trace-log" aria-pressed="false"${tunerSheet ? " hidden" : ""}>Trace log</button>
        <button type="button" class="sheet-tab" data-sheet-tab="notes" aria-pressed="false"${tunerSheet ? " hidden" : ""}>Ghi chú</button>
        <button type="button" class="sheet-tab${tunerSheet ? " is-on" : ""}" data-sheet-tab="plan" aria-pressed="${tunerSheet ? "true" : "false"}"${tunerSheet ? "" : " hidden"}>Plan</button>
      </div>
      <div class="sheet-scroll" data-sheet-panel="ho-so"${tunerSheet ? " hidden" : ""}>
        <div class="turn-result" id="turn-result" hidden></div>
        ${input.cards.map((card) => renderCard(card, card.id === selected)).join("")}
      </div>
      <div class="sheet-scroll" data-sheet-panel="trace-log" hidden>
        <div id="trace-log"></div>
      </div>
      <div class="sheet-scroll" data-sheet-panel="notes" hidden>
        <div id="note-list"></div>
      </div>
      <div class="sheet-scroll" data-sheet-panel="plan"${tunerSheet ? "" : " hidden"}>
        <div id="plan-list"></div>
      </div>
    </aside>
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
  const live = session.running ? `<span class="run-live"> · Đang chạy</span>` : "";
  const stop = session.running ? `<button type="button" class="run-stop">Dừng</button>` : "";
  return `<article class="run${session.running ? " is-live" : ""}" data-session="${escapeAttr(session.id)}" data-names="${escapeAttr(session.names.join(" "))}" style="--run:${color}">
    <button type="button" class="run-pick" aria-pressed="false">
      <span class="run-meta"><span class="run-time">${escapeText(when(session.at))}</span><span class="run-id">${escapeText(session.id.slice(-6))}</span></span>
      <span class="run-preview">${escapeText(session.preview || "Không có chữ.")}</span>
      <span class="run-path">${escapeText(pathText(session.names, (id) => labels.get(id) ?? id))}${live}</span>
    </button>
    <a class="run-open" href="#hoi-thoai" data-open-session="${escapeAttr(session.id)}">Việc đã làm</a>
    ${stop}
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

const AGENT_INPUT: Record<string, string> = {
  classify: "Kết quả room map, nguyên văn đã xử lý, và tin người dùng. Trả route cùng bản yêu cầu ngắn.",
  "find-bug": "Yêu cầu đã có log.",
  "check-bug": "Nguyên văn tin (link, id, ảnh), path repo, và where với excerpt nếu cửa ngõ đã gọi trace-repo.",
  "prd-digest": "Nguyên văn trang hoặc thẻ đã đọc, và việc cần làm.",
  "summarize-report": "Hội thoại hoặc report đã có nội dung.",
  clarify: "Yêu cầu và chỗ lệch với PRD đã lưu.",
  coding: "Yêu cầu sửa code. Có @tên hoặc đường dẫn tuyệt đối thì đưa kèm.",
  judge: "Route, bản chuyên môn, và dòng lần.",
  output: "Route, missing, verdict nếu có, nguyên văn, và bản chuyên môn. fyi đi thẳng tới đây. need-input hỏi ở cửa ngõ. Route chuyên môn phải qua kiểm tra trước.",
  "lark-relay": "Tin nhóm. Agent này đứng ngoài phòng, không đi qua đầu ra.",
};

const ENTRY: Record<string, string> = {
  "find-bug": "Log đã có trong yêu cầu.",
  "check-bug": "Bug có triệu chứng hoặc ảnh lỗi, chưa có log. Soi dữ liệu khách, đọc source FE và BE, giả thuyết, rồi chứng minh bằng log hoặc so link.",
  "prd-digest": "Lập hoặc cập nhật mục lục PRD.",
  "summarize-report": "Tóm tắt hội thoại hoặc report đã có nội dung.",
  clarify: "Yêu cầu lệch với PRD đã lưu.",
  coding: "Yêu cầu sửa code hoặc viết tính năng trong repo đã nhận diện.",
};

function columnNote(title: string): string {
  if (title !== "Chuyên môn") return "";
  return `<p class="route-now" id="route-now" hidden></p>`;
}

function fold(title: string, inner: string, open = false): string {
  return `<details class="fold"${open ? " open" : ""}><summary>${escapeText(title)}</summary><div class="fold-body">${inner}</div></details>`;
}

function kindRules(kind: RoomKind): string {
  if (kind === "specialist") {
    return fold(
      "Luật cột",
      `<ul class="rule-list">
        <li>Phân loại chọn đúng một route.</li>
        <li>fyi đi thẳng Đầu ra. need-input hỏi ở cửa ngõ, không vào cột này.</li>
        <li>Bản có dòng hỏi thì cửa ngõ hỏi và dừng. Không sang Kiểm tra.</li>
        <li>Route còn lại vào đúng một ô. Không sang ô chuyên môn khác. Xong thì Kiểm tra.</li>
      </ul>`,
      true,
    );
  }
  if (kind === "judge") {
    return fold(
      "Luật cột",
      `<ul class="rule-list">
        <li>pass sang Đầu ra.</li>
        <li>retry chạy lại đúng chuyên môn đó một lần.</li>
        <li>Lần hai vẫn trượt hoặc ask thì Đầu ra hỏi trong phiên và không gửi Lark.</li>
        <li>Đạt khi bản trả đúng việc được giao, bám phần cửa ngõ đã đưa, không thêm sự kiện, không sửa code, không gửi.</li>
      </ul>`,
      true,
    );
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
  if (card.id === "tuner") {
    return `<article class="card" data-card="${escapeAttr(card.id)}" data-place="Ngoài phòng" data-kind="${escapeAttr(KIND_LABEL.outside)}"${selected ? "" : " hidden"}>
      <p class="bench-note">Dòng này mở danh sách plan. Không có ô thử.</p>
    </article>`;
  }
  const place = card.inRoom ? "Trong phòng" : "Ngoài phòng";
  const chipLine = (values: string[], empty: string) =>
    values.length === 0
      ? `<p class="muted-line">${escapeText(empty)}</p>`
      : `<p class="chips">${values.map((value) => `<span class="chip">${escapeText(value)}</span>`).join("")}</p>`;
  const gates = card.gates
    .map(
      (gate) =>
        `<li><span class="pill ${gate.open ? "ok" : ""}">${gate.open ? "Mở" : "Chặn"}</span> ${escapeText(gate.tool)} <span class="muted-line">${escapeText(gate.detail)}</span></li>`,
    )
    .join("");
  const hints = card.hints.length === 0
    ? `<p class="muted-line">Không thấy lỗ nào trong khai báo.</p>`
    : `<ul class="hints">${card.hints.map((hint) => `<li>${escapeText(hint)}</li>`).join("")}</ul>`;
  const shape = card.shape === ""
    ? `<p class="muted-line">Chưa có khuôn kết quả.</p>`
    : `<pre class="prompt">${escapeText(card.shape)}</pre>`;
  return `<article class="card" data-card="${escapeAttr(card.id)}" data-place="${escapeAttr(place)}" data-kind="${escapeAttr(KIND_LABEL[card.kind])}"${selected ? "" : " hidden"}>
    ${kindRules(card.kind)}
    ${fold("Thử agent", renderBench(card), true)}
    ${fold("Đầu vào", `<p>${escapeText(AGENT_INPUT[card.id] ?? "Tin người dùng và phần cửa ngõ đã xử lý.")}</p>`, true)}
    ${fold("Khuôn kết quả", shape, true)}
    ${fold("Prompt", `<pre class="prompt">${escapeText(card.prompt || "Chưa có instructions.md.")}</pre>`, true)}
    ${fold("Định nghĩa", `<p>${escapeText(card.description || "Chưa có description.")}</p>`)}
    ${fold(
      "Tên hiển thị",
      `<form data-label-form data-id="${escapeAttr(card.id)}">
        <label class="field" for="label-${escapeAttr(card.id)}">Tên trên sơ đồ
          <input class="input" id="label-${escapeAttr(card.id)}" name="label" value="${escapeAttr(card.label)}" maxlength="80" />
        </label>
        <button class="btn btn--sm" type="submit">Lưu tên</button>
      </form>`,
    )}
    ${fold("Skill", chipLine(card.skills, "Không nhắc."))}
    ${fold("Tool", chipLine(card.tools, "Không gọi."))}
    ${fold("MCP", chipLine(card.mcp, "Không nhắc."))}
    ${fold("lark-cli", `<p>${escapeText(card.larkCli)}</p>`)}
    ${fold("Quyền", gates === "" ? `<p class="muted-line">Không có cổng riêng.</p>` : `<ul class="gates">${gates}</ul>`)}
    ${fold("Gợi ý", hints)}
  </article>`;
}

const BENCH_FIELDS: Record<string, { label: string; placeholder: string; room?: string }> = {
  classify: {
    label: "Nguyên văn",
    placeholder: "Dán tin người dùng. Ví dụ: Tóm tắt report này, rồi nội dung report.",
  },
  "find-bug": {
    label: "Ngữ cảnh và log",
    placeholder: "Ngữ cảnh:\n\nLog:\n",
  },
  "check-bug": {
    label: "Tiêu đề, mô tả, source",
    placeholder: "Tiêu đề:\n\nMô tả:\n\nSource:\n",
  },
  "prd-digest": {
    label: "Việc cần làm và nguyên văn",
    placeholder: "Việc cần làm:\n\nNguyên văn trang:\n",
  },
  "summarize-report": {
    label: "Hội thoại hoặc report",
    placeholder: "Dán hội thoại hoặc report đã có nội dung.",
  },
  clarify: {
    label: "Yêu cầu và PRD đã lưu",
    placeholder: "Yêu cầu:\n\nPRD đã lưu:\n",
  },
  coding: {
    label: "Yêu cầu sửa",
    placeholder: "Việc cần sửa:\n\nRepo: @tên hoặc đường dẫn tuyệt đối",
  },
  judge: {
    label: "Route, lần, bản chuyên môn",
    placeholder: "route:\nlần: 1\n\nBản chuyên môn:\n",
    room: "Tin người dùng để chạy cả phòng",
  },
  output: {
    label: "Route, verdict, bản được đưa",
    placeholder: "route: fyi\nmissing: không\n\nNguyên văn:\n\nBản chuyên môn:\n",
    room: "Tin người dùng để chạy cả phòng",
  },
};

function renderBench(card: RoomCard): string {
  if (card.id === "lark-relay") {
    return `<p class="bench-note">Agent này không có ô thử riêng. Tin listener chạy cả phòng từ Hội thoại.</p>`;
  }
  const field = BENCH_FIELDS[card.id] ?? { label: "Input của agent", placeholder: "Dán phần agent này nhận." };
  const room = field.room === undefined
    ? ""
    : `<label class="field">${escapeText(field.room)}
        <textarea class="input bench-input" name="room" rows="4" placeholder="Tin người dùng. Tin listener dùng ô này để thử gửi Lark."></textarea>
      </label>`;
  return `<form data-bench-form data-id="${escapeAttr(card.id)}"${field.room === undefined ? "" : ` data-room="1"`}>
    <p class="bench-note">Chạy agent này chỉ giao đúng agent đang chọn. Chạy cả phòng đi từ cửa ngõ.</p>
    <label class="field">${escapeText(field.label)}
      <textarea class="input bench-input" name="body" rows="6" placeholder="${escapeAttr(field.placeholder).replaceAll("\n", "&#10;")}"></textarea>
    </label>
    ${room}
    <div class="actions">
      <button type="button" class="btn btn--primary btn--sm" data-bench="agent">Chạy agent này</button>
      <button type="button" class="btn btn--sm" data-bench="room">Chạy cả phòng</button>
    </div>
    <pre class="prompt bench-out" hidden></pre>
  </form>`;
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
.room { display: grid; grid-template-columns: 240px minmax(0, 1fr); gap: 16px; margin-top: 16px; align-items: start; }
.runs h2, .lane-title { margin: 0 0 10px; font-size: 12px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; color: var(--muted); }
#run-list { display: grid; gap: 8px; }
.runs { max-height: calc(100vh - 220px); overflow: auto; }
.run-all, .run-pick, .agent-pick { font: inherit; color: inherit; text-align: left; cursor: pointer; }
.run-all, .run, .agent { transition: transform 150ms var(--ease), border-color 150ms var(--ease), box-shadow 150ms var(--ease); }
.run-all:hover, .run:hover, .agent:hover { transform: translateY(-2px); }
.run-all:active, .run:active, .agent:active { transform: translateY(1px); }
.run-all { width: 100%; min-height: 44px; padding: 0 12px; border: 1px solid var(--line); border-radius: var(--r-lg); background: #fff; font-weight: 600; }
.run-all.is-on { border-color: var(--accent); background: var(--accent-soft); }
.run { position: relative; display: block; }
.run-pick { display: grid; gap: 2px; width: 100%; min-height: 44px; padding: 8px 10px 28px 12px; border: 1px solid var(--line); border-left: 3px solid var(--run, var(--line)); border-radius: var(--r-lg); background: #fff; }
.run.is-live .run-pick { padding-right: 64px; }
.run-live { margin-left: 6px; color: var(--warn); font-weight: 600; }
.run-open, .run-stop { position: absolute; bottom: 8px; min-height: 24px; padding: 0 8px; border-radius: var(--r-sm); font-size: 12px; font-weight: 600; }
.run-open { left: 12px; display: inline-flex; align-items: center; color: var(--accent); text-decoration: none; }
.run-open:hover { text-decoration: underline; }
.run-stop { right: 8px; border: 1px solid #f3c2bd; background: #fff; color: var(--bad); font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; }
.run-stop:hover { background: var(--bad-soft); }
.run.is-on .run-pick { border-color: var(--accent); background: var(--accent-soft); border-left-color: var(--run, var(--accent)); }
.run-meta { display: flex; justify-content: space-between; gap: 8px; color: var(--muted); font-size: 12px; }
.run-preview { font-weight: 600; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.run-path { color: var(--ink-2); font-size: 12px; }
.lanes { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.lane, .outside { min-width: 0; padding: 12px; border: 1px solid var(--line); border-radius: var(--r-xl); background: var(--surface); }
.lane { position: relative; }
.lane:not(:last-child)::after { content: ""; position: absolute; right: -8px; top: 22px; width: 7px; height: 7px; border-top: 1.5px solid var(--line-2); border-right: 1.5px solid var(--line-2); transform: rotate(45deg); }
.lane-agents, .outside-row { display: grid; gap: 8px; }
.outside { margin-top: 12px; }
.outside-row { grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); }
.rule-list { margin: 0; padding-left: 16px; display: grid; gap: 4px; color: var(--ink-2); font-size: 12px; }
.route-now { margin: 0 0 10px; color: var(--ink); font-size: 13px; font-weight: 600; }
.agent-when { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; margin-top: 4px; color: var(--ink-2); font-size: 12px; font-weight: 400; line-height: 1.4; }
.bench-note { color: var(--muted); font-size: 13px; }
textarea.input.bench-input { min-height: 120px; height: auto; padding: 8px 12px; line-height: 1.5; resize: vertical; }
.bench-out { max-height: 240px; }
.turn-result p { margin: 0; white-space: pre-wrap; }
.turn-block { max-height: 160px; overflow: auto; padding: 8px 10px; border-radius: var(--r-md); background: var(--surface-2); }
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
.card { display: grid; gap: 0; }
.card p { margin: 0; }
.card form { display: grid; gap: 8px; }
.kicker { color: var(--muted); font-size: 12px; font-weight: 500; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.prompt { margin: 0; max-height: 280px; overflow: auto; padding: 12px; border-radius: var(--r-md); background: var(--surface-2); white-space: pre-wrap; }
.gates, .hints { margin: 0; padding-left: 18px; display: grid; gap: 8px; }
.muted-line { color: var(--muted); }
.sheet-back, .node-sheet { position: fixed; z-index: 45; }
.sheet-back { inset: 0 0 0 var(--side); background: rgba(31, 35, 41, .28); opacity: 0; pointer-events: none; transition: opacity 180ms var(--ease); }
.node-sheet { z-index: 46; top: 0; right: 0; bottom: 0; width: min(440px, 100vw); display: flex; flex-direction: column; background: #fff; border-left: 1px solid var(--line); box-shadow: -12px 0 40px rgba(31, 35, 41, .12); transform: translateX(100%); visibility: hidden; pointer-events: none; transition: transform 220ms var(--ease), visibility 0s linear 220ms; }
#room-app.is-sheet .sheet-back { opacity: 1; }
#room-app.is-sheet .node-sheet { transform: none; visibility: visible; pointer-events: auto; transition: transform 220ms var(--ease), visibility 0s; }
.sheet-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 16px 8px 12px 20px; }
.sheet-tabs { display: flex; gap: 4px; padding: 0 20px; border-bottom: 1px solid var(--line); }
.sheet-tab { min-height: 36px; padding: 0 12px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--muted); font: inherit; font-weight: 600; cursor: pointer; }
.sheet-tab.is-on { color: var(--ink); border-bottom-color: var(--accent); }
.trace-turns, .trace-scores { display: flex; flex-wrap: wrap; gap: 6px; }
.trace-turn, .trace-score { min-width: 36px; min-height: 32px; padding: 0 10px; border: 1px solid var(--line-2); border-radius: var(--r-md); background: #fff; font: inherit; font-size: 13px; cursor: pointer; }
.trace-turn.is-on, .trace-score.is-on { border-color: var(--accent); background: var(--accent-soft); color: var(--accent-deep); font-weight: 600; }
.trace-grade { display: grid; gap: 8px; margin-top: 4px; padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--r-lg); background: #fafbfc; }
.trace-hint { margin: 0; color: var(--muted); font-size: 12.5px; }
.trace-grade textarea { min-height: 72px; padding: 8px 12px; line-height: 1.5; resize: vertical; }
.trace-grade .btn { width: 100%; }
.trace-block { display: grid; gap: 8px; margin-top: 16px; padding-top: 12px; border-top: 1px solid var(--line); }
.trace-block.is-focus { border-top-color: var(--accent); }
.trace-block h3 { margin: 0; font-size: 14px; }
.trace-fold { border: 1px solid var(--line); border-radius: var(--r-lg); background: #fff; }
.trace-fold summary { display: flex; align-items: center; gap: 8px; min-height: 40px; padding: 6px 10px 6px 12px; font-weight: 600; font-size: 13px; cursor: pointer; list-style: none; }
.trace-fold summary::-webkit-details-marker { display: none; }
.trace-fold summary::before { content: ""; width: 7px; height: 7px; flex: none; border-right: 1.5px solid var(--muted); border-bottom: 1.5px solid var(--muted); transform: rotate(-45deg); }
.trace-fold[open] summary::before { transform: rotate(45deg); margin-top: -3px; }
.trace-fold summary span { flex: 1; min-width: 0; }
.trace-copy { margin-left: auto; }
.trace-log { margin: 0; max-height: 360px; overflow: auto; padding: 10px 12px 12px; border-top: 1px solid var(--line); white-space: pre-wrap; overflow-wrap: anywhere; font: 12px/1.55 var(--font-mono); color: var(--ink); background: var(--surface-2); border-radius: 0 0 var(--r-lg) var(--r-lg); }
.trace-block p, .trace-tools { margin: 0; white-space: pre-wrap; }
.trace-tools { padding-left: 18px; color: var(--ink-2); }
.trace-path { margin: 0; color: var(--ok); font-size: 12px; }
.note-bar, .plan-card, .note-row { display: grid; gap: 6px; }
.note-bar { margin: 8px 0 12px; }
.note-row, .plan-card { padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--r-lg); background: #fff; }
.note-row { grid-template-columns: 18px minmax(0, 1fr); align-items: start; }
.note-row.is-settled { background: #f7f8fa; }
.note-grade { display: inline-grid; place-items: center; min-width: 22px; height: 22px; margin-right: 6px; border-radius: 99px; background: var(--accent-soft); color: var(--accent-deep); font-size: 12px; font-weight: 700; }
.note-line { margin: 2px 0 0; color: var(--ink-2); font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.plan-card h3 { margin: 0; font-size: 14px; }
.plan-body { margin: 0; max-height: 280px; overflow: auto; white-space: pre-wrap; font: 12px/1.5 var(--font-mono); }
.sheet-id { display: flex; align-items: center; gap: 12px; min-width: 0; }
.sheet-mark { width: 36px; height: 36px; flex: none; display: grid; place-items: center; border-radius: 10px; background: var(--accent); color: #fff; font-weight: 700; }
.sheet-name { min-width: 0; }
.sheet-head h2 { margin: 0; font-size: 16px; line-height: 1.3; font-weight: 600; letter-spacing: -.01em; }
.sheet-sub { margin: 2px 0 0; color: var(--muted); font: 500 12px/1.4 var(--font-mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sheet-close { width: 44px; height: 44px; flex: none; }
.sheet-close:hover { background: var(--hover); color: var(--ink); }
.sheet-scroll { flex: 1; min-height: 0; overflow: auto; padding: 8px 20px 28px; }
.turn-result { display: grid; gap: 6px; margin: 8px 0 4px; padding: 12px; border: 1px solid var(--line); border-radius: var(--r-lg); background: #fff; }
.turn-result .turn-block { background: var(--surface-2); }
.fold { border-top: 1px solid var(--line); }
.card .fold:first-child { border-top: 0; }
.fold summary { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 44px; padding: 10px 0; font-weight: 600; font-size: 14px; cursor: pointer; list-style: none; }
.fold summary::-webkit-details-marker { display: none; }
.fold summary::after { content: ""; width: 7px; height: 7px; flex: none; border-right: 1.5px solid var(--muted); border-bottom: 1.5px solid var(--muted); transform: rotate(45deg); transition: transform 150ms var(--ease); }
.fold[open] summary::after { transform: rotate(225deg); margin-top: 4px; }
.fold-body { padding: 0 0 14px; }
@media (prefers-reduced-motion: reduce) {
  .run-all, .run, .agent, .sheet-back, .node-sheet, .fold summary::after { transition: none; }
  .run-all:hover, .run:hover, .agent:hover, .run-all:active, .run:active, .agent:active { transform: none; }
}
@media (max-width: 1360px) and (min-width: 1024px) {
  .lanes { grid-template-columns: 1fr 1fr; }
  .lane::after { content: none; }
}
@media (max-width: 1023px) {
  .sheet-back { left: 0; }
  .lanes { grid-template-columns: 1fr 1fr; }
  .lane::after { content: none; }
}
@media (max-width: 860px) {
  .room { grid-template-columns: 1fr; }
  .runs { max-height: none; }
  .lane::after { content: none; }
}
@media (max-width: 640px) {
  .lanes, .outside-row { grid-template-columns: 1fr; }
  .node-sheet { width: 100vw; }
  .sheet-head .actions, .card .actions .btn { width: 100%; }
  .card .actions { display: grid; }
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
  const sheet = document.getElementById("node-sheet");
  let resultKey = "";
  const setSheet = (open) => {
    root.classList.toggle("is-sheet", open);
    if (sheet) {
      sheet.inert = !open;
      sheet.setAttribute("aria-hidden", open ? "false" : "true");
    }
  };
  const paintSheet = (id) => {
    const agent = flow.querySelector('.agent[data-id="' + CSS.escape(id) + '"]');
    const card = root.querySelector('[data-card="' + CSS.escape(id) + '"]');
    const title = document.getElementById("sheet-title");
    const sub = document.getElementById("sheet-sub");
    const mark = document.getElementById("sheet-mark");
    const label = (agent instanceof HTMLElement && agent.dataset.label) || id;
    if (title) title.textContent = label;
    if (mark) mark.textContent = label.slice(0, 1).toUpperCase();
    const bits = [id];
    if (card instanceof HTMLElement && card.dataset.place) bits.push(card.dataset.place);
    if (card instanceof HTMLElement && card.dataset.kind) bits.push(card.dataset.kind);
    if (sub) sub.textContent = bits.join(" · ");
  };
  const selectAgent = (id) => {
    for (const card of root.querySelectorAll("[data-card]")) {
      if (card instanceof HTMLElement) card.hidden = id === "" || card.dataset.card !== id;
    }
    for (const agent of flow.querySelectorAll(".agent")) {
      const on = id !== "" && agent.dataset.id === id;
      agent.classList.toggle("is-selected", on);
      const pick = agent.querySelector(".agent-pick");
      if (pick) pick.setAttribute("aria-pressed", String(on));
    }
    for (const row of document.querySelectorAll("[data-pick-agent]")) {
      if (row instanceof HTMLElement) row.setAttribute("aria-pressed", String(id !== "" && row.dataset.pickAgent === id));
    }
    if (id) paintSheet(id);
  };
  const closeSheet = () => {
    const back = document.activeElement;
    const inside = sheet instanceof HTMLElement && back instanceof Node && sheet.contains(back);
    const returnTo = picked;
    setSheet(false);
    selectAgent("");
    picked = "";
    resultKey = "";
    const box = document.getElementById("turn-result");
    if (box) box.hidden = true;
    if (inside && returnTo) {
      const pick = flow.querySelector('.agent[data-id="' + CSS.escape(returnTo) + '"] .agent-pick');
      if (pick instanceof HTMLElement) pick.focus();
    }
  };
  const openSheet = (id, toggle) => {
    if (!id) return;
    if (toggle && picked === id && root.classList.contains("is-sheet")) {
      closeSheet();
      return;
    }
    const was = root.classList.contains("is-sheet");
    picked = id;
    selectAgent(id);
    setSheet(true);
    syncTabs(id);
    if (id === "tuner") setSheetTab("plan");
    else if (sheetTab === "plan") setSheetTab("ho-so");
    else if (sheetTab === "notes") refreshNotes();
    showResult();
    refreshTrace();
    if (!was) {
      const close = document.getElementById("sheet-close");
      if (close instanceof HTMLElement) close.focus();
    }
  };
  if (!root.classList.contains("is-sheet") && sheet) sheet.inert = true;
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
      if (!box || picked === "") {
        if (box) box.hidden = true;
        return;
      }
      const data = picked === "classify" ? classify : await loadTurn(picked);
      if (current + "|" + picked !== key) return;
      box.replaceChildren();
      const addBlock = (label, text) => {
        const title = document.createElement("p");
        title.className = "kicker";
        title.textContent = label;
        const body = document.createElement("div");
        body.className = "turn-block";
        const p = document.createElement("p");
        p.textContent = text;
        body.appendChild(p);
        box.append(title, body);
      };
      addBlock("Đầu vào của phiên này", data && data.input ? data.input : "Phiên không còn tin người dùng.");
      const lines = !data || data.kind === "absent" ? (data && data.lines && data.lines.length ? data.lines : ["Phiên này không gọi agent này."]) : (data.lines || []);
      addBlock("Đầu ra", lines.join("\\n"));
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
    for (const row of document.querySelectorAll(".bot[data-bot]")) {
      if (!(row instanceof HTMLElement)) continue;
      const on = active !== null && (active.names || []).includes(row.dataset.bot);
      row.dataset.onPath = on ? "1" : "0";
      if (on) row.style.setProperty("--run", color);
      else row.style.removeProperty("--run");
    }
    if (trail) {
      trail.textContent = active
        ? when(active.at) + " · " + pathOf(active.names || [])
        : "Toàn bộ workflow · " + (sessions.length ? sessions.length + " phiên" : "chưa có phiên");
    }
    showResult();
    refreshTrace();
  };
  const renderRuns = () => {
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
      row.className = "run" + (session.running ? " is-live" : "");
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
      if (session.running) {
        const live = document.createElement("span");
        live.className = "run-live";
        live.textContent = " · Đang chạy";
        path.append(live);
      }
      pick.append(meta, preview, path);
      const openTalk = document.createElement("a");
      openTalk.className = "run-open";
      openTalk.href = "#hoi-thoai";
      openTalk.dataset.openSession = session.id;
      openTalk.textContent = "Việc đã làm";
      row.append(pick, openTalk);
      if (session.running) {
        const halt = document.createElement("button");
        halt.type = "button";
        halt.className = "run-stop";
        halt.textContent = "Dừng";
        row.append(halt);
      }
      runs.appendChild(row);
    });
  };
  flow.addEventListener("click", (event) => {
    const pick = event.target instanceof Element ? event.target.closest(".agent-pick") : null;
    if (!(pick instanceof HTMLElement)) return;
    const agent = pick.closest(".agent");
    if (agent instanceof HTMLElement && agent.dataset.id) openSheet(agent.dataset.id, true);
  });
  const halt = async (sessionId) => {
    if (!root.dataset.stop || !sessionId) return;
    try {
      const res = await fetch(root.dataset.stop, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ session: sessionId }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        window.poToast(body.error || "Chưa dừng được.", "bad");
        return;
      }
      window.poToast(body.interrupted ? "Đã dừng lượt đang chạy." : "Không có lượt đang chạy trên server này.", body.interrupted ? "ok" : "bad");
      signature = "";
      load();
    } catch {
      window.poToast("Chưa dừng được.", "bad");
    }
  };
  let sheetTab = "ho-so";
  for (const button of root.querySelectorAll("[data-sheet-tab].is-on")) {
    if (button instanceof HTMLElement && button.dataset.sheetTab) sheetTab = button.dataset.sheetTab;
  }
  let traceSession = "";
  let tracePayload = null;
  let traceTurn = 0;
  const traceBox = document.getElementById("trace-log");
  const setSheetTab = (tab) => {
    sheetTab = tab;
    for (const button of root.querySelectorAll("[data-sheet-tab]")) {
      const on = button.dataset.sheetTab === tab;
      button.classList.toggle("is-on", on);
      button.setAttribute("aria-pressed", String(on));
    }
    for (const panel of root.querySelectorAll("[data-sheet-panel]")) {
      if (panel instanceof HTMLElement) panel.hidden = panel.dataset.sheetPanel !== tab;
    }
    if (tab === "trace-log") refreshTrace();
    if (tab === "notes") refreshNotes();
    if (tab === "plan") refreshPlans();
  };
  const syncTabs = (id) => {
    const tuner = id === "tuner";
    for (const button of root.querySelectorAll("[data-sheet-tab]")) {
      if (!(button instanceof HTMLElement)) continue;
      button.hidden = tuner ? button.dataset.sheetTab !== "plan" : button.dataset.sheetTab === "plan";
    }
  };
  const toolLine = (tool) => tool.detail ? tool.name + " · " + tool.detail : tool.name;
  const agentLog = (agent) => {
    if (typeof agent.log === "string" && agent.log.trim() !== "") return agent.log;
    const lines = ["# Tiếp nhận", "", agent.input || "Không có input.", ""];
    if (Array.isArray(agent.tools) && agent.tools.length) {
      lines.push("# Tool", "");
      for (const tool of agent.tools) lines.push("- " + toolLine(tool));
      lines.push("");
    }
    lines.push("# Kết quả", "", agent.output || "Chưa có câu trả lời.");
    return lines.join("\\n");
  };
  const turnLog = (turn) => {
    if (typeof turn.log === "string" && turn.log.trim() !== "") return turn.log;
    const lines = ["# Tin", "", turn.preview || "Không có chữ.", ""];
    for (const agent of turn.agents || []) lines.push("# " + (labels.get(agent.id) || agent.id), "", agentLog(agent), "");
    return lines.join("\\n").trim();
  };
  const logFold = (parent, text, open) => {
    const fold = document.createElement("details");
    fold.className = "trace-fold";
    if (open) fold.open = true;
    const summary = document.createElement("summary");
    const count = (text.match(/^# Bước /gm) || []).length;
    const label = document.createElement("span");
    label.textContent = count ? "Log trace · " + count + " bước" : "Log trace";
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "btn btn--sm trace-copy";
    copy.dataset.copyLog = "";
    copy.textContent = "Chép log";
    summary.append(label, copy);
    const pre = document.createElement("pre");
    pre.className = "trace-log";
    pre.textContent = text;
    fold.append(summary, pre);
    parent.append(fold);
  };
  const addText = (parent, className, text) => {
    const node = document.createElement("p");
    node.className = className;
    node.textContent = text;
    parent.append(node);
    return node;
  };
  const gradePanel = (parent, scope, agent) => {
    const panel = document.createElement("form");
    panel.className = "trace-grade";
    panel.dataset.scope = scope;
    panel.dataset.agent = agent;
    const row = document.createElement("div");
    row.className = "trace-scores";
    row.setAttribute("role", "radiogroup");
    row.setAttribute("aria-label", "Điểm");
    for (let grade = 1; grade <= 5; grade += 1) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "trace-score";
      button.dataset.grade = String(grade);
      button.setAttribute("aria-pressed", "false");
      button.textContent = String(grade);
      row.append(button);
    }
    const hint = document.createElement("p");
    hint.className = "trace-hint";
    hint.textContent = "Chọn điểm. Hồ sơ chỉ ghi khi bấm Ghi hồ sơ.";
    const area = document.createElement("textarea");
    area.className = "input";
    area.rows = 2;
    area.maxLength = 2000;
    area.dataset.role = "note";
    area.placeholder = "Điểm sai, nếu có.";
    area.hidden = true;
    const wish = document.createElement("textarea");
    wish.className = "input";
    wish.rows = 2;
    wish.maxLength = 2000;
    wish.dataset.role = "wish";
    wish.placeholder = "Output mong muốn, không bắt buộc.";
    wish.hidden = true;
    const go = document.createElement("button");
    go.type = "submit";
    go.className = "btn btn--primary";
    go.disabled = true;
    go.textContent = "Ghi hồ sơ";
    panel.append(row, hint, area, wish, go);
    parent.append(panel);
  };
  const renderTrace = () => {
    if (!traceBox) return;
    const stay = current + "|" + traceTurn + "|" + picked;
    if (traceBox.dataset.stay === stay && traceBox.contains(document.activeElement)) return;
    traceBox.replaceChildren();
    traceBox.dataset.stay = stay;
    addText(traceBox, "bench-note", "Chọn điểm rồi bấm Ghi hồ sơ. Điểm 1 đến 3 cần một dòng điểm sai. Output mong muốn không bắt buộc. Cùng phiên, cùng agent, cùng lượt thì ghi đè.");
    const turns = tracePayload && Array.isArray(tracePayload.turns) ? tracePayload.turns : [];
    if (turns.length === 0) {
      addText(traceBox, "bench-note", "Phiên này chưa có lượt nào.");
      return;
    }
    const picks = document.createElement("div");
    picks.className = "trace-turns";
    for (const turn of turns) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "trace-turn" + (turn.index === traceTurn ? " is-on" : "");
      button.dataset.traceTurn = String(turn.index);
      button.textContent = "Lượt " + turn.index;
      button.title = turn.preview || "";
      picks.append(button);
    }
    traceBox.append(picks);
    const turn = turns.find((row) => row.index === traceTurn) || turns[turns.length - 1];
    traceTurn = turn.index;
    const sessionHead = document.createElement("section");
    sessionHead.className = "trace-block";
    const sessionTitle = document.createElement("h3");
    sessionTitle.textContent = "Cả phiên";
    sessionHead.append(sessionTitle);
    addText(sessionHead, "bench-note", turn.preview || "Không có chữ.");
    logFold(sessionHead, turnLog(turn), false);
    gradePanel(sessionHead, "session", "");
    traceBox.append(sessionHead);
    for (const agent of turn.agents || []) {
      const block = document.createElement("section");
      block.className = "trace-block" + (agent.id === picked ? " is-focus" : "");
      const title = document.createElement("h3");
      title.textContent = labels.get(agent.id) || agent.id;
      block.append(title);
      logFold(block, agentLog(agent), agent.id === picked);
      gradePanel(block, "agent", agent.id);
      traceBox.append(block);
    }
  };
  const refreshTrace = async () => {
    if (sheetTab !== "trace-log" || !traceBox) return;
    if (current === "all" || !picked) {
      traceBox.dataset.stay = "";
      traceBox.replaceChildren();
      addText(traceBox, "bench-note", current === "all" ? "Chọn một phiên ở cột trái, rồi mở tab này." : "Chọn một agent.");
      return;
    }
    if (traceSession !== current || !tracePayload) {
      const sessionId = current;
      traceSession = sessionId;
      tracePayload = null;
      traceBox.dataset.stay = "";
      traceBox.replaceChildren();
      addText(traceBox, "bench-note", "Đang đọc log…");
      try {
        const res = await fetch((root.dataset.trace || "") + "?session=" + encodeURIComponent(sessionId), { cache: "no-store" });
        const body = await res.json().catch(() => ({}));
        if (traceSession !== sessionId) return;
        if (!res.ok) {
          traceBox.replaceChildren();
          addText(traceBox, "bench-note", body.error || "Không đọc được log.");
          return;
        }
        tracePayload = body;
        const turns = Array.isArray(body.turns) ? body.turns : [];
        traceTurn = turns.length ? turns[turns.length - 1].index : 0;
      } catch {
        if (traceSession !== sessionId) return;
        traceBox.replaceChildren();
        addText(traceBox, "bench-note", "Không đọc được log.");
        return;
      }
    }
    renderTrace();
  };
  const saveCase = async (panel, scope, agent, grade, note, wish) => {
    const payload = { session: current, turn: traceTurn, scope, grade, note, wish };
    if (agent) payload.agent = agent;
    const res = await fetch(root.dataset.case || "", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      window.poToast(body.error || "Chưa ghi được hồ sơ.", "bad");
      return false;
    }
    window.poToast("Đã ghi " + (body.path || "hồ sơ") + ".", "ok");
    let path = panel.querySelector(".trace-path");
    if (!(path instanceof HTMLElement)) {
      path = document.createElement("p");
      path.className = "trace-path";
      panel.append(path);
    }
    path.textContent = "Đã ghi " + (body.path || "hồ sơ") + ".";
    return true;
  };
  root.addEventListener("click", (event) => {
    const tab = event.target instanceof Element ? event.target.closest("[data-sheet-tab]") : null;
    if (!(tab instanceof HTMLElement) || !tab.dataset.sheetTab) return;
    setSheetTab(tab.dataset.sheetTab);
  });
  if (traceBox) {
    traceBox.addEventListener("click", async (event) => {
      if (!(event.target instanceof Element)) return;
      const copy = event.target.closest("[data-copy-log]");
      if (copy instanceof HTMLButtonElement) {
        event.preventDefault();
        event.stopPropagation();
        const pre = copy.closest("details")?.querySelector(".trace-log");
        const text = pre instanceof HTMLElement ? pre.textContent || "" : "";
        if (text.trim() === "") {
          window.poToast("Log trống.", "bad");
          return;
        }
        navigator.clipboard.writeText(text).then(
          () => window.poToast("Đã chép log.", "ok"),
          () => window.poToast("Trình duyệt chặn clipboard.", "bad"),
        );
        return;
      }
      const turnButton = event.target.closest("[data-trace-turn]");
      if (turnButton instanceof HTMLElement) {
        traceTurn = Number(turnButton.dataset.traceTurn || "0");
        traceBox.dataset.stay = "";
        renderTrace();
        return;
      }
      const gradeButton = event.target.closest("[data-grade]");
      if (!(gradeButton instanceof HTMLButtonElement)) return;
      const panel = gradeButton.closest(".trace-grade");
      if (!(panel instanceof HTMLFormElement)) return;
      const grade = Number(gradeButton.dataset.grade || "0");
      panel.dataset.grade = String(grade);
      for (const button of panel.querySelectorAll("[data-grade]")) {
        const on = button === gradeButton;
        button.classList.toggle("is-on", on);
        button.setAttribute("aria-pressed", String(on));
      }
      const area = panel.querySelector("[data-role=note]");
      const wish = panel.querySelector("[data-role=wish]");
      const hint = panel.querySelector(".trace-hint");
      const go = panel.querySelector("button[type=submit]");
      if (go instanceof HTMLButtonElement) go.disabled = false;
      if (hint) hint.textContent = grade <= 3 ? "Điểm 1 đến 3 cần một dòng điểm sai. Output mong muốn không bắt buộc." : "Điểm 4 và 5 không cần điểm sai. Output mong muốn không bắt buộc.";
      if (area instanceof HTMLTextAreaElement) {
        area.hidden = false;
        area.placeholder = grade <= 3 ? "Điểm sai. Bắt buộc khi điểm từ 1 đến 3." : "Điểm sai, không bắt buộc.";
      }
      if (wish instanceof HTMLTextAreaElement) wish.hidden = false;
    });
    traceBox.addEventListener("submit", async (event) => {
      const panel = event.target;
      if (!(panel instanceof HTMLFormElement) || !panel.classList.contains("trace-grade")) return;
      event.preventDefault();
      const grade = Number(panel.dataset.grade || "0");
      if (grade < 1) {
        window.poToast("Chọn điểm trước khi ghi.", "bad");
        return;
      }
      const area = panel.querySelector("[data-role=note]");
      const wishBox = panel.querySelector("[data-role=wish]");
      const note = area instanceof HTMLTextAreaElement ? area.value.trim() : "";
      const wish = wishBox instanceof HTMLTextAreaElement ? wishBox.value.trim() : "";
      if (grade <= 3 && note === "") {
        window.poToast("Điền điểm sai trước khi ghi.", "bad");
        if (area instanceof HTMLTextAreaElement) area.focus();
        return;
      }
      const go = panel.querySelector("button[type=submit]");
      if (go instanceof HTMLButtonElement) go.disabled = true;
      await saveCase(panel, panel.dataset.scope || "agent", panel.dataset.agent || "", grade, note, wish);
      if (go instanceof HTMLButtonElement) go.disabled = false;
    });
  }
  runs.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest(".run-stop")) {
      const row = event.target.closest("[data-session]");
      if (row instanceof HTMLElement) halt(row.dataset.session || "");
      return;
    }
    if (event.target.closest(".run-open")) return;
    const row = event.target.closest("[data-session]");
    if (!(row instanceof HTMLElement) || !row.dataset.session) return;
    current = row.dataset.session;
    paint();
    showResult();
  });
  document.addEventListener("click", (event) => {
    const row = event.target instanceof Element ? event.target.closest("[data-pick-agent]") : null;
    if (!(row instanceof HTMLElement) || !row.dataset.pickAgent) return;
    openSheet(row.dataset.pickAgent, false);
    if (location.hash !== "#phong") location.hash = "#phong";
    else document.getElementById("phong")?.scrollIntoView({ block: "start" });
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
      if (picked === id) paintSheet(id);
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
  document.getElementById("sheet-close")?.addEventListener("click", closeSheet);
  root.addEventListener("click", (event) => {
    if (!root.classList.contains("is-sheet")) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (sheet && sheet.contains(target)) return;
    if (target.closest(".agent-pick, [data-session], a, button, input, textarea")) return;
    closeSheet();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && root.classList.contains("is-sheet")) closeSheet();
  });
  if (sheet) {
    sheet.addEventListener("keydown", (event) => {
      if (event.key !== "Tab" || !root.classList.contains("is-sheet")) return;
      const items = [...sheet.querySelectorAll("button, a, input, textarea, select, summary")].filter((el) => !el.disabled && el.offsetParent !== null);
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });
  }
  let showSettled = false;
  let showDone = false;
  let planBusy = false;
  const noteBox = document.getElementById("note-list");
  const planBox = document.getElementById("plan-list");
  const renderNote = (parent, note) => {
    const row = document.createElement("label");
    row.className = "note-row" + (note.settled ? " is-settled" : "");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.dataset.case = note.path || "";
    const copy = document.createElement("div");
    const title = document.createElement("span");
    const grade = document.createElement("span");
    grade.className = "note-grade";
    grade.textContent = String(note.grade || "");
    title.append(grade, document.createTextNode(" " + (note.path || "")));
    const wrong = document.createElement("p");
    wrong.className = "note-line";
    wrong.textContent = note.wrong ? "Điểm sai: " + note.wrong : "Không có điểm sai.";
    const wish = document.createElement("p");
    wish.className = "note-line";
    wish.textContent = note.wish ? "Mong muốn: " + note.wish : "Chưa có output mong muốn.";
    copy.append(title, wrong, wish);
    row.append(input, copy);
    parent.append(row);
  };
  const renderPlan = (parent, plan) => {
    const card = document.createElement("article");
    card.className = "plan-card";
    const title = document.createElement("h3");
    const status = plan.status === "approved" ? "Đã duyệt" : plan.status === "done" ? "Đã làm" : "Nháp";
    title.textContent = (labels.get(plan.agent) || plan.agent) + " · " + status;
    const meta = document.createElement("p");
    meta.className = "note-line";
    const count = Array.isArray(plan.cases) ? plan.cases.length : 0;
    meta.textContent = (plan.path || "") + " · " + count + " ghi chú";
    const fold = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "Đọc plan";
    const pre = document.createElement("pre");
    pre.className = "plan-body";
    pre.textContent = plan.body || plan.preview || "";
    fold.append(summary, pre);
    card.append(title, meta, fold);
    if (plan.status !== "done") {
      const actions = document.createElement("div");
      actions.className = "actions";
      if (plan.status === "draft") {
        const approve = document.createElement("button");
        approve.type = "button";
        approve.className = "btn btn--primary btn--sm";
        approve.dataset.approvePlan = plan.path || "";
        approve.textContent = "Duyệt";
        actions.append(approve);
      }
      const done = document.createElement("button");
      done.type = "button";
      done.className = "btn btn--sm";
      done.dataset.donePlan = plan.path || "";
      done.textContent = "Đã làm";
      actions.append(done);
      card.append(actions);
    }
    parent.append(card);
  };
  const refreshNotes = async () => {
    if (sheetTab !== "notes" || !noteBox || !picked || picked === "tuner") return;
    const agent = picked;
    noteBox.replaceChildren();
    addText(noteBox, "bench-note", "Đang đọc ghi chú…");
    try {
      const res = await fetch((root.dataset.cases || "") + "?agent=" + encodeURIComponent(agent) + (showSettled ? "&all=1" : ""), { cache: "no-store" });
      const body = await res.json().catch(() => ({}));
      if (picked !== agent || sheetTab !== "notes") return;
      noteBox.replaceChildren();
      if (!res.ok) {
        addText(noteBox, "bench-note", body.error || "Không đọc được ghi chú.");
        return;
      }
      const bar = document.createElement("div");
      bar.className = "note-bar";
      addText(bar, "bench-note", body.openPlan ? "Plan đang mở " + body.openPlan + ". Lập plan sẽ viết lại file đó." : "Tick ghi chú của agent này rồi bấm Lập plan.");
      const actions = document.createElement("div");
      actions.className = "actions";
      const make = document.createElement("button");
      make.type = "button";
      make.className = "btn btn--primary btn--sm";
      make.dataset.makePlan = "1";
      make.textContent = "Lập plan";
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "btn btn--sm";
      toggle.dataset.showSettled = "1";
      toggle.textContent = showSettled ? "Ẩn đã làm" : "Hiện đã làm";
      actions.append(make, toggle);
      bar.append(actions);
      noteBox.append(bar);
      const notes = Array.isArray(body.notes) ? body.notes : [];
      if (notes.length === 0) {
        addText(noteBox, "bench-note", showSettled ? "Chưa có ghi chú." : "Chưa có ghi chú đang mở.");
        return;
      }
      for (const note of notes) renderNote(noteBox, note);
    } catch {
      if (picked !== agent) return;
      noteBox.replaceChildren();
      addText(noteBox, "bench-note", "Không đọc được ghi chú.");
    }
  };
  const refreshPlans = async () => {
    if (sheetTab !== "plan" || !planBox) return;
    planBox.replaceChildren();
    addText(planBox, "bench-note", "Đang đọc plan…");
    try {
      const res = await fetch((root.dataset.plans || "") + (showDone ? "?all=1" : ""), { cache: "no-store" });
      const body = await res.json().catch(() => ({}));
      if (sheetTab !== "plan") return;
      planBox.replaceChildren();
      addText(planBox, "bench-note", "Plan do Tối ưu viết. Duyệt viết lại trước/sau trong cùng file và không sửa prompt. Đã làm thì ẩn plan cùng các ghi chú của plan đó.");
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "btn btn--sm";
      toggle.dataset.showDone = "1";
      toggle.textContent = showDone ? "Ẩn đã làm" : "Hiện đã làm";
      planBox.append(toggle);
      if (!res.ok) {
        addText(planBox, "bench-note", body.error || "Không đọc được plan.");
        return;
      }
      const plans = Array.isArray(body.plans) ? body.plans : [];
      if (plans.length === 0) {
        addText(planBox, "bench-note", showDone ? "Chưa có plan." : "Chưa có plan đang mở.");
        return;
      }
      for (const plan of plans) renderPlan(planBox, plan);
    } catch {
      planBox.replaceChildren();
      addText(planBox, "bench-note", "Không đọc được plan.");
    }
  };
  if (noteBox) {
    noteBox.addEventListener("click", async (event) => {
      if (!(event.target instanceof Element) || planBusy) return;
      if (event.target.closest("[data-show-settled]")) {
        showSettled = !showSettled;
        refreshNotes();
        return;
      }
      if (!event.target.closest("[data-make-plan]")) return;
      const paths = [...noteBox.querySelectorAll("input[data-case]:checked")].map((input) => input.dataset.case || "").filter(Boolean);
      if (paths.length === 0) {
        window.poToast("Chọn ít nhất một ghi chú.", "bad");
        return;
      }
      planBusy = true;
      try {
        const res = await fetch(root.dataset.plan || "", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ agent: picked, paths }),
        });
        const sent = await res.json().catch(() => ({}));
        if (!res.ok || !sent.sessionId) {
          window.poToast(sent.error || "Chưa lập được plan.", "bad");
          return;
        }
        window.poToast(sent.replaces ? "Đang viết lại plan đang mở…" : "Đang lập plan…", "ok");
        const text = await benchText(sent.sessionId);
        window.poToast(text, String(text).includes("cases/plans/") ? "ok" : "bad");
        signature = "";
        load();
      } catch {
        window.poToast("Chưa lập được plan.", "bad");
      } finally {
        planBusy = false;
      }
    });
  }
  if (planBox) {
    planBox.addEventListener("click", async (event) => {
      if (!(event.target instanceof Element) || planBusy) return;
      if (event.target.closest("[data-show-done]")) {
        showDone = !showDone;
        refreshPlans();
        return;
      }
      const approve = event.target.closest("[data-approve-plan]");
      const done = event.target.closest("[data-done-plan]");
      if (!(approve instanceof HTMLElement) && !(done instanceof HTMLElement)) return;
      const file = approve instanceof HTMLElement ? approve.dataset.approvePlan || "" : done.dataset.donePlan || "";
      if (file === "") return;
      planBusy = true;
      try {
        if (done instanceof HTMLElement && !(approve instanceof HTMLElement)) {
          const res = await fetch(root.dataset.planDone || "", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ file }),
          });
          const body = await res.json().catch(() => ({}));
          if (!res.ok) {
            window.poToast(body.error || "Chưa đánh dấu được.", "bad");
            return;
          }
          window.poToast("Đã ẩn plan và các ghi chú của nó.", "ok");
          refreshPlans();
          return;
        }
        const res = await fetch(root.dataset.planApprove || "", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ file }),
        });
        const sent = await res.json().catch(() => ({}));
        if (!res.ok || !sent.sessionId) {
          window.poToast(sent.error || "Chưa duyệt được.", "bad");
          return;
        }
        window.poToast("Đang viết lại plan…", "ok");
        const text = await benchText(sent.sessionId);
        window.poToast(text, String(text).includes("cases/plans/") ? "ok" : "bad");
        refreshPlans();
      } catch {
        window.poToast("Chưa xong.", "bad");
      } finally {
        planBusy = false;
      }
    });
  }
  paint();
  if (sheetTab === "plan") refreshPlans();
  for (const row of document.querySelectorAll("[data-pick-agent]")) {
    if (row instanceof HTMLElement) row.setAttribute("aria-pressed", String(row.dataset.pickAgent === picked));
  }
  syncRun();
  load();
  setInterval(() => { if (!document.hidden) { syncRun(); load(); } }, 4000);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const benchText = async (sessionId) => {
    const url = root.dataset.talk || "";
    for (let i = 0; i < 60; i += 1) {
      await sleep(2000);
      try {
        const res = await fetch(url + "?session=" + encodeURIComponent(sessionId), { cache: "no-store" });
        if (!res.ok) continue;
        const body = await res.json();
        if (body.status === "running" || body.waiting) continue;
        const items = Array.isArray(body.items) ? body.items : [];
        const says = items.filter((item) => item && item.kind === "say" && item.text);
        if (says.length) return says[says.length - 1].text;
        if (body.status === "failed") return "Phiên lỗi.";
        if (body.status === "cancelled") return "Đã dừng.";
        return "Không thấy câu trả lời.";
      } catch {
        return "Chưa đọc được phiên.";
      }
    }
    return "Vẫn đang chạy. Mở Hội thoại để xem tiếp.";
  };
  root.addEventListener("click", async (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-bench]") : null;
    if (!(button instanceof HTMLButtonElement)) return;
    const form = button.closest("[data-bench-form]");
    if (!(form instanceof HTMLFormElement) || !root.dataset.talk) return;
    const mode = button.dataset.bench || "agent";
    const id = form.dataset.id || "";
    const data = new FormData(form);
    const body = String(data.get("body") || "").trim();
    const roomText = String(data.get("room") || "").trim();
    const message = mode === "room"
      ? (form.dataset.room === "1" ? roomText : body)
      : (root.dataset.benchMark || "[product-ops bench]") + "\\nagent: " + id + "\\n---\\n" + body;
    if ((mode === "agent" && body === "") || (mode === "room" && message.trim() === "")) {
      window.poToast("Điền input trước khi chạy.", "bad");
      return;
    }
    const out = form.querySelector(".bench-out");
    const buttons = [...form.querySelectorAll("[data-bench]")];
    for (const item of buttons) item.disabled = true;
    if (out) {
      out.hidden = false;
      out.textContent = "Đang chạy…";
    }
    try {
      const res = await fetch(root.dataset.talk, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message }),
      });
      const sent = await res.json().catch(() => ({}));
      if (!res.ok || !sent.sessionId) {
        window.poToast(sent.error || "Chưa gửi được.", "bad");
        if (out) out.textContent = sent.error || "Chưa gửi được.";
        return;
      }
      signature = "";
      load();
      const text = await benchText(sent.sessionId);
      if (out) out.textContent = text;
      signature = "";
      load();
    } catch {
      window.poToast("Chưa gửi được.", "bad");
      if (out) out.textContent = "Chưa gửi được.";
    } finally {
      for (const item of buttons) item.disabled = false;
    }
  });
})();
`;
