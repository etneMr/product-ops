import { escapeAttr, type BoardPart } from "./ui-shell";

export function renderTalkPart(base: string): BoardPart {
  const body = `<div class="wrap" id="talk-app" data-talk="${escapeAttr(`${base}/v1/channels/map/talk`)}" data-trail="${escapeAttr(`${base}/v1/channels/map/trail`)}">
    <header class="page-head">
      <div>
        <h2>Hội thoại</h2>
        <p class="lede">Phiên trên máy này. Gửi chữ, ảnh, hoặc file chữ, hoặc mở một phiên đã có.</p>
      </div>
      <div class="actions"><button type="button" class="btn" id="talk-new">Hội thoại mới</button></div>
    </header>
    <div class="talk-grid">
      <div id="talk-list" aria-label="Phiên"></div>
      <section class="talk-main" aria-labelledby="talk-title">
        <header class="talk-bar">
          <div class="talk-head">
            <h3 class="talk-title" id="talk-title"><span id="talk-name">Hội thoại mới</span><span class="talk-id" id="talk-id"></span></h3>
            <p class="talk-meter" id="talk-meter"></p>
          </div>
          <div class="talk-tools">
            <span class="pill" id="talk-state" hidden></span>
            <button type="button" class="btn btn--danger" id="talk-stop" hidden>Dừng</button>
          </div>
        </header>
        <div id="talk-spine" hidden></div>
        <div id="talk-log"></div>
        <form class="composer" id="talk-form">
          <div class="attach-row" id="talk-files" hidden></div>
          <div class="composer-row">
            <button type="button" class="attach-btn" id="talk-attach" aria-label="Thêm ảnh hoặc file">
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.2 8.2 9.4 4a2.2 2.2 0 0 1 3.1 3.1L7.2 12.4a3.3 3.3 0 0 1-4.7-4.7L7.6 2.6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </button>
            <textarea id="talk-input" name="message" rows="1" maxlength="20000" placeholder="Nhắn cho product-ops, kèm ảnh hoặc file chữ"></textarea>
            <button type="submit" id="talk-send" aria-label="Gửi" disabled>
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13V3M8 3 3.5 7.5M8 3l4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </button>
          </div>
          <input id="talk-file" type="file" accept="image/png,image/jpeg,image/gif,image/webp,.txt,.md,.markdown,.log,.csv,.json,.xml,.yml,.yaml" multiple hidden>
        </form>
      </section>
    </div>
  </div>`;
  return { body, css: TALK_CSS, script: TALK_SCRIPT };
}

const TALK_CSS = `
.talk-grid { display: grid; grid-template-columns: 248px minmax(0, 1fr); margin-top: 16px; height: calc(100vh - 148px); min-height: 560px; border: 1px solid var(--line); border-radius: var(--r-xl); overflow: hidden; background: #fff; }
#talk-list { display: grid; align-content: start; gap: 2px; padding: 8px; overflow: auto; background: var(--side-bg); border-right: 1px solid var(--line); }
.talk-pick { display: grid; gap: 2px; width: 100%; min-height: 44px; padding: 8px 10px; border: 0; border-radius: var(--r-md); background: transparent; font: inherit; color: inherit; text-align: left; cursor: pointer; }
.talk-pick:hover { background: var(--hover); }
.talk-pick.is-on { background: #e6e8eb; }
.talk-pick span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.talk-pick .meta { color: var(--muted); font-size: 12px; }
.talk-pick .live { color: var(--warn); font-weight: 600; }
.talk-main { display: flex; flex-direction: column; min-width: 0; min-height: 0; background: #fff; }
.talk-bar { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; min-height: 48px; padding: 10px 20px; border-bottom: 1px solid var(--line); }
.talk-head { min-width: 0; display: grid; gap: 4px; }
.talk-tools { display: flex; align-items: center; gap: 8px; flex: none; }
.talk-title { display: flex; align-items: baseline; gap: 10px; margin: 0; min-width: 0; font-size: 14px; font-weight: 600; }
#talk-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.talk-id { flex: none; color: var(--muted); font: 500 12px var(--font-mono); font-weight: 500; }
.talk-id:empty { display: none; }
.talk-meter { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.45; }
.talk-meter:empty { display: none; }
#talk-spine { display: grid; align-content: start; gap: 2px; max-height: 168px; overflow: auto; padding: 8px 20px 10px; border-bottom: 1px solid var(--line); }
.spine-note { margin: 0 0 4px; color: var(--muted); font-size: 12px; }
.spine-row { display: grid; grid-template-columns: 72px minmax(0, 1fr) auto; gap: 8px; align-items: baseline; min-height: 26px; font-size: 13px; }
.spine-row .clock, .spine-row .took { color: var(--muted); font: 500 12px var(--font-mono); }
.spine-row .detail { color: var(--ink-2); }
.spine-row.is-open .took { color: var(--warn); font-weight: 600; }
#talk-log { flex: 1; min-height: 0; overflow: auto; padding: 28px 24px 16px; display: flex; flex-direction: column; gap: 18px; }
.msg { max-width: 760px; width: 100%; margin: 0 auto; }
.msg.user { display: flex; justify-content: flex-end; }
.user-stack { display: grid; justify-items: end; gap: 6px; max-width: min(78%, 560px); }
.msg.user p { margin: 0; max-width: 100%; padding: 10px 14px; border-radius: 18px; background: #f4f4f5; white-space: pre-wrap; overflow-wrap: anywhere; }
.user-files { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; }
.user-files .file-chip { padding: 0 10px; background: #fff; border: 1px solid var(--line); }
.msg.say { color: var(--ink); font-size: 15px; line-height: 1.65; }
.msg.say .who { margin: 0 0 6px; color: var(--muted); font-size: 12px; font-weight: 600; }
.prose p { margin: 0 0 10px; }
.prose h3, .prose h4, .prose h5 { margin: 16px 0 8px; line-height: 1.35; font-weight: 600; letter-spacing: -.01em; }
.prose h3 { font-size: 20px; }
.prose h4 { font-size: 16px; }
.prose h5 { font-size: 15px; }
.prose ul { margin: 0 0 10px; padding-left: 1.25em; }
.prose li { margin: 3px 0; }
.prose li ul { margin: 4px 0 0; }
.prose code { padding: 1px 5px; border-radius: 4px; background: var(--surface-2); font-family: var(--font-mono); font-size: 0.9em; }
.prose pre { margin: 0 0 12px; padding: 12px 14px; overflow: auto; border-radius: var(--r-md); background: #f7f8fa; }
.prose pre code { padding: 0; background: transparent; }
.thought { margin: 0 auto; max-width: 760px; width: 100%; }
.thought summary { min-height: 28px; padding: 0; cursor: pointer; color: var(--muted); font-size: 13px; list-style: none; }
.thought summary::-webkit-details-marker { display: none; }
.thought p { margin: 6px 0 0; color: var(--ink-2); font-size: 13px; white-space: pre-wrap; }
.run-row { display: flex; align-items: baseline; gap: 8px; max-width: 760px; width: 100%; margin: 0 auto; color: var(--muted); font-size: 13px; }
.run-row strong { font-weight: 500; }
.run-row span { font: 500 12px var(--font-mono); }
.composer { display: flex; flex-direction: column; align-items: stretch; align-self: center; max-width: 760px; width: calc(100% - 48px); margin: 0 0 16px; padding: 8px; border: 1px solid var(--line-2); border-radius: 24px; background: #fff; box-shadow: var(--shadow-sm); }
.composer:focus-within { border-color: var(--accent); box-shadow: 0 0 0 3px rgba(51,112,255,.15); }
.composer-row { display: flex; align-items: flex-end; gap: 8px; }
.attach-btn { display: grid; place-items: center; width: 32px; height: 32px; flex: none; border: 0; border-radius: 99px; background: transparent; color: var(--muted); cursor: pointer; }
.attach-btn:hover { background: var(--hover); color: var(--ink); }
.attach-btn svg { width: 16px; height: 16px; }
.attach-row { display: flex; flex-wrap: wrap; gap: 8px; padding: 4px 8px 8px; }
.attach-row[hidden] { display: none; }
.shot { position: relative; margin: 0; }
.shot img { width: 48px; height: 48px; object-fit: cover; border-radius: 8px; display: block; }
.shot button, .file-chip button { position: absolute; top: -6px; right: -6px; width: 18px; height: 18px; border: 0; border-radius: 99px; background: #1f2329; color: #fff; cursor: pointer; padding: 0; line-height: 18px; }
.file-chip { position: relative; display: inline-flex; align-items: center; max-width: 220px; min-height: 32px; padding: 0 22px 0 10px; border-radius: 8px; background: var(--surface-2); color: var(--ink-2); font-size: 12px; }
.file-chip span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.composer textarea { flex: 1; min-height: 24px; max-height: 180px; padding: 8px 0; border: 0; resize: none; background: transparent; color: var(--ink); font: inherit; line-height: 1.5; }
.composer textarea:focus { outline: none; }
.composer textarea::placeholder { color: #8f959e; }
#talk-send { display: grid; place-items: center; width: 32px; height: 32px; flex: none; border: 0; border-radius: 99px; background: var(--accent); color: #fff; cursor: pointer; }
#talk-send svg { width: 16px; height: 16px; }
#talk-send:disabled { background: #d0d3d9; cursor: default; }
.talk-status { max-width: 760px; width: 100%; margin: 0 auto; color: var(--muted); font-size: 13px; }
@media (max-width: 860px) {
  .talk-grid { grid-template-columns: 1fr; height: auto; min-height: 70vh; }
  #talk-list { max-height: 180px; border-right: 0; border-bottom: 1px solid var(--line); }
  #talk-log { padding: 20px 16px 12px; }
  .composer { width: calc(100% - 32px); }
}
`;

const TALK_SCRIPT = `
(() => {
  const root = document.getElementById("talk-app");
  const list = document.getElementById("talk-list");
  const log = document.getElementById("talk-log");
  const name = document.getElementById("talk-name");
  const sid = document.getElementById("talk-id");
  const meter = document.getElementById("talk-meter");
  const state = document.getElementById("talk-state");
  const stop = document.getElementById("talk-stop");
  const spine = document.getElementById("talk-spine");
  const form = document.getElementById("talk-form");
  const input = document.getElementById("talk-input");
  const send = document.getElementById("talk-send");
  const files = document.getElementById("talk-files");
  const attach = document.getElementById("talk-attach");
  const picker = document.getElementById("talk-file");
  if (!root || !list || !log || !name || !sid || !meter || !state || !(stop instanceof HTMLButtonElement) || !spine || !(form instanceof HTMLFormElement) || !(input instanceof HTMLTextAreaElement) || !(send instanceof HTMLButtonElement) || !files || !(attach instanceof HTMLButtonElement) || !(picker instanceof HTMLInputElement)) return;
  let current = "";
  let signature = "";
  let talkKey = "";
  let pinTurn = false;
  let busy = false;
  let sessions = [];
  const pending = [];
  const MAX_IMAGES = 3;
  const MAX_FILES = 3;
  const MAX_IMAGE_BYTES = 1500000;
  const MAX_FILE_CHARS = 4000;
  const TEXT_EXT = { txt: 1, md: 1, markdown: 1, log: 1, csv: 1, json: 1, xml: 1, yml: 1, yaml: 1 };
  const ready = () => input.value.trim() !== "" || pending.length > 0;
  const grow = () => {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 180) + "px";
    send.disabled = busy || !ready();
  };
  const inline = (text) => {
    const frag = document.createDocumentFragment();
    const re = /(\\*\\*[^*]+\\*\\*|\\\`[^\\\`]+\\\`)/g;
    let last = 0;
    let match;
    while ((match = re.exec(text))) {
      if (match.index > last) frag.append(document.createTextNode(text.slice(last, match.index)));
      const token = match[0];
      if (token.startsWith("**")) {
        const strong = document.createElement("strong");
        strong.textContent = token.slice(2, -2);
        frag.append(strong);
      } else {
        const code = document.createElement("code");
        code.textContent = token.slice(1, -1);
        frag.append(code);
      }
      last = match.index + token.length;
    }
    if (last < text.length) frag.append(document.createTextNode(text.slice(last)));
    return frag;
  };
  const renderMd = (host, text) => {
    const lines = String(text || "").replace(/\\r\\n/g, "\\n").split("\\n");
    const stack = [];
    let para = [];
    let pre = null;
    const flushPara = () => {
      if (para.length === 0) return;
      const p = document.createElement("p");
      p.append(inline(para.join(" ")));
      host.append(p);
      para = [];
    };
    const closeLists = () => { stack.length = 0; };
    for (const raw of lines) {
      const line = raw.replace(/\\s+$/, "");
      if (line.trim().startsWith("\\\`\\\`\\\`")) {
        flushPara();
        closeLists();
        if (pre) pre = null;
        else {
          pre = document.createElement("pre");
          const code = document.createElement("code");
          pre.append(code);
          host.append(pre);
        }
        continue;
      }
      if (pre) {
        const code = pre.querySelector("code");
        if (code) code.textContent += (code.textContent === "" ? "" : "\\n") + raw;
        continue;
      }
      if (line.trim() === "") { flushPara(); closeLists(); continue; }
      const heading = /^(#{1,3})\\s+(.*)$/.exec(line);
      if (heading) {
        flushPara();
        closeLists();
        const tag = heading[1].length === 1 ? "h3" : heading[1].length === 2 ? "h4" : "h5";
        const h = document.createElement(tag);
        h.append(inline(heading[2]));
        host.append(h);
        continue;
      }
      const bullet = /^(\\s*)[-*]\\s+(.*)$/.exec(line);
      if (bullet) {
        flushPara();
        const indent = bullet[1].replace(/\\t/g, "  ").length;
        while (stack.length > 0 && stack[stack.length - 1].indent > indent) stack.pop();
        if (stack.length === 0 || stack[stack.length - 1].indent < indent) {
          const ul = document.createElement("ul");
          const parent = stack.length > 0 ? stack[stack.length - 1].ul.lastElementChild : host;
          (parent || host).append(ul);
          stack.push({ ul, indent });
        }
        const li = document.createElement("li");
        li.append(inline(bullet[2]));
        stack[stack.length - 1].ul.append(li);
        continue;
      }
      closeLists();
      para.push(line.trim());
    }
    flushPara();
  };
  const when = (at) => new Date(at).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit", timeZone: "Asia/Ho_Chi_Minh" });
  const clock = (at) => new Date(at).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "Asia/Ho_Chi_Minh" });
  const num = (value) => new Intl.NumberFormat("vi-VN").format(value || 0);
  const money = (value) => {
    const digits = value !== 0 && Math.abs(value) < 1 ? 4 : 2;
    return (value || 0).toLocaleString("vi-VN", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits });
  };
  const took = (ms) => {
    if (!ms) return "";
    const seconds = ms / 1000;
    const shown = seconds < 10 ? Math.round(seconds * 10) / 10 : Math.round(seconds);
    return shown.toLocaleString("vi-VN") + " giây";
  };
  const span = (talk) => {
    const start = new Date(talk.startedAt).getTime();
    const end = talk.status === "running" ? Date.now() : new Date(talk.endedAt).getTime();
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return "";
    const seconds = Math.round((end - start) / 1000);
    if (seconds < 60) return seconds + " giây";
    return Math.floor(seconds / 60) + " phút " + String(seconds % 60).padStart(2, "0") + " giây";
  };
  const statusText = { running: "Đang chạy", done: "Đã xong", cancelled: "Đã dừng", failed: "Lỗi" };
  const statusClass = { running: "warn", done: "ok", cancelled: "", failed: "bad" };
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
      if (session.running) {
        meta.append(document.createTextNode(" · "));
        const live = document.createElement("span");
        live.className = "live";
        live.textContent = "Đang chạy";
        meta.append(live);
      }
      const preview = document.createElement("span");
      preview.textContent = session.preview || "Không có chữ.";
      button.append(meta, preview);
      list.appendChild(button);
    }
  };
  const paintFace = (talk) => {
    if (!talk || current === "") {
      state.hidden = true;
      stop.hidden = true;
      meter.textContent = "";
      spine.hidden = true;
      spine.replaceChildren();
      return;
    }
    const label = statusText[talk.status] || "Đã xong";
    state.hidden = false;
    state.className = "pill " + (statusClass[talk.status] || "");
    state.textContent = label;
    stop.hidden = talk.status !== "running";
    const usage = talk.meter || {};
    const bits = [];
    const duration = span(talk);
    if (duration) bits.push(duration);
    if (usage.calls) {
      bits.push(num(usage.calls) + " lần gọi model");
      bits.push("input " + num(usage.inputTokens) + " cộng dồn");
      bits.push("cache đọc " + num(usage.cacheReadTokens));
      bits.push("output " + num(usage.outputTokens));
      if (usage.reasoningTokens) bits.push("reasoning " + num(usage.reasoningTokens));
      bits.push(money(usage.usd));
    }
    meter.textContent = bits.join(" · ");
    const steps = Array.isArray(talk.steps) ? talk.steps : [];
    spine.replaceChildren();
    if (steps.length === 0) {
      spine.hidden = true;
      return;
    }
    spine.hidden = false;
    const note = document.createElement("p");
    note.className = "spine-note";
    note.textContent = "Việc đã làm, không gồm các mảnh suy nghĩ. Input ở trên là tổng từng lần gọi model.";
    spine.append(note);
    for (const step of steps) {
      const row = document.createElement("div");
      row.className = "spine-row" + (step.open ? " is-open" : "");
      const time = document.createElement("span");
      time.className = "clock";
      time.textContent = step.at ? clock(step.at) : "";
      const what = document.createElement("strong");
      what.textContent = step.detail ? step.name + " · " + step.detail : (step.name || "Việc");
      const how = document.createElement("span");
      how.className = "took";
      how.textContent = step.open ? "đang chạy" : took(step.ms);
      row.append(time, what, how);
      spine.append(row);
    }
  };
  const paintLog = (talk) => {
    paintFace(talk);
    const near = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    const kept = log.scrollTop;
    log.replaceChildren();
    const items = talk && Array.isArray(talk.items) ? talk.items : [];
    if (items.length === 0) {
      const empty = document.createElement("p");
      empty.className = "talk-status";
      empty.textContent = current === "" ? "Viết tin bên dưới để mở hội thoại mới." : "Phiên này chưa có tin.";
      log.appendChild(empty);
    }
    let thought = null;
    let thoughtBody = null;
    for (const item of items) {
      if (item.kind === "thought") {
        if (!thought) {
          thought = document.createElement("details");
          thought.className = "thought";
          const summary = document.createElement("summary");
          summary.textContent = "Suy nghĩ";
          thoughtBody = document.createElement("p");
          thought.append(summary, thoughtBody);
          log.appendChild(thought);
        }
        if (thoughtBody) thoughtBody.textContent = item.text || "";
        continue;
      }
      thought = null;
      thoughtBody = null;
      if (item.kind === "run") {
        const row = document.createElement("div");
        row.className = "run-row";
        const strong = document.createElement("strong");
        strong.textContent = item.text || item.name || "Agent";
        const name = document.createElement("span");
        name.textContent = item.name || "";
        row.append(strong, name);
        log.appendChild(row);
      } else if (item.kind === "user") {
        const row = document.createElement("div");
        row.className = "msg user";
        const shown = presentUser(item.text || "");
        const stack = document.createElement("div");
        stack.className = "user-stack";
        if (shown.head !== "") {
          const p = document.createElement("p");
          p.textContent = shown.head;
          stack.append(p);
        }
        if (shown.names.length > 0) {
          const chips = document.createElement("div");
          chips.className = "user-files";
          for (const label of shown.names) {
            const chip = document.createElement("span");
            chip.className = "file-chip";
            chip.textContent = label;
            chips.append(chip);
          }
          stack.append(chips);
        }
        if (stack.childElementCount === 0) {
          const p = document.createElement("p");
          p.textContent = item.text || "";
          stack.append(p);
        }
        row.append(stack);
        log.appendChild(row);
      } else {
        const row = document.createElement("article");
        row.className = "msg say";
        const who = document.createElement("p");
        who.className = "who";
        who.textContent = "product-ops";
        const prose = document.createElement("div");
        prose.className = "prose";
        renderMd(prose, item.text || "");
        row.append(who, prose);
        log.appendChild(row);
      }
    }
    if (talk && talk.waiting) {
      const status = document.createElement("p");
      status.className = "talk-status";
      status.textContent = "Đang trả lời…";
      log.appendChild(status);
    }
    if (pinTurn) {
      const users = log.querySelectorAll(".msg.user");
      const last = users[users.length - 1];
      if (last) {
        const top = last.getBoundingClientRect().top - log.getBoundingClientRect().top + log.scrollTop;
        log.scrollTop = Math.max(0, top - 12);
      } else {
        log.scrollTop = 0;
      }
      pinTurn = false;
    } else if (near) {
      log.scrollTop = log.scrollHeight;
    } else {
      log.scrollTop = kept;
    }
  };
  const showTitle = () => {
    if (current === "") {
      name.textContent = "Hội thoại mới";
      sid.textContent = "";
      return;
    }
    const session = sessions.find((row) => row.id === current);
    name.textContent = session && session.preview ? session.preview : "Phiên đang trả lời";
    sid.textContent = current;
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
      showTitle();
      if (current === "") return;
      const res = await fetch(root.dataset.talk + "?session=" + encodeURIComponent(current), { cache: "no-store" });
      if (!res.ok) return;
      const talk = await res.json();
      const nextTalk = JSON.stringify(talk);
      showTitle();
      if (nextTalk === talkKey) {
        if (talk.status === "running") paintFace(talk);
        return;
      }
      talkKey = nextTalk;
      paintLog(talk);
    } catch {}
  };
  const open = (id, jump) => {
    current = id || "";
    talkKey = "";
    pinTurn = current !== "";
    showTitle();
    paintList();
    if (current === "") paintLog(null);
    else paintFace(null);
    load();
    if (!jump) return;
    document.getElementById("hoi-thoai")?.scrollIntoView({ block: "start" });
    if (location.hash !== "#hoi-thoai") history.pushState(null, "", "#hoi-thoai");
  };
  stop.addEventListener("click", async () => {
    if (current === "" || !root.dataset.talk) return;
    stop.disabled = true;
    try {
      const res = await fetch(root.dataset.talk.replace(/talk$/, "stop"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ session: current }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (window.poToast) window.poToast(body.error || "Chưa dừng được.", "bad");
        return;
      }
      if (window.poToast) window.poToast(body.interrupted ? "Đã dừng lượt đang chạy." : "Không có lượt đang chạy trên server này.", body.interrupted ? "ok" : "bad");
      talkKey = "";
      load();
    } catch {
      if (window.poToast) window.poToast("Chưa dừng được.", "bad");
    } finally {
      stop.disabled = false;
    }
  });
  document.getElementById("talk-new")?.addEventListener("click", () => { open("", false); input.focus(); });
  list.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest(".talk-pick") : null;
    if (button instanceof HTMLElement && button.dataset.session) open(button.dataset.session, false);
  });
  document.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest("[data-open-session]") : null;
    if (!(link instanceof HTMLElement) || !link.dataset.openSession) return;
    if (link.closest("#phong") && !link.classList.contains("run-open")) return;
    event.preventDefault();
    open(link.dataset.openSession, link.closest("#hoi-thoai") === null);
  });
  const nl = () => String.fromCharCode(10);
  const toast = (text) => { if (window.poToast) window.poToast(text, "bad"); };
  const baseName = (file) => {
    const value = String(file);
    const slash = Math.max(value.lastIndexOf("/"), value.lastIndexOf(String.fromCharCode(92)));
    return slash < 0 ? value : value.slice(slash + 1);
  };
  const presentUser = (text) => {
    const raw = String(text || "");
    let cut = raw.length;
    const imageAt = raw.indexOf("Ảnh đã tải lên từ khung playground.");
    const fileAt = raw.indexOf("File đã đính kèm.");
    if (imageAt >= 0) cut = Math.min(cut, imageAt);
    if (fileAt >= 0) cut = Math.min(cut, fileAt);
    if (cut < raw.length) {
      const names = [];
      for (const line of raw.slice(cut).split(nl())) {
        const pathAt = line.indexOf("path ");
        if (pathAt >= 0) names.push(baseName(line.slice(pathAt + 5).trim()));
        if (line.startsWith("### ")) names.push(line.slice(4).trim());
      }
      let head = raw.slice(0, cut).trim();
      if (head === "Ảnh đính kèm." || head === "File đính kèm." || head === "Ảnh và file đính kèm.") head = "";
      return { head, names };
    }
    const mark = "Đính kèm: ";
    const at = raw.lastIndexOf(mark);
    if (at < 0) return { head: raw, names: [] };
    const lineStart = raw.lastIndexOf(nl(), at);
    if (lineStart >= 0 && raw.slice(lineStart + 1, at).trim() !== "") return { head: raw, names: [] };
    const names = raw.slice(at + mark.length).split(",").map((item) => item.trim()).filter(Boolean);
    return { head: raw.slice(0, at).trim(), names };
  };
  const countKind = (kind) => pending.filter((item) => item.kind === kind).length;
  const renderFiles = () => {
    files.hidden = pending.length === 0;
    files.replaceChildren(...pending.map((item) => {
      if (item.kind === "image") {
        const figure = document.createElement("figure");
        figure.className = "shot";
        const image = document.createElement("img");
        image.src = item.url;
        image.alt = item.name;
        const remove = document.createElement("button");
        remove.type = "button";
        remove.dataset.id = item.id;
        remove.textContent = "×";
        remove.setAttribute("aria-label", "Bỏ " + item.name);
        figure.append(image, remove);
        return figure;
      }
      const chip = document.createElement("span");
      chip.className = "file-chip";
      const label = document.createElement("span");
      label.textContent = item.name;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.dataset.id = item.id;
      remove.textContent = "×";
      remove.setAttribute("aria-label", "Bỏ " + item.name);
      chip.append(label, remove);
      return chip;
    }));
    grow();
  };
  const dropPending = (id) => {
    const index = pending.findIndex((item) => item.id === id);
    if (index < 0) return;
    const [item] = pending.splice(index, 1);
    if (item.url) URL.revokeObjectURL(item.url);
    renderFiles();
  };
  const sniff = (bytes) => {
    if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
    if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "image/gif";
    if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
    return "";
  };
  const toBase64 = (bytes) => {
    let binary = "";
    for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    return btoa(binary);
  };
  const addImage = (file, bytes, mimeType) => {
    if (countKind("image") >= MAX_IMAGES) { toast("Tối đa 3 ảnh mỗi tin."); return; }
    if (file.size > MAX_IMAGE_BYTES) { toast("Ảnh lớn hơn 1.5 MB."); return; }
    pending.push({ id: Math.random().toString(36).slice(2), kind: "image", name: file.name || "anh", data: toBase64(bytes), mimeType, url: URL.createObjectURL(new Blob([bytes], { type: mimeType })) });
    renderFiles();
  };
  const addText = (file, text) => {
    if (countKind("text") >= MAX_FILES) { toast("Tối đa 3 file chữ mỗi tin."); return; }
    if (text.includes(String.fromCharCode(0))) { toast("Chỉ nhận file chữ."); return; }
    const clipped = text.length > MAX_FILE_CHARS ? text.slice(0, MAX_FILE_CHARS) + nl() + "…(đã cắt)" : text;
    pending.push({ id: Math.random().toString(36).slice(2), kind: "text", name: file.name || "file.txt", text: clipped });
    renderFiles();
  };
  const takeFile = (file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const bytes = new Uint8Array(reader.result);
      const mimeType = sniff(bytes);
      if (mimeType !== "") { addImage(file, bytes, mimeType); return; }
      const ext = file.name.includes(".") ? file.name.slice(file.name.lastIndexOf(".") + 1).toLowerCase() : "";
      if (!TEXT_EXT[ext]) { toast("Chỉ nhận ảnh png, jpeg, gif, webp, hoặc file chữ txt, md, log, csv, json."); return; }
      addText(file, new TextDecoder().decode(bytes));
    };
    reader.readAsArrayBuffer(file);
  };
  attach.addEventListener("click", () => picker.click());
  picker.addEventListener("change", () => {
    for (const file of picker.files ?? []) takeFile(file);
    picker.value = "";
  });
  files.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("button[data-id]") : null;
    if (button instanceof HTMLElement && button.dataset.id) dropPending(button.dataset.id);
  });
  input.addEventListener("paste", (event) => {
    const list = event.clipboardData ? [...event.clipboardData.files] : [];
    const images = list.filter((file) => file.type.startsWith("image/"));
    if (images.length === 0) return;
    event.preventDefault();
    for (const file of images) takeFile(file);
  });
  form.addEventListener("dragover", (event) => { event.preventDefault(); });
  form.addEventListener("drop", (event) => {
    event.preventDefault();
    const list = event.dataTransfer ? [...event.dataTransfer.files] : [];
    for (const file of list) takeFile(file);
  });
  const uploadUrl = () => {
    const value = String(root.dataset.talk || "");
    const mark = "/map/talk";
    const at = value.lastIndexOf(mark);
    return at < 0 ? value : value.slice(0, at) + "/upload/save/image";
  };
  const compose = async () => {
    const typed = input.value.trim();
    const images = pending.filter((item) => item.kind === "image");
    const texts = pending.filter((item) => item.kind === "text");
    let head = typed;
    if (head === "") head = images.length > 0 && texts.length > 0 ? "Ảnh và file đính kèm." : images.length > 0 ? "Ảnh đính kèm." : "File đính kèm.";
    const parts = [head];
    if (images.length > 0) {
      const paths = [];
      for (const shot of images) {
        const res = await fetch(uploadUrl(), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ data: shot.data, mimeType: shot.mimeType }) });
        const saved = await res.json().catch(() => ({}));
        if (!res.ok || typeof saved.path !== "string") throw new Error(saved.error || "Không lưu được ảnh.");
        paths.push(saved.path);
      }
      const lines = ["Ảnh đã tải lên từ khung playground. Trước khi xử lý tin nhắn phía trên, hãy lần lượt:"];
      for (const file of paths) lines.push('- gọi read-image với source "file" và path ' + file);
      lines.push("Đọc xong mới trả lời hoặc giao agent con. Kèm những gì nhìn thấy trong từng ảnh.");
      parts.push(lines.join(nl()));
    }
    if (texts.length > 0) {
      const fence = String.fromCharCode(96, 96, 96);
      const blocks = ["File đã đính kèm. Nội dung dưới đây là nguyên văn, không mở lại file."];
      for (const file of texts) {
        blocks.push("### " + file.name, fence, file.text, fence);
      }
      parts.push(blocks.join(nl()));
    }
    return parts.join(nl() + nl());
  };
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!ready() || busy || !root.dataset.talk) return;
    busy = true;
    send.disabled = true;
    try {
      const message = await compose();
      if (message.length > 20000) { toast("Tin và file dài hơn 20.000 ký tự."); return; }
      const res = await fetch(root.dataset.talk, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(current === "" ? { message } : { message, session: current }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.sessionId) {
        toast(body.error || "Chưa gửi được.");
        return;
      }
      for (const item of pending) if (item.url) URL.revokeObjectURL(item.url);
      pending.splice(0, pending.length);
      input.value = "";
      renderFiles();
      open(body.sessionId, false);
    } catch (error) {
      toast(error instanceof Error ? error.message : "Chưa gửi được.");
    } finally {
      busy = false;
      grow();
    }
  });
  input.addEventListener("input", grow);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (!ready() || busy) return;
      form.requestSubmit();
    }
  });
  grow();
  paintLog(null);
  const asked = new URLSearchParams(location.search).get("session");
  if (asked) open(asked, false);
  else load();
  setInterval(() => { if (!document.hidden) load(); }, 2000);
})();
`;
