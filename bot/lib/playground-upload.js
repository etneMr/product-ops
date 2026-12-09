(() => {
  if (window.__productOpsUpload) return;
  window.__productOpsUpload = true;

  try {
    if (!localStorage.getItem("agent-serve.playground.theme")) localStorage.setItem("agent-serve.playground.theme", "light");
  } catch {}

  const MAX_IMAGES = 3;
  const MAX_BYTES = 1_500_000;
  const pending = [];

  const host = document.createElement("div");
  host.id = "product-ops-upload";
  host.innerHTML =
    '<button type="button" data-pick>Ảnh</button><div data-shots></div><span data-status></span><input data-file type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden>';
  const style = document.createElement("style");
  style.textContent = `
    #product-ops-upload {
      position: fixed;
      z-index: 40;
      display: flex;
      gap: 8px;
      align-items: center;
      max-width: 640px;
      color: #c9d1d9;
      font: 12px/1.2 ui-sans-serif, system-ui, sans-serif;
    }
    #product-ops-upload[hidden] { display: none; }
    #product-ops-upload button[data-pick] {
      border: 1px solid #30363d;
      background: #161b22;
      color: inherit;
      border-radius: 999px;
      padding: 4px 10px;
      cursor: pointer;
    }
    #product-ops-upload [data-shots] { display: flex; gap: 6px; }
    #product-ops-upload figure {
      margin: 0;
      position: relative;
    }
    #product-ops-upload img {
      width: 36px;
      height: 36px;
      object-fit: cover;
      border-radius: 6px;
      display: block;
    }
    #product-ops-upload figure button {
      position: absolute;
      top: -6px;
      right: -6px;
      width: 16px;
      height: 16px;
      border: 0;
      border-radius: 999px;
      background: #21262d;
      color: #fff;
      cursor: pointer;
      padding: 0;
    }
    #product-ops-upload [data-status] { opacity: 0.8; }
    html[data-theme="cursor-light"] #product-ops-upload { color: #4e5969; }
    html[data-theme="cursor-light"] #product-ops-upload button[data-pick] { border-color: #d0d3d9; background: #fff; }
    html[data-theme="cursor-light"] #product-ops-upload button[data-pick]:hover { border-color: #3370ff; color: #3370ff; }
    html[data-theme="cursor-light"] #product-ops-upload figure button { background: #1f2329; }
  `;
  document.documentElement.append(style, host);
  mountNav();
  mountMentions();

  const pick = host.querySelector("[data-pick]");
  const shots = host.querySelector("[data-shots]");
  const status = host.querySelector("[data-status]");
  const input = host.querySelector("[data-file]");
  pick.addEventListener("click", () => input.click());
  input.addEventListener("change", () => {
    for (const file of input.files ?? []) addFile(file);
    input.value = "";
  });
  shots.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-id]");
    if (!button) return;
    const index = pending.findIndex((shot) => shot.id === button.dataset.id);
    if (index >= 0) pending.splice(index, 1);
    render();
  });

  const origFetch = window.fetch.bind(window);
  window.fetch = async (resource, init) => {
    const prepared = await prepare(resource, init);
    if (!prepared) return origFetch(resource, init);
    try {
      const response = await origFetch(prepared.url, prepared.init);
      if (!response.ok) restore(prepared.shots);
      return response;
    } catch (error) {
      restore(prepared.shots);
      throw error;
    }
  };

  document.addEventListener("paste", (event) => {
    if (!inPrompt(event.target)) return;
    const files = imageFiles(event.clipboardData);
    if (files.length === 0) return;
    event.preventDefault();
    for (const file of files) addFile(file);
  }, true);

  document.addEventListener("dragover", (event) => {
    if (!inPrompt(event.target) || !hasImage(event.dataTransfer)) return;
    event.preventDefault();
  }, true);

  document.addEventListener("drop", (event) => {
    if (!inPrompt(event.target)) return;
    const files = imageFiles(event.dataTransfer);
    if (files.length === 0) return;
    event.preventDefault();
    for (const file of files) addFile(file);
  }, true);

  const place = () => {
    const prompt = document.querySelector(".pg-prompt");
    if (!prompt) {
      host.hidden = true;
      return;
    }
    const rect = prompt.getBoundingClientRect();
    if (rect.width < 40 || rect.bottom < 0) {
      host.hidden = true;
      return;
    }
    host.hidden = false;
    host.style.left = `${rect.left + 8}px`;
    host.style.top = `${Math.max(8, rect.top - host.offsetHeight - 8)}px`;
  };
  const tick = () => {
    place();
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  function mountMentions() {
    const popup = document.createElement("div");
    popup.id = "product-ops-mentions";
    popup.hidden = true;
    const mentionStyle = document.createElement("style");
    mentionStyle.textContent = `
      #product-ops-mentions {
        position: fixed;
        z-index: 50;
        display: grid;
        gap: 2px;
        max-height: 240px;
        overflow: auto;
        padding: 6px;
        border: 1px solid #30363d;
        border-radius: 12px;
        background: #161b22;
        box-shadow: 0 12px 32px rgba(0,0,0,.35);
      }
      #product-ops-mentions[hidden] { display: none; }
      #product-ops-mentions button {
        display: grid;
        gap: 2px;
        width: 100%;
        text-align: left;
        border: 0;
        border-radius: 8px;
        background: transparent;
        color: #e8edf2;
        padding: 8px 10px;
        cursor: pointer;
        font: 13px/1.3 ui-sans-serif, system-ui, sans-serif;
      }
      #product-ops-mentions button strong { font-weight: 650; }
      #product-ops-mentions button span { color: #8b95a1; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      #product-ops-mentions button.active, #product-ops-mentions button:hover { background: #1c3044; }
      html[data-theme="cursor-light"] #product-ops-mentions { border-color: #e5e6eb; background: #fff; box-shadow: 0 6px 20px rgba(31,35,41,.1); }
      html[data-theme="cursor-light"] #product-ops-mentions button { color: #1f2329; }
      html[data-theme="cursor-light"] #product-ops-mentions button span { color: #646a73; }
      html[data-theme="cursor-light"] #product-ops-mentions button.active, html[data-theme="cursor-light"] #product-ops-mentions button:hover { background: #e8efff; }
    `;
    document.head.append(mentionStyle);
    document.body.append(popup);
    let items = [];
    let active = 0;
    let token = null;
    let requestId = 0;
    const placePopup = () => {
      const prompt = document.querySelector(".pg-prompt");
      if (!prompt || popup.hidden) return;
      const rect = prompt.getBoundingClientRect();
      popup.style.left = `${rect.left}px`;
      popup.style.width = `${Math.min(rect.width, 480)}px`;
      popup.style.top = `${Math.max(8, rect.top - popup.offsetHeight - 8)}px`;
    };
    const hide = () => {
      popup.hidden = true;
      items = [];
      token = null;
    };
    const renderItems = () => {
      popup.replaceChildren(
        ...items.map((item, index) => {
          const button = document.createElement("button");
          button.type = "button";
          button.className = index === active ? "active" : "";
          const title = document.createElement("strong");
          title.textContent = item.mention;
          const detail = document.createElement("span");
          detail.textContent = item.kind === "prd" ? `PRD · ${item.detail}` : item.detail;
          button.append(title, detail);
          button.addEventListener("mousedown", (event) => {
            event.preventDefault();
            choose(index);
          });
          return button;
        }),
      );
      popup.hidden = items.length === 0;
      placePopup();
    };
    const choose = (index) => {
      const item = items[index];
      const box = document.querySelector(".pg-prompt-input");
      if (!item || !(box instanceof HTMLTextAreaElement) || !token) return;
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      if (!setter) return;
      const next = `${box.value.slice(0, token.start)}${item.mention} ${box.value.slice(box.selectionStart)}`;
      setter.call(box, next);
      const caret = token.start + item.mention.length + 1;
      box.focus();
      box.setSelectionRange(caret, caret);
      box.dispatchEvent(new Event("input", { bubbles: true }));
      hide();
    };
    const refresh = () => {
      const box = document.querySelector(".pg-prompt-input");
      if (!(box instanceof HTMLTextAreaElement) || document.activeElement !== box) {
        hide();
        return;
      }
      const found = mentionToken(box.value, box.selectionStart);
      if (!found) {
        hide();
        return;
      }
      token = found;
      const current = ++requestId;
      fetch(suggestUrl(found.query))
        .then((response) => (response.ok ? response.json() : null))
        .then((payload) => {
          if (current !== requestId) return;
          items = payload && Array.isArray(payload.items) ? payload.items : [];
          active = 0;
          renderItems();
        })
        .catch(() => {
          if (current === requestId) hide();
        });
    };
    document.addEventListener("input", (event) => {
      if (event.target instanceof HTMLTextAreaElement && event.target.classList.contains("pg-prompt-input")) refresh();
    }, true);
    document.addEventListener("keyup", (event) => {
      if (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "Home" || event.key === "End") refresh();
    }, true);
    document.addEventListener("keydown", (event) => {
      if (popup.hidden || items.length === 0) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        active = (active + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
        renderItems();
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        event.stopPropagation();
        choose(active);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        hide();
      }
    }, true);
    document.addEventListener("click", (event) => {
      if (popup.hidden) return;
      const target = event.target;
      if (target instanceof Node && (popup.contains(target) || target instanceof HTMLTextAreaElement)) return;
      hide();
    });
    const tickMentions = () => {
      placePopup();
      requestAnimationFrame(tickMentions);
    };
    requestAnimationFrame(tickMentions);
  }

  function mentionToken(value, caret) {
    const before = value.slice(0, caret);
    const match = /(^|\s)@([^\s@]*)$/.exec(before);
    if (!match) return null;
    return { query: match[2], start: caret - match[2].length - 1 };
  }

  function suggestUrl(query) {
    const base = location.pathname.replace(/\/playground\/?.*$/, "");
    const url = new URL(`${base}/v1/channels/map/suggest`, location.origin);
    if (query) url.searchParams.set("q", query);
    return url.href;
  }

  function mountNav() {
    if (document.querySelector(".product-ops-nav")) return;
    const base = location.pathname.replace(/\/playground\/?.*$/, "");
    const nav = document.createElement("aside");
    nav.className = "product-ops-nav";
    const home = `${base}/v1/channels/map/board/home`;
    const chat = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3.5h11a1 1 0 0 1 1 1V10a1 1 0 0 1-1 1H6.8L3.5 13.2V11h-1a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
    const token = `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2.2" y="2.2" width="11.6" height="11.6" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5 6.2h6M5 8.5h4.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`;
    const map = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3.5 6 2.2l4 1.6 3.5-1.3v10.1L10 14l-4-1.6-3.5 1.3V3.5Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M6 2.2v10.2M10 3.8v10.2" stroke="currentColor" stroke-width="1.4"/></svg>`;
    const doc = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.2h5.2L12.8 6v7.8H4V2.2Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M9.1 2.5V6H12.6M6 8.6h4M6 11h2.8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    const room = `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.8" y="3" width="4.2" height="3.2" rx=".6" fill="none" stroke="currentColor" stroke-width="1.3"/><rect x="10" y="6.4" width="4.2" height="3.2" rx=".6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M6 4.6h2.2a2 2 0 0 1 2 2V8" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>`;
    const relay = `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.8" y="2.6" width="12.4" height="10.8" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="m4.6 6.4 2 1.6-2 1.6M8.4 10h3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    const jump = (hash, tone, icon, label) => `<a href="${home}#${hash}" target="_top"><span class="app-ico" style="--tone:${tone}">${icon}</span><span>${label}</span></a>`;
    const botIds = ["find-bug", "check-bug", "summarize-report", "prd-digest", "lark-relay"];
    const botHtml = botIds.map((id) => {
      const inner = `<span class="bot-dot" aria-hidden="true"></span><span class="bot-name">${id}</span><span class="bot-state">Rảnh</span>`;
      const row = id === "lark-relay"
        ? `<a class="bot" href="${home}#relay" target="_top" data-bot="${id}" data-state="free">${inner}</a>`
        : `<div class="bot" data-bot="${id}" data-state="free">${inner}</div>`;
      return `<li>${row}</li>`;
    }).join("");
    nav.innerHTML = `<a class="brand" href="${home}" target="_top"><span class="mark" aria-hidden="true">po</span><span>product-ops</span></a><p class="side-label">Agent</p><ul class="bot-list" data-bots="${base}/v1/channels/map/bots">${botHtml}</ul><nav class="side-foot" aria-label="Điều hướng chính">${jump("phong", "#7c5cbf", room, "Phòng")}${jump("hoi-thoai", "#3370ff", chat, "Hội thoại")}${jump("ban-do", "#14a38b", map, "Bản đồ")}${jump("prd-files", "#f07c13", doc, "PRD")}${jump("token", "#2f9e44", token, "Token")}${jump("relay", "#4e5969", relay, "Relay")}</nav>`;
    watchBots(nav);
    const font = document.createElement("link");
    font.rel = "stylesheet";
    font.href = "https://fonts.googleapis.com/css2?family=Inter:wght@400..700&display=swap";
    document.head.append(font);
    const navStyle = document.createElement("style");
    navStyle.textContent = `
      body { display: flex; min-height: 100vh; margin: 0; }
      #root { flex: 1; min-width: 0; height: 100vh; }
      .product-ops-nav { width: 280px; flex: none; box-sizing: border-box; height: 100vh; padding: 16px 12px 12px; display: flex; flex-direction: column; background: #f7f8fa; border-right: 1px solid #e5e6eb; color: #1f2329; font: 400 14px/1.5 "Inter", -apple-system, BlinkMacSystemFont, "PingFang SC", system-ui, sans-serif; }
      .product-ops-nav .brand { display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 0 8px; margin-bottom: 20px; color: #1f2329; text-decoration: none; font-size: 15px; font-weight: 600; }
      .product-ops-nav .mark { width: 28px; height: 28px; border-radius: 8px; display: grid; place-items: center; background: #3370ff; color: #fff; font-size: 12px; font-weight: 700; }
      .product-ops-nav .side-label { margin: 0 0 8px; padding: 0 8px; color: #646a73; font-size: 12px; font-weight: 500; }
      .product-ops-nav .bot-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
      .product-ops-nav .bot { display: grid; grid-template-columns: 8px minmax(0, 1fr) auto; align-items: center; gap: 8px; min-height: 34px; padding: 0 8px; border-radius: 6px; color: #1f2329; text-decoration: none; font-size: 13px; }
      .product-ops-nav .bot-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .product-ops-nav .bot-dot { width: 8px; height: 8px; border-radius: 99px; background: #c3c6cc; }
      .product-ops-nav .bot-state { color: #646a73; font-size: 12px; }
      .product-ops-nav .bot[data-state="running"] .bot-dot { background: #1f8a3a; box-shadow: 0 0 0 3px #e8f7ec; }
      .product-ops-nav .bot[data-state="running"] .bot-state { color: #1f8a3a; font-weight: 500; }
      .product-ops-nav a.bot:hover { background: #eff0f1; }
      .product-ops-nav .side-foot { margin-top: auto; padding-top: 12px; display: grid; gap: 2px; border-top: 1px solid #e5e6eb; }
      .product-ops-nav nav a { display: flex; align-items: center; gap: 10px; min-height: 36px; padding: 0 8px; border-radius: 6px; color: #1f2329; text-decoration: none; transition: background-color 150ms; }
      .product-ops-nav .app-ico { width: 20px; height: 20px; flex: none; display: grid; place-items: center; border-radius: 5px; background: var(--tone); color: #fff; }
      .product-ops-nav .app-ico svg { width: 13px; height: 13px; }
      .product-ops-nav nav a:hover { background: #eff0f1; }
      .product-ops-nav nav a[aria-current="page"] { background: #e6e8eb; font-weight: 500; }
      .product-ops-nav a:focus-visible { outline: 2px solid #3370ff; outline-offset: 2px; }
    `;
    document.head.append(navStyle);
    document.body.prepend(nav);
    document.addEventListener("click", (event) => {
      const link = event.target instanceof Element ? event.target.closest(".product-ops-nav a") : null;
      if (!link) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (link.href !== location.href) location.assign(link.href);
    }, true);
  }

  function watchBots(nav) {
    const bots = nav.querySelector(".bot-list");
    if (!(bots instanceof HTMLElement) || !bots.dataset.bots) return;
    const paint = (rows) => {
      if (!Array.isArray(rows)) return;
      const byId = new Map(rows.map((row) => [row && row.id, row && row.state]));
      for (const el of bots.querySelectorAll("[data-bot]")) {
        const on = byId.get(el.dataset.bot) === "running";
        el.dataset.state = on ? "running" : "free";
        const label = el.querySelector(".bot-state");
        if (label) label.textContent = on ? "Đang chạy" : "Rảnh";
      }
    };
    const load = async () => {
      try {
        const res = await fetch(bots.dataset.bots, { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        paint(data.bots);
      } catch {}
    };
    load();
    setInterval(() => { if (!document.hidden) load(); }, 4000);
  }

  function inPrompt(target) {
    const prompt = document.querySelector(".pg-prompt");
    const box = document.querySelector(".pg-prompt-input");
    if (box instanceof HTMLElement && (target === box || document.activeElement === box)) return true;
    return prompt instanceof HTMLElement && target instanceof Node && prompt.contains(target);
  }

  function imageItems(data) {
    if (!data) return [];
    const items = data.items ? [...data.items] : [];
    const fromItems = items.filter((item) => item.kind === "file" && item.type.startsWith("image/"));
    if (fromItems.length > 0) return fromItems;
    const files = data.files ? [...data.files] : [];
    return files
      .filter((file) => file.type.startsWith("image/"))
      .map((file) => ({ getAsFile: () => file }));
  }

  function hasImage(data) {
    return imageItems(data).length > 0;
  }

  function imageFiles(data) {
    return imageItems(data)
      .map((item) => item.getAsFile())
      .filter((file) => file);
  }

  function addFile(file) {
    if (pending.length >= MAX_IMAGES) {
      setStatus("Tối đa 3 ảnh mỗi tin.");
      return;
    }
    if (file.size > MAX_BYTES) {
      setStatus("Ảnh lớn hơn 1.5 MB.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const bytes = new Uint8Array(reader.result);
      const mimeType = sniff(bytes);
      if (mimeType === undefined) {
        setStatus("Chỉ nhận png, jpeg, gif, webp.");
        return;
      }
      pending.push({
        id: Math.random().toString(36).slice(2),
        data: toBase64(bytes),
        mimeType,
        url: URL.createObjectURL(new Blob([bytes], { type: mimeType })),
      });
      noteIfEmpty();
      setStatus("");
      render();
    };
    reader.readAsArrayBuffer(file);
  }

  function render() {
    shots.replaceChildren(
      ...pending.map((shot) => {
        const figure = document.createElement("figure");
        const image = document.createElement("img");
        image.src = shot.url;
        image.alt = "";
        const remove = document.createElement("button");
        remove.type = "button";
        remove.dataset.id = shot.id;
        remove.textContent = "×";
        remove.setAttribute("aria-label", "Bỏ ảnh");
        figure.append(image, remove);
        return figure;
      }),
    );
  }

  function setStatus(text) {
    status.textContent = text;
  }

  function noteIfEmpty() {
    const box = document.querySelector(".pg-prompt-input");
    if (!(box instanceof HTMLTextAreaElement) || box.value.trim() !== "") return;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    if (!setter) return;
    setter.call(box, "Ảnh đính kèm.");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  }

  async function prepare(resource, init) {
    if (pending.length === 0) return null;
    const method = ((init && init.method) || (resource instanceof Request ? resource.method : "GET")).toUpperCase();
    if (method !== "POST") return null;
    const raw = typeof resource === "string" ? resource : resource instanceof URL ? resource.href : resource.url;
    let url;
    try {
      url = new URL(raw, location.origin);
    } catch {
      return null;
    }
    if (!/\/v1\/session(?:\/[^/]+)?$/.test(url.pathname)) return null;
    let bodyText = null;
    if (init && typeof init.body === "string") bodyText = init.body;
    else if (resource instanceof Request) bodyText = await resource.clone().text();
    if (bodyText === null) return null;
    let body;
    try {
      body = JSON.parse(bodyText);
    } catch {
      return null;
    }
    if (typeof body.message !== "string") return null;
    const shots = pending.splice(0, pending.length);
    render();
    try {
      const paths = [];
      for (const shot of shots) {
        const response = await origFetch(saveUrl(), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ data: shot.data, mimeType: shot.mimeType }),
        });
        const saved = await response.json().catch(() => null);
        if (!response.ok || !saved || typeof saved.path !== "string") {
          throw new Error(saved && saved.error ? saved.error : "Không lưu được ảnh.");
        }
        paths.push(saved.path);
      }
      body.message = `${body.message.trim()}\n\n${instruction(paths)}`;
      const headers = new Headers(resource instanceof Request ? resource.headers : undefined);
      if (init && init.headers) new Headers(init.headers).forEach((value, key) => headers.set(key, value));
      headers.set("content-type", "application/json");
      setStatus("");
      return {
        url: url.href,
        init: { ...(init ?? {}), method: "POST", headers, body: JSON.stringify(body) },
        shots,
      };
    } catch (error) {
      restore(shots);
      setStatus(error instanceof Error ? error.message : "Không lưu được ảnh.");
      throw error;
    }
  }

  function restore(shots) {
    pending.unshift(...shots);
    render();
  }

  function saveUrl() {
    const base = location.pathname.replace(/\/playground\/?$/, "");
    return `${base}/v1/channels/upload/save/image`;
  }

  function instruction(paths) {
    const lines = paths.map((file) => `- gọi read-image với source "file" và path ${file}`);
    return [
      "Ảnh đã tải lên từ khung playground. Trước khi xử lý tin nhắn phía trên, hãy lần lượt:",
      ...lines,
      "Đọc xong mới trả lời hoặc giao agent con. Kèm những gì nhìn thấy trong từng ảnh.",
    ].join("\n");
  }

  function toBase64(bytes) {
    let binary = "";
    for (let index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    }
    return btoa(binary);
  }

  function sniff(bytes) {
    if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return "image/png";
    }
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
    if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "image/gif";
    if (
      bytes.length >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    ) {
      return "image/webp";
    }
    return undefined;
  }
})();
