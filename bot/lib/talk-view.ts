import { escapeAttr, type BoardPart } from "./ui-shell";

export function renderTalkPart(base: string): BoardPart {
  const body = `<div class="wrap" id="talk-app" data-talk="${escapeAttr(`${base}/v1/channels/map/talk`)}" data-trail="${escapeAttr(`${base}/v1/channels/map/trail`)}">
    <header class="page-head">
      <div>
        <h2>Hội thoại</h2>
        <p class="lede">Phiên trên máy này. Gửi tin mới hoặc mở một phiên đã có.</p>
      </div>
      <div class="actions"><button type="button" class="btn" id="talk-new">Hội thoại mới</button></div>
    </header>
    <div class="talk-grid">
      <div id="talk-list" aria-label="Phiên"></div>
      <section class="talk-main" aria-labelledby="talk-title">
        <p class="talk-title" id="talk-title">Hội thoại mới</p>
        <div id="talk-log"></div>
        <form class="talk-form" id="talk-form">
          <textarea class="input" id="talk-input" name="message" rows="3" maxlength="20000" placeholder="Nhắn cho product-ops" required></textarea>
          <button type="submit" class="btn btn--primary" id="talk-send">Gửi</button>
        </form>
      </section>
    </div>
  </div>`;
  return { body, css: TALK_CSS, script: TALK_SCRIPT };
}

const TALK_CSS = `
.talk-grid { display: grid; grid-template-columns: 260px minmax(0, 1fr); gap: 16px; margin-top: 16px; align-items: stretch; }
#talk-list { display: grid; align-content: start; gap: 8px; max-height: 72vh; overflow: auto; }
.talk-pick { display: grid; gap: 2px; width: 100%; min-height: 44px; padding: 8px 10px; border: 1px solid var(--line); border-radius: var(--r-lg); background: #fff; font: inherit; color: inherit; text-align: left; cursor: pointer; }
.talk-pick.is-on { border-color: var(--accent); background: var(--accent-soft); }
.talk-pick span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.talk-pick .meta { color: var(--muted); font-size: 12px; }
.talk-main { display: flex; flex-direction: column; min-width: 0; min-height: 72vh; max-height: 72vh; border: 1px solid var(--line); border-radius: var(--r-xl); background: #fff; }
.talk-title { margin: 0; padding: 12px 16px; border-bottom: 1px solid var(--line); font: 500 13px var(--font-mono); color: var(--ink-2); }
#talk-log { flex: 1; overflow: auto; padding: 16px; display: grid; gap: 10px; align-content: start; }
.bubble { margin: 0; padding: 10px 12px; border-radius: var(--r-lg); white-space: pre-wrap; overflow-wrap: anywhere; }
.bubble.user { background: var(--accent-soft); }
.bubble.say { background: var(--surface-2); }
.thought { border: 1px solid var(--line); border-radius: var(--r-md); background: #fafbfc; }
.thought summary { min-height: 36px; padding: 8px 12px; cursor: pointer; color: var(--muted); font-size: 13px; }
.thought p { margin: 0; padding: 0 12px 10px; color: var(--ink-2); font-size: 13px; white-space: pre-wrap; }
.run-row { display: flex; justify-content: space-between; gap: 12px; padding: 8px 12px; border: 1px solid var(--line); border-radius: var(--r-md); }
.run-row strong { font-size: 14px; }
.run-row span { color: var(--muted); font: 500 12px var(--font-mono); }
.talk-form { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: end; padding: 12px; border-top: 1px solid var(--line); }
.talk-form textarea { min-height: 72px; padding: 10px 12px; resize: vertical; }
.talk-status { margin: 0; color: var(--muted); font-size: 13px; }
@media (max-width: 860px) {
  .talk-grid { grid-template-columns: 1fr; }
  #talk-list, .talk-main { max-height: none; }
  #talk-list { max-height: 240px; }
}
`;

const TALK_SCRIPT = `
(() => {
  const root = document.getElementById("talk-app");
  const list = document.getElementById("talk-list");
  const log = document.getElementById("talk-log");
  const title = document.getElementById("talk-title");
  const form = document.getElementById("talk-form");
  const input = document.getElementById("talk-input");
  const send = document.getElementById("talk-send");
  if (!root || !list || !log || !title || !(form instanceof HTMLFormElement) || !(input instanceof HTMLTextAreaElement) || !(send instanceof HTMLButtonElement)) return;
  let current = "";
  let signature = "";
  let talkKey = "";
  let sessions = [];
  const when = (at) => new Date(at).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit", timeZone: "Asia/Ho_Chi_Minh" });
  const paintList = () => {
    list.replaceChildren();
    if (sessions.length === 0) {
      const empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent = "Chưa có phiên nào trên máy này.";
      list.appendChild(empty);
      return;
    }
    for (const session of sessions) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "talk-pick" + (session.id === current ? " is-on" : "");
      button.dataset.session = session.id;
      const meta = document.createElement("span");
      meta.className = "meta";
      meta.textContent = when(session.at) + " · " + String(session.id || "").slice(-6);
      const preview = document.createElement("span");
      preview.textContent = session.preview || "Không có chữ.";
      button.append(meta, preview);
      list.appendChild(button);
    }
  };
  const paintLog = (talk) => {
    const near = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    log.replaceChildren();
    const items = talk && Array.isArray(talk.items) ? talk.items : [];
    if (items.length === 0) {
      const empty = document.createElement("p");
      empty.className = "talk-status";
      empty.textContent = current === "" ? "Viết tin bên dưới để mở hội thoại mới." : "Phiên này chưa có tin.";
      log.appendChild(empty);
    }
    for (const item of items) {
      if (item.kind === "thought") {
        const details = document.createElement("details");
        details.className = "thought";
        const summary = document.createElement("summary");
        summary.textContent = "Suy nghĩ";
        const body = document.createElement("p");
        body.textContent = item.text || "";
        details.append(summary, body);
        log.appendChild(details);
      } else if (item.kind === "run") {
        const row = document.createElement("div");
        row.className = "run-row";
        const strong = document.createElement("strong");
        strong.textContent = item.text || item.name || "Agent";
        const name = document.createElement("span");
        name.textContent = item.name || "";
        row.append(strong, name);
        log.appendChild(row);
      } else {
        const p = document.createElement("p");
        p.className = "bubble " + (item.kind === "user" ? "user" : "say");
        p.textContent = item.text || "";
        log.appendChild(p);
      }
    }
    if (talk && talk.waiting) {
      const status = document.createElement("p");
      status.className = "talk-status";
      status.textContent = "Đang trả lời…";
      log.appendChild(status);
    }
    if (near) log.scrollTop = log.scrollHeight;
  };
  const load = async () => {
    if (!root.dataset.trail || !root.dataset.talk) return;
    try {
      const trail = await fetch(root.dataset.trail, { cache: "no-store" });
      if (trail.ok) {
        const body = await trail.json();
        if (Array.isArray(body.sessions)) {
          const next = JSON.stringify(body.sessions);
          if (next !== signature) {
            signature = next;
            sessions = body.sessions;
            paintList();
          }
        }
      }
      if (current === "") {
        title.textContent = "Hội thoại mới";
        return;
      }
      const res = await fetch(root.dataset.talk + "?session=" + encodeURIComponent(current), { cache: "no-store" });
      if (!res.ok) return;
      const talk = await res.json();
      const nextTalk = JSON.stringify(talk);
      title.textContent = current;
      if (nextTalk === talkKey) return;
      talkKey = nextTalk;
      paintLog(talk);
    } catch {}
  };
  const open = (id) => {
    current = id || "";
    talkKey = "";
    title.textContent = current === "" ? "Hội thoại mới" : current;
    paintList();
    if (current === "") paintLog(null);
    load();
    document.getElementById("hoi-thoai")?.scrollIntoView({ block: "start" });
    if (location.hash !== "#hoi-thoai") history.pushState(null, "", "#hoi-thoai");
  };
  document.getElementById("talk-new")?.addEventListener("click", () => { open(""); input.focus(); });
  list.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest(".talk-pick") : null;
    if (button instanceof HTMLElement && button.dataset.session) open(button.dataset.session);
  });
  document.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest("[data-open-session]") : null;
    if (!(link instanceof HTMLElement) || !link.dataset.openSession) return;
    event.preventDefault();
    open(link.dataset.openSession);
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const message = input.value.trim();
    if (message === "" || !root.dataset.talk) return;
    send.disabled = true;
    try {
      const res = await fetch(root.dataset.talk, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(current === "" ? { message } : { message, session: current }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.sessionId) {
        if (window.poToast) window.poToast(body.error || "Chưa gửi được.", "bad");
        return;
      }
      input.value = "";
      open(body.sessionId);
    } catch {
      if (window.poToast) window.poToast("Chưa gửi được.", "bad");
    } finally {
      send.disabled = false;
    }
  });
  paintLog(null);
  load();
  setInterval(() => { if (!document.hidden) load(); }, 2000);
})();
`;
