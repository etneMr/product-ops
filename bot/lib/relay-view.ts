import type { RelayDirectory, RelayStatus } from "./relay-runner";
import { refreshIcon, renderShell, type BoardPart } from "./ui-shell";

export function renderRelayPage(input: { playgroundBase: string; status: RelayStatus; directory: RelayDirectory }): string {
  const part = renderRelayPart(input);
  return renderShell({
    base: input.playgroundBase,
    title: "Lark relay",
    description: "Trạng thái, log và tin gần đây của Lark relay trong product-ops.",
    body: part.body,
    css: part.css,
    script: part.script,
  });
}

export function renderRelayPart(input: { playgroundBase: string; status: RelayStatus; directory: RelayDirectory }): BoardPart {
  const api = `${input.playgroundBase}/v1/channels/lark-relay`;
  const initial = JSON.stringify(input.status).replace(/</g, "\\u003c");
  const initialDirectory = JSON.stringify(input.directory).replace(/</g, "\\u003c");
  const body = `<div class="wrap">
    <header class="page-head">
      <div>
        <h2>Lark relay</h2>
        <p class="phase-line"><span id="phase" class="pill">…</span></p>
        <p class="lede">Đọc <strong id="chat"></strong> bằng user token <span id="interval"></span>. Mỗi tin mới đi qua classify rồi output. output gọi relay-forward để bot gửi bản tóm tắt cho bạn. Khởi động lại để đọc ngay.</p>
      </div>
      <div class="actions">
        <button type="button" class="btn btn--primary" id="power" data-action="start">Bật relay</button>
        <button type="button" class="btn" data-action="restart" title="Đọc ngay, không đợi tới lần đọc tiếp theo">${refreshIcon()}Khởi động lại</button>
        <button type="button" class="btn" data-action="check">Kiểm tra quyền</button>
      </div>
    </header>
    <p class="note" id="msg" role="alert" hidden></p>
    <dl class="stats">
      <div class="stat"><dt>Tin nhận</dt><dd id="received">0</dd></div>
      <div class="stat"><dt>Đã gửi</dt><dd id="sent">0</dd></div>
      <div class="stat"><dt>Gửi lỗi</dt><dd id="failed">0</dd></div>
      <div class="stat"><dt>Tin gần nhất</dt><dd id="last">—</dd></div>
    </dl>
    <div class="split">
      <section class="block panel panel-pad" aria-labelledby="state-h">
        <div class="block-head"><h2 id="state-h">Trạng thái</h2></div>
        <div class="perm" id="check"><span class="pill">Chưa kiểm tra</span><span>Bấm Kiểm tra quyền để xem user token còn đọc được nhóm không.</span></div>
        <dl class="facts" id="facts"></dl>
        <p class="hint">Lark chỉ đẩy event tin nhắn cho bot, nên relay dùng user token đọc các cuộc hội thoại đang theo dõi theo chu kỳ.</p>
      </section>
      <section class="block term-block" aria-labelledby="term-h">
        <div class="block-head">
          <h2 id="term-h">Terminal</h2>
          <div class="actions">
            <label class="check"><input type="checkbox" id="follow" checked /> Cuộn theo log</label>
            <button type="button" class="btn btn--sm" data-action="clear">Xóa log</button>
          </div>
        </div>
        <div class="terminal" id="terminal" tabindex="0" role="log" aria-label="Log của relay"></div>
      </section>
    </div>
    <section class="block" aria-labelledby="chats-h">
      <div class="block-head"><h2 id="chats-h">Cuộc hội thoại</h2><p id="dirAt"></p></div>
      <div class="chat-tools">
        <button type="button" class="btn btn--primary" data-chat="refresh">${refreshIcon()}Lấy danh sách</button>
        <div class="field"><label for="chatFilter">Lọc cuộc hội thoại</label><input class="input chat-filter" type="search" id="chatFilter" placeholder="Tên hoặc chat_id" /></div>
        <div class="field"><label for="chatShow">Hiển thị</label><select class="input chat-show" id="chatShow">
          <option value="all">Tất cả</option>
          <option value="subscribed">Đang theo dõi</option>
          <option value="group">Nhóm</option>
          <option value="p2p">Chat riêng</option>
        </select></div>
        <button type="button" class="btn" data-chat="subscribe">Theo dõi đã chọn</button>
        <button type="button" class="btn" data-chat="unsubscribe">Bỏ theo dõi đã chọn</button>
        <span class="chat-count" id="chatCount"></span>
      </div>
      <div id="chats"></div>
    </section>
    <section class="block" aria-labelledby="recent-h">
      <div class="block-head"><h2 id="recent-h">Tin gần đây</h2><p>Mở phiên để xem agent đã tóm tắt gì.</p></div>
      <div id="recent"></div>
    </section>
  </div>`;
  return { body, css: RELAY_CSS, script: relayScript(api, initial, initialDirectory) };
}

const RELAY_CSS = `
.split { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: 24px; align-items: start; }
.split > .block:first-child { grid-column: span 5; }
.split > .block:last-child { grid-column: span 7; }
.phase-line { margin: 10px 0 0; }
.chat-tools { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px; margin-bottom: 14px; }
.chat-tools .field { min-width: 200px; }
.chat-count { align-self: center; color: var(--muted); font-size: 13px; }
.chats-scroll { max-height: 460px; overflow: auto; }
.chats-scroll td.id { max-width: 170px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chats-scroll .pick { width: 44px; }
.chats-scroll input[type="checkbox"] { width: 18px; height: 18px; accent-color: var(--accent); margin: 0; }
.chats-scroll small { display: block; color: var(--muted); font-size: 12px; }
.split > .block { margin-top: 32px; }
.perm { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 12px 14px; border-radius: var(--r-md); background: #f7f8fa; border: 1px solid var(--line); color: var(--ink-2); font-size: 14px; }
.perm .mono { color: var(--muted); font-size: 12px; }
.facts { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 0 20px; margin: 16px 0 0; }
.facts dt, .facts dd { padding: 9px 0; border-bottom: 1px solid var(--line); }
.facts dt { color: var(--muted); font-size: 14px; }
.facts dd { margin: 0; font-family: var(--font-mono); font-size: 13px; overflow-wrap: anywhere; }
.facts dd.bad { color: var(--bad); }
.hint { margin: 14px 0 0; color: var(--ink-2); font-size: 14px; }
.term-block .block-head { margin-bottom: 10px; }
.terminal { height: 420px; overflow: auto; padding: 14px 16px; border-radius: var(--r-lg); background: #1f2329; border: 1px solid #1f2329; font: 12.5px/1.65 var(--font-mono); color: #dee0e3; white-space: pre-wrap; word-break: break-word; }
.terminal .t { color: #8f959e; margin-right: 10px; }
.terminal .err { color: #ff8a80; }
.terminal .ok { color: #7fdcaa; }
.preview { max-width: 420px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sender small { display: block; color: var(--muted); font-family: var(--font-mono); font-size: 11.5px; }
td .mono { color: var(--muted); font-size: 12px; }
.open-link { display: inline-flex; align-items: center; min-height: 32px; font-weight: 500; }
@media (max-width: 1100px) { .split { grid-template-columns: 1fr; gap: 16px; } .split > .block:first-child, .split > .block:last-child { grid-column: auto; } .split > .block + .block { margin-top: 0; } }
@media (max-width: 640px) { .terminal { height: 320px; } .facts { grid-template-columns: 1fr; } .facts dt { padding-bottom: 0; border-bottom: 0; } }
`;

function relayScript(api: string, initial: string, initialDirectory: string): string {
  return `
(() => {
  const api = ${JSON.stringify(api)};
  let status = ${initial};
  let directory = ${initialDirectory};
  const selected = new Set();
  const modeLabel = { group: "Nhóm", p2p: "Chat riêng", topic: "Chủ đề" };
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const time = (ms) => ms ? new Date(ms).toLocaleTimeString("vi-VN") : "—";
  const stamp = (ms) => ms ? new Date(ms).toLocaleString("vi-VN") : "—";
  const phaseLabel = { stopped: "Đã tắt", starting: "Đang đọc lần đầu", ready: "Đang nghe", exited: "Lỗi" };
  const phaseTone = { stopped: "", starting: "warn", ready: "ok", exited: "bad" };
  const statusLabel = { queued: "Chờ", running: "Đang tóm tắt", sent: "Đã gửi", skipped: "Bỏ qua", failed: "Lỗi" };
  const statusTone = { queued: "warn", running: "warn", sent: "ok", skipped: "", failed: "bad" };
  const power = $("power");
  const msg = $("msg");

  function render() {
    const s = status;
    const waiting = s.phase === "exited" && s.retryAt;
    $("phase").textContent = waiting ? "Đang chờ thử lại" : phaseLabel[s.phase] || s.phase;
    $("phase").className = "pill " + (waiting ? "warn" : phaseTone[s.phase] || "");
    const subs = Array.isArray(s.subscriptions) ? s.subscriptions : [];
    $("chat").textContent = subs.length === 0 ? "chưa có cuộc hội thoại nào được theo dõi" : subs.length === 1 ? (subs[0].name || subs[0].chatId) : subs.length + " cuộc hội thoại đang theo dõi";
    $("interval").textContent = s.intervalMs >= 60000 ? "mỗi " + Math.round(s.intervalMs / 60000) + " phút" : "mỗi " + Math.round(s.intervalMs / 1000) + " giây";
    $("received").textContent = s.received;
    $("sent").textContent = s.sent;
    $("failed").textContent = s.failed;
    $("last").textContent = time(s.lastEventAt);
    const running = s.phase === "starting" || s.phase === "ready";
    if (power) {
      power.dataset.action = running ? "stop" : "start";
      power.textContent = running ? "Tắt relay" : "Bật relay";
      power.className = running ? "btn" : "btn btn--primary";
    }
    $("facts").innerHTML = [
      ["Đang theo dõi", subs.length === 0 ? "—" : subs.map((c) => c.name || c.chatId).join(", ")],
      ["Danh tính", s.identity + " token"],
      ["Bắt đầu", stamp(s.startedAt)],
      ["Sẵn sàng", stamp(s.readyAt)],
      ["Lần đọc gần nhất", stamp(s.lastPollAt)],
      ["Lần đọc tiếp theo", s.nextPollAt ? stamp(s.nextPollAt) : running ? "đang đọc…" : "—"],
      ["Lỗi gần nhất", s.lastError || "—", s.lastError ? "bad" : ""],
      ["Tự thử lại", s.retryAt ? "lúc " + time(s.retryAt) + " (lần " + s.attempts + ")" : "—"],
      ["Tự bật khi chạy", s.autoStart ? "có (LARK_RELAY_LISTEN=1)" : "không"],
    ].map(([k, v, tone]) => "<dt>" + esc(k) + "</dt><dd" + (tone ? ' class="' + tone + '"' : "") + ">" + esc(v) + "</dd>").join("");
    if (s.check) {
      const ok = s.check.userReady && s.check.canRead;
      $("check").innerHTML = '<span class="pill ' + (ok ? "ok" : "bad") + '">' + (ok ? "Đọc được" : "Cần xử lý") + "</span><span>" + esc(s.check.detail) + '</span><span class="mono">' + esc(stamp(s.check.at)) + "</span>";
    }
    const term = $("terminal");
    const atBottom = term.scrollHeight - term.scrollTop - term.clientHeight < 30;
    term.innerHTML = s.logs.length === 0
      ? '<span class="t">Chưa có log. Bật relay để bắt đầu.</span>'
      : s.logs.map((l) => {
          const cls = /lỗi|error|"ok":false/i.test(l.line) ? "err" : /đang đọc|đã gửi|tin mới|đọc được|theo dõi/i.test(l.line) ? "ok" : "";
          return '<div><span class="t">' + esc(time(l.at)) + '</span><span class="' + cls + '">' + esc(l.line) + "</span></div>";
        }).join("");
    if ($("follow").checked || atBottom) term.scrollTop = term.scrollHeight;
    $("recent").innerHTML = s.recent.length === 0
      ? '<p class="empty">Chưa có tin nào từ các cuộc hội thoại đang theo dõi.</p>'
      : '<div class="table-scroll"><table class="data"><thead><tr><th>Lúc</th><th>Hội thoại</th><th>Người gửi</th><th>Nội dung</th><th>Trạng thái</th><th>Phiên</th></tr></thead><tbody>' +
        s.recent.map((r) => "<tr><td class=\\"mono\\">" + esc(time(r.at)) + "</td><td>" + esc(r.chatName || r.chatId || "—") + '</td><td class="sender">' + esc(r.senderName || "—") + "<small>" + esc(r.messageId) + '</small></td><td class="preview" title="' + esc(r.preview) + '">' + esc(r.preview) + '</td><td><span class="pill ' + (statusTone[r.status] || "") + '">' + esc(statusLabel[r.status] || r.status) + "</span>" + (r.note ? ' <span class="mono">' + esc(r.note) + "</span>" : "") + "</td><td>" + (r.sessionId ? '<a class="open-link" href="#hoi-thoai" data-open-session="' + esc(r.sessionId) + '">Mở phiên</a>' : "—") + "</td></tr>").join("") +
        "</tbody></table></div>";
  }

  async function refresh() {
    try {
      const res = await fetch(api + "/status", { cache: "no-store" });
      if (res.ok) {
        status = await res.json();
        render();
        const ids = (list) => (list || []).map((c) => c.chatId).join(",");
        if (ids(status.subscriptions) !== ids(directory.subscriptions)) {
          directory.subscriptions = status.subscriptions;
          renderChats();
        }
      }
    } catch {}
  }

  function chatRows() {
    const subscribed = new Set((directory.subscriptions || []).map((c) => c.chatId));
    const listed = new Set(directory.chats.map((c) => c.chatId));
    const extra = (directory.subscriptions || []).filter((c) => !listed.has(c.chatId));
    const rows = [...extra, ...directory.chats].map((c) => ({ ...c, subscribed: subscribed.has(c.chatId) }));
    rows.sort((a, b) => Number(b.subscribed) - Number(a.subscribed));
    return rows;
  }

  function visibleRows() {
    const query = $("chatFilter").value.trim().toLowerCase();
    const show = $("chatShow").value;
    return chatRows().filter((c) => {
      if (show === "subscribed" && !c.subscribed) return false;
      if ((show === "group" || show === "p2p") && c.mode !== show) return false;
      return !query || c.name.toLowerCase().includes(query) || c.chatId.toLowerCase().includes(query);
    });
  }

  function renderChats() {
    const all = chatRows();
    for (const id of [...selected]) if (!all.some((c) => c.chatId === id)) selected.delete(id);
    const rows = visibleRows();
    $("dirAt").textContent = directory.at ? "Lấy lúc " + stamp(directory.at) : "Chưa lấy danh sách";
    $("chatCount").textContent = all.filter((c) => c.subscribed).length + " đang theo dõi / " + all.length + " cuộc" + (selected.size ? " · đã chọn " + selected.size : "");
    const allChecked = rows.length > 0 && rows.every((c) => selected.has(c.chatId));
    $("chats").innerHTML = rows.length === 0
      ? '<p class="empty">' + (all.length === 0 ? "Chưa có danh sách. Bấm Lấy danh sách." : "Không có cuộc hội thoại nào khớp bộ lọc.") + "</p>"
      : '<div class="table-scroll chats-scroll"><table class="data"><thead><tr><th class="pick"><input type="checkbox" data-all aria-label="Chọn tất cả" ' + (allChecked ? "checked" : "") + ' /></th><th>Tên</th><th>Loại</th><th>chat_id</th><th>Trạng thái</th><th></th></tr></thead><tbody>' +
        rows.map((c) => '<tr><td class="pick"><input type="checkbox" data-pick="' + esc(c.chatId) + '" aria-label="Chọn ' + esc(c.name) + '" ' + (selected.has(c.chatId) ? "checked" : "") + " /></td><td>" + esc(c.name) + (c.external ? "<small>Ngoài tổ chức</small>" : "") + "</td><td>" + esc(modeLabel[c.mode] || c.mode) + '</td><td class="mono id" title="' + esc(c.chatId) + '">' + esc(c.chatId) + "</td><td>" + (c.subscribed ? '<span class="pill ok">Đang theo dõi</span>' : '<span class="pill">Chưa theo dõi</span>') + '</td><td><button type="button" class="btn btn--sm" data-one="' + (c.subscribed ? "unsubscribe" : "subscribe") + '" data-id="' + esc(c.chatId) + '">' + (c.subscribed ? "Bỏ theo dõi" : "Theo dõi") + "</button></td></tr>").join("") +
        "</tbody></table></div>";
  }

  const chatDone = { refresh: "Đã lấy danh sách hội thoại.", subscribe: "Đã theo dõi.", unsubscribe: "Đã bỏ theo dõi." };
  async function chatAction(action, chatIds, btn) {
    if (btn) btn.disabled = true;
    if (msg) msg.hidden = true;
    try {
      const res = await fetch(api + "/chats/" + action, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(chatIds ? { chatIds } : {}) });
      const data = await res.json();
      if (data.directory) directory = data.directory;
      if (data.status) status = data.status;
      if (data.error) { if (msg) { msg.textContent = data.error; msg.hidden = false; } }
      else {
        for (const id of chatIds || []) selected.delete(id);
        window.poToast(chatDone[action] || "Xong.", "ok");
      }
    } catch {
      window.poToast("Không gọi được server.", "bad");
    }
    if (btn) btn.disabled = false;
    render();
    renderChats();
  }

  document.querySelectorAll("[data-chat]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const action = btn.dataset.chat;
      if (action === "refresh") return chatAction("refresh", null, btn);
      if (selected.size === 0) { window.poToast("Chưa chọn cuộc hội thoại nào.", "bad"); return; }
      chatAction(action, [...selected], btn);
    });
  });

  $("chats").addEventListener("change", (event) => {
    const box = event.target;
    if (box.dataset.all !== undefined) {
      for (const c of visibleRows()) box.checked ? selected.add(c.chatId) : selected.delete(c.chatId);
    } else if (box.dataset.pick) {
      box.checked ? selected.add(box.dataset.pick) : selected.delete(box.dataset.pick);
    }
    renderChats();
  });

  $("chats").addEventListener("click", (event) => {
    const btn = event.target.closest("[data-one]");
    if (btn) chatAction(btn.dataset.one, [btn.dataset.id], btn);
  });

  $("chatFilter").addEventListener("input", renderChats);
  $("chatShow").addEventListener("change", renderChats);

  const done = { start: "Đã bật relay.", stop: "Đã tắt relay.", restart: "Đã khởi động lại.", check: "Đã kiểm tra quyền.", clear: "Đã xóa log." };
  document.querySelectorAll("[data-action]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const action = btn.dataset.action;
      if (action === "stop" && !window.confirm("Tắt relay? Tin mới trong nhóm sẽ không được tóm tắt cho tới khi bật lại.")) return;
      btn.disabled = true;
      if (msg) msg.hidden = true;
      try {
        const res = await fetch(api + "/control/" + action, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
        const data = await res.json();
        if (data.status) status = data.status;
        if (data.error) { if (msg) { msg.textContent = data.error; msg.hidden = false; } }
        else window.poToast(done[action] || "Xong.", "ok");
      } catch {
        window.poToast("Không gọi được server.", "bad");
      }
      btn.disabled = false;
      render();
    });
  });

  render();
  renderChats();
  setInterval(refresh, 2000);
})();
`;
}
