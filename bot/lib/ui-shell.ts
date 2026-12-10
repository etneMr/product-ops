import { listBots } from "./bot-roster";
import { OUTSIDE_NODES, ROOM_NODES, type RoomKind } from "./department";

export type NavKey = "phong" | "hoi-thoai" | "prd-files" | "token";
export type ShellPage = "room" | "prd" | "token";

export type ShellInput = {
  base: string;
  title: string;
  description: string;
  body: string;
  current?: ShellPage;
  css?: string;
  script?: string;
};

export type BoardPart = {
  body: string;
  css: string;
  script: string;
};

export function navItems(_base: string): { key: NavKey; label: string; href: string; icon: string; tone: string; group?: "room" }[] {
  return [
    { key: "phong", label: "Phòng", href: "/#phong", icon: roomIcon(), tone: "#7c5cbf", group: "room" },
    { key: "hoi-thoai", label: "Hội thoại", href: "/#hoi-thoai", icon: chatIcon(), tone: "#3370ff", group: "room" },
    { key: "prd-files", label: "PRD", href: "/prd", icon: docIcon(), tone: "#f07c13" },
    { key: "token", label: "Token", href: "/token", icon: tokenIcon(), tone: "#2f9e44" },
  ];
}

function renderNav(current: ShellPage | undefined): string {
  const link = (item: ReturnType<typeof navItems>[number]) => {
    const on =
      (current === "room" && item.key === "phong") ||
      (current === "prd" && item.key === "prd-files") ||
      (current === "token" && item.key === "token");
    return `<a href="${escapeAttr(item.href)}"${on ? ' aria-current="page"' : ""}><span class="app-ico" style="--tone:${item.tone}">${item.icon}</span><span>${escapeText(item.label)}</span></a>`;
  };
  const items = navItems("");
  const room = items.filter((item) => item.group === "room").map(link).join("");
  const rest = items.filter((item) => item.group !== "room").map(link).join("");
  return `<div class="nav-group" aria-label="Phòng và hội thoại">${room}</div>${rest}`;
}

export function renderShell(input: ShellInput): string {
  const home = "/";
  const links = renderNav(input.current);
  const bots = renderBotList();
  return `<!doctype html>
<html lang="vi" data-type="software" data-radius="sharp">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeText(input.title)} · product-ops</title>
  <meta name="description" content="${escapeAttr(input.description)}" />
  <meta name="page-type" content="software" />
  <meta name="site-kind" content="software" />
  <meta name="theme-color" content="#ffffff" />
  <meta property="og:title" content="${escapeAttr(input.title)} · product-ops" />
  <meta property="og:description" content="${escapeAttr(input.description)}" />
  <link rel="icon" href="data:image/svg+xml,${encodeURIComponent(MARK_SVG)}" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400..700&family=JetBrains+Mono:wght@400..500&display=swap" rel="stylesheet" />
  <style>${SHELL_CSS}${input.css ?? ""}</style>
</head>
<body>
  <a class="skip-link" href="#top">Bỏ qua tới nội dung</a>
  <header class="topbar">
    <a class="brand" href="${escapeAttr(home)}"><span class="mark" aria-hidden="true">po</span><span>product-ops</span></a>
    <button type="button" class="menu-toggle" aria-expanded="false" aria-controls="po-nav" aria-label="Mở menu">${menuIcon()}</button>
  </header>
  <aside class="sidebar" id="po-nav">
    <a class="brand" href="${escapeAttr(home)}"><span class="mark" aria-hidden="true">po</span><span>product-ops</span></a>
    <p class="side-label">Agent</p>
    <ul class="bot-list" data-bots="${escapeAttr(`${input.base}/v1/channels/map/bots`)}">${bots}</ul>
    <nav class="side-foot" aria-label="Điều hướng chính">${links}</nav>
  </aside>
  <main id="top" tabindex="-1">${input.body}</main>
  <div class="toast" id="po-toast" role="status" aria-live="polite" hidden></div>
  <script>${SHELL_SCRIPT}${input.script ?? ""}</script>
</body>
</html>`;
}

const MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#3370ff"/><text x="16" y="21" font-family="sans-serif" font-size="13" font-weight="700" text-anchor="middle" fill="#ffffff">po</text></svg>`;

const SHELL_CSS = `
:root {
  color-scheme: light;
  --bg: #ffffff; --side-bg: #f7f8fa; --surface: #ffffff; --surface-2: #f2f3f5; --raise: #ffffff; --hover: #eff0f1;
  --ink: #1f2329; --ink-2: #4e5969; --muted: #646a73;
  --line: #e5e6eb; --line-2: #d0d3d9;
  --accent: #3370ff; --accent-ink: #ffffff; --accent-soft: #e8efff; --accent-deep: #1d4fd8;
  --ok: #1f8a3a; --ok-soft: #e8f7ec;
  --warn: #b25c00; --warn-soft: #fff3e3;
  --bad: #d4382f; --bad-soft: #fdecea;
  --tint-sky: #eef4ff; --tint-mint: #eaf7f2; --tint-peach: #fdf2e9; --tint-sand: #f6f4ee;
  --font-text: "Inter", -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", system-ui, sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
  --r-sm: 4px; --r-md: 6px; --r-lg: 10px; --r-xl: 12px;
  --shadow-sm: 0 1px 2px rgba(31,35,41,.04);
  --shadow-md: 0 6px 20px rgba(31,35,41,.08);
  --ease: cubic-bezier(.2,.8,.2,1);
  --side: 280px; --gutter: 40px;
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; min-height: 100vh; background: var(--bg); color: var(--ink); font: 400 14px/1.6 var(--font-text); font-feature-settings: "cv11", "ss01"; -webkit-font-smoothing: antialiased; }
a { color: var(--accent); text-underline-offset: 3px; }
code, .mono { font-family: var(--font-mono); font-size: 12.5px; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
[hidden] { display: none !important; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.skip-link { position: fixed; left: 16px; top: -60px; z-index: 50; padding: 10px 14px; border-radius: var(--r-md); background: var(--accent); color: var(--accent-ink); font-weight: 500; text-decoration: none; }
.skip-link:focus { top: 12px; }

.brand { display: flex; align-items: center; gap: 10px; color: var(--ink); text-decoration: none; font-weight: 600; font-size: 15px; letter-spacing: -.01em; min-height: 44px; }
.mark { width: 28px; height: 28px; border-radius: 8px; display: grid; place-items: center; background: var(--accent); color: var(--accent-ink); font-size: 12px; font-weight: 700; }
.sidebar { position: fixed; inset: 0 auto 0 0; width: var(--side); padding: 16px 12px 12px; background: var(--side-bg); border-right: 1px solid var(--line); display: flex; flex-direction: column; gap: 0; z-index: 30; }
.sidebar > .brand { padding: 0 8px; margin-bottom: 20px; }
.side-label { margin: 0 0 8px; padding: 0 8px; color: var(--muted); font-size: 12px; font-weight: 500; }
.bot-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; flex: 1; min-height: 0; overflow: auto; }
.bot-group { margin: 12px 0 2px; padding: 0 8px; color: var(--muted); font-size: 11px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; }
.bot { display: grid; grid-template-columns: 8px minmax(0, 1fr) auto; align-items: center; gap: 8px; width: 100%; min-height: 34px; padding: 0 8px; border: 0; border-radius: var(--r-md); background: transparent; color: var(--ink); text-decoration: none; font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
.bot-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bot-dot { width: 8px; height: 8px; border-radius: 99px; background: #c3c6cc; }
.bot-state { color: var(--muted); font-size: 12px; }
.bot-state:empty { display: none; }
.bot[data-state="running"] .bot-dot { background: var(--ok); box-shadow: 0 0 0 3px var(--ok-soft); }
.bot[data-state="running"] .bot-state { color: var(--ok); font-weight: 500; }
.bot[data-on-path="1"] .bot-dot { background: var(--run, var(--ok)); box-shadow: none; }
.bot:hover { background: var(--hover); }
.bot[aria-pressed="true"], a.bot[aria-current="page"] { background: #e6e8eb; font-weight: 500; }
.side-foot { margin-top: auto; padding-top: 12px; display: grid; gap: 2px; border-top: 1px solid var(--line); }
.nav-group { display: grid; gap: 2px; margin-bottom: 8px; padding: 4px; border-radius: 10px; background: #e8eaee; }
.sidebar nav a { display: flex; align-items: center; gap: 10px; min-height: 36px; padding: 0 8px; border-radius: var(--r-md); color: var(--ink); text-decoration: none; font-size: 14px; font-weight: 400; transition: background-color 150ms var(--ease); }
.app-ico { width: 20px; height: 20px; flex: none; display: grid; place-items: center; border-radius: 5px; background: var(--tone, var(--accent)); color: #fff; }
.app-ico svg { width: 13px; height: 13px; }
.sidebar nav a:hover { background: var(--hover); }
.sidebar nav a[aria-current="page"] { background: #e6e8eb; font-weight: 500; }
.topbar { display: none; }
.menu-toggle { display: none; }
main { margin-left: var(--side); padding: 32px var(--gutter) 72px; min-width: 0; }
.wrap { max-width: 1240px; margin: 0 auto; }

.page-head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 16px 24px; padding-bottom: 20px; border-bottom: 1px solid var(--line); }
.page-head h1, .page-head h2 { margin: 0; font-size: 24px; line-height: 1.25; font-weight: 600; letter-spacing: -.02em; display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
.lede { margin: 8px 0 0; max-width: 72ch; color: var(--muted); font-size: 14px; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.block { margin-top: 32px; }
.block-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px 16px; margin-bottom: 12px; }
.block-head h2 { margin: 0; font-size: 16px; line-height: 1.4; font-weight: 600; letter-spacing: -.01em; }
.block-head p { margin: 0; color: var(--muted); font-size: 13px; }
.note { margin: 12px 0 0; padding: 10px 14px; border-radius: var(--r-md); background: var(--warn-soft); color: var(--warn); border: 1px solid #fbd9b0; }
.empty { margin: 0; padding: 28px 20px; border: 1px dashed var(--line-2); border-radius: var(--r-lg); color: var(--muted); text-align: center; background: #fafbfc; }

.stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-top: 20px; }
.stat { padding: 16px 18px; border-radius: var(--r-xl); background: var(--tint-sky); border: 1px solid transparent; min-width: 0; }
.stats > .stat:nth-child(4n+2) { background: var(--tint-mint); }
.stats > .stat:nth-child(4n+3) { background: var(--tint-peach); }
.stats > .stat:nth-child(4n+4) { background: var(--tint-sand); }
.stat dt, .stat .label { color: var(--ink-2); font-size: 13px; font-weight: 500; }
.stat dd, .stat .value { margin: 6px 0 0; font-size: 22px; line-height: 1.2; font-weight: 600; letter-spacing: -.02em; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.stat.lead { background: var(--accent-soft); border-color: #c9d8ff; }
.stat.lead .value { color: var(--accent-deep); }

.panel { background: var(--surface); border: 1px solid var(--line); border-radius: var(--r-xl); box-shadow: var(--shadow-sm); }
.panel-pad { padding: 18px 20px; }

.btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 36px; padding: 0 14px; border-radius: var(--r-md); border: 1px solid var(--line-2); background: #fff; color: var(--ink); font: 500 14px/1 var(--font-text); text-decoration: none; cursor: pointer; white-space: nowrap; transition: background-color 150ms var(--ease), border-color 150ms var(--ease), color 150ms var(--ease), transform 150ms var(--ease), box-shadow 150ms var(--ease); }
.btn svg { width: 16px; height: 16px; flex: none; }
.btn--primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
.btn--danger { color: var(--bad); border-color: #f3c2bd; }
.btn--sm { min-height: 30px; padding: 0 10px; font-size: 13px; }
.btn:disabled { opacity: .5; cursor: not-allowed; }
.btn.is-done { color: var(--ok); border-color: #a8dcb6; }
.icon-btn { display: inline-grid; place-items: center; width: 32px; height: 32px; border-radius: var(--r-md); border: 1px solid transparent; background: transparent; color: var(--muted); cursor: pointer; transition: background-color 150ms var(--ease), color 150ms var(--ease), transform 150ms var(--ease); }
.icon-btn svg { width: 16px; height: 16px; }
.icon-btn:hover { background: var(--bad-soft); color: var(--bad); }
.icon-btn:disabled { opacity: .5; cursor: not-allowed; }

.tag { display: inline-flex; align-items: center; min-height: 26px; padding: 0 8px; border-radius: var(--r-sm); border: 1px solid var(--line); background: var(--surface-2); color: var(--ink-2); font: 500 12px/1 var(--font-mono); text-decoration: none; cursor: pointer; transition: background-color 150ms var(--ease), border-color 150ms var(--ease), color 150ms var(--ease); }
.tag:hover { border-color: var(--accent); color: var(--accent); background: var(--accent-soft); }
.tag.is-done { border-color: var(--ok); color: var(--ok); }
.tag--mention { background: var(--accent-soft); border-color: transparent; color: var(--accent-deep); }
.chip { display: inline-flex; align-items: center; min-height: 24px; padding: 0 8px; border-radius: var(--r-sm); background: var(--surface-2); color: var(--ink-2); font-size: 12px; }
.chip--accent { background: var(--accent-soft); color: var(--accent-deep); }
.chip--warn { background: var(--warn-soft); color: var(--warn); }
.pill { display: inline-flex; align-items: center; gap: 6px; min-height: 22px; padding: 0 8px; border-radius: var(--r-sm); background: var(--surface-2); color: var(--ink-2); font-size: 12px; font-weight: 500; white-space: nowrap; }
.pill::before { content: ""; width: 6px; height: 6px; border-radius: 99px; background: currentColor; }
.pill.ok { background: var(--ok-soft); color: var(--ok); }
.pill.warn { background: var(--warn-soft); color: var(--warn); }
.pill.bad { background: var(--bad-soft); color: var(--bad); }

.field { display: grid; gap: 6px; }
.field label { color: var(--ink-2); font-size: 13px; font-weight: 500; }
.input { width: 100%; min-height: 36px; padding: 0 12px; border-radius: var(--r-md); border: 1px solid var(--line-2); background: #fff; color: var(--ink); font: inherit; transition: border-color 150ms var(--ease), box-shadow 150ms var(--ease); }
.input::placeholder { color: #8f959e; }
.input:hover { border-color: #a9aeb8; }
.input:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px rgba(51,112,255,.15); }
.check { display: inline-flex; align-items: center; gap: 8px; min-height: 36px; cursor: pointer; color: var(--ink-2); }
.check input { width: 16px; height: 16px; accent-color: var(--accent); margin: 0; }

.table-scroll { overflow-x: auto; border-radius: var(--r-xl); border: 1px solid var(--line); background: var(--surface); }
table.data { width: 100%; border-collapse: collapse; font-size: 14px; }
table.data th, table.data td { padding: 11px 16px; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; }
table.data th { position: sticky; top: 0; background: #f7f8fa; color: var(--muted); font-size: 12.5px; font-weight: 500; white-space: nowrap; }
table.data tbody tr { transition: background-color 150ms var(--ease); }
table.data tbody tr:hover { background: #f7f9fc; }
table.data tbody tr:last-child td { border-bottom: 0; }
table.data tfoot td { background: #f7f8fa; color: var(--ink); font-weight: 600; border-bottom: 0; border-top: 1px solid var(--line-2); }
.num { text-align: right !important; font-variant-numeric: tabular-nums; white-space: nowrap; }

.toast { position: fixed; right: 24px; bottom: 24px; z-index: 60; max-width: min(420px, calc(100vw - 48px)); padding: 12px 16px; border-radius: var(--r-lg); background: #fff; border: 1px solid var(--line); color: var(--ink); box-shadow: var(--shadow-md); }
.toast.bad { border-color: #f3c2bd; color: var(--bad); }
.toast.ok { border-color: #a8dcb6; }

@media (hover: hover) and (pointer: fine) {
  .btn:not(:disabled):hover { transform: translateY(-1px); background-color: #f5f6f7; border-color: #a9aeb8; }
  .btn--primary:not(:disabled):hover { background: #4e83fd; border-color: #4e83fd; box-shadow: 0 4px 12px rgba(51,112,255,.25); }
  .btn--danger:not(:disabled):hover { background: var(--bad-soft); border-color: #eb9d96; }
  .btn:not(:disabled):active { transform: translateY(1px) scale(.985); transition-duration: 90ms; }
  .icon-btn:not(:disabled):active, .tag:active { transform: scale(.96); transition-duration: 90ms; }
  a.card-link { transition: transform 180ms var(--ease), border-color 180ms var(--ease), box-shadow 180ms var(--ease); }
  a.card-link:hover { transform: translateY(-2px); border-color: var(--line-2); box-shadow: var(--shadow-md); }
}

@media (max-width: 1023px) {
  .sidebar { inset: 56px 0 0 0; width: auto; padding: 12px 16px; border-right: 0; transform: translateY(-8px); opacity: 0; visibility: hidden; transition: opacity 200ms var(--ease), transform 200ms var(--ease), visibility 0s linear 200ms; }
  .sidebar > .brand { display: none; }
  .sidebar nav a, .bot { min-height: 48px; font-size: 16px; }
  body.nav-open .sidebar { opacity: 1; transform: none; visibility: visible; transition: opacity 200ms var(--ease), transform 200ms var(--ease); }
  body.nav-open { overflow: hidden; }
  .topbar { position: sticky; top: 0; z-index: 40; display: flex; align-items: center; justify-content: space-between; height: 56px; padding: 0 var(--gutter); background: rgba(255,255,255,.94); backdrop-filter: blur(10px); border-bottom: 1px solid var(--line); }
  .menu-toggle { display: inline-grid; place-items: center; width: 44px; height: 44px; margin-right: -10px; border: 0; border-radius: var(--r-md); background: transparent; color: var(--ink); cursor: pointer; }
  .menu-toggle svg { width: 22px; height: 22px; }
  main { margin-left: 0; padding-top: 24px; }
  .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 640px) {
  :root { --gutter: 20px; }
  .page-head h1, .page-head h2 { font-size: 22px; }
  .page-head .actions, .page-head .actions .btn { width: 100%; }
  .btn, .btn--sm, .icon-btn, .input, .check { min-height: 44px; }
  .icon-btn { width: 44px; height: 44px; }
  .tag { min-height: 44px; padding: 0 12px; }
  .stat .value, .stat dd { font-size: 20px; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition-duration: 1ms !important; animation-duration: 1ms !important; }
}
`;

const SHELL_SCRIPT = `
(() => {
  const toggle = document.querySelector(".menu-toggle");
  const setNav = (open) => {
    document.body.classList.toggle("nav-open", open);
    if (toggle) { toggle.setAttribute("aria-expanded", String(open)); toggle.setAttribute("aria-label", open ? "Đóng menu" : "Mở menu"); }
  };
  toggle?.addEventListener("click", () => setNav(!document.body.classList.contains("nav-open")));
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") setNav(false); });
  document.querySelector(".sidebar")?.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest("a, button.bot") : null;
    if (link) setNav(false);
  });
  const bots = document.querySelector(".bot-list");
  if (bots instanceof HTMLElement && bots.dataset.bots) {
    const paint = (rows) => {
      if (!Array.isArray(rows)) return;
      const byId = new Map(rows.map((row) => [row && row.id, row && row.state]));
      for (const el of bots.querySelectorAll("[data-bot]")) {
        if (!(el instanceof HTMLElement)) continue;
        const on = byId.get(el.dataset.bot) === "running";
        el.dataset.state = on ? "running" : "free";
        const label = el.querySelector(".bot-state");
        if (label) label.textContent = on ? "Đang chạy" : "";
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
  const toast = document.getElementById("po-toast");
  let timer = 0;
  window.poToast = (message, tone) => {
    if (!toast) return;
    toast.textContent = message;
    toast.className = "toast" + (tone ? " " + tone : "");
    toast.hidden = false;
    clearTimeout(timer);
    timer = setTimeout(() => { toast.hidden = true; }, tone === "bad" ? 6000 : 2400);
  };
  const moved = { "prd-files": "/prd", token: "/token", "ban-do": "/", relay: "/" };
  const hash = location.hash.replace("#", "");
  if (document.getElementById("phong") && Object.prototype.hasOwnProperty.call(moved, hash)) {
    location.replace(moved[hash]);
    return;
  }
  const sections = ["phong", "hoi-thoai"];
  const markSection = (id) => {
    for (const link of document.querySelectorAll(".side-foot a")) {
      if (!(link instanceof HTMLAnchorElement)) continue;
      const href = link.getAttribute("href") || "";
      if (href.endsWith("#" + id)) link.setAttribute("aria-current", "page");
      else if (href.startsWith("/#")) link.removeAttribute("aria-current");
    }
  };
  const fromHash = () => {
    const id = (location.hash || "#phong").replace("#", "");
    if (sections.includes(id)) markSection(id);
  };
  const markVisible = () => {
    const line = window.innerHeight * 0.22;
    let best = "";
    for (const id of sections) {
      const section = document.getElementById(id);
      if (section && section.getBoundingClientRect().top <= line) best = id;
    }
    if (best) markSection(best);
  };
  if (document.getElementById("phong")) {
  fromHash();
  window.addEventListener("hashchange", () => {
    fromHash();
    requestAnimationFrame(markVisible);
  });
  let spyTimer = 0;
  const scheduleSpy = () => {
    clearTimeout(spyTimer);
    spyTimer = window.setTimeout(markVisible, 60);
  };
  document.addEventListener("scroll", scheduleSpy, { passive: true, capture: true });
  window.addEventListener("scroll", scheduleSpy, { passive: true });
  window.addEventListener("scrollend", markVisible);
  requestAnimationFrame(markVisible);
  }
  document.addEventListener("click", (event) => {
    const agent = event.target instanceof Element ? event.target.closest("[data-pick-agent]") : null;
    if (agent instanceof HTMLElement && agent.dataset.pickAgent && !document.getElementById("room-app")) {
      location.assign("/?id=" + encodeURIComponent(agent.dataset.pickAgent) + "#phong");
    }
  });
  document.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-copy]") : null;
    if (!(button instanceof HTMLElement)) return;
    const text = button.dataset.copy || "";
    navigator.clipboard.writeText(text).then(() => {
      button.classList.add("is-done");
      setTimeout(() => button.classList.remove("is-done"), 1400);
      window.poToast("Đã chép " + text + ". Dán vào hội thoại để agent lấy đúng mục này.", "ok");
    }, () => window.poToast("Trình duyệt chặn clipboard. Chép tay: " + text, "bad"));
  });
})();
`;

const KIND_LABEL: Record<RoomKind, string> = {
  classify: "Phân loại",
  specialist: "Chuyên môn",
  judge: "Kiểm tra",
  output: "Đầu ra",
  outside: "Ngoài phòng",
};

function renderBotList(): string {
  const labels = new Map(listBots().map((bot) => [bot.id, bot.label]));
  const kinds: RoomKind[] = ["classify", "specialist", "judge", "output", "outside"];
  const nodes = [...ROOM_NODES, ...OUTSIDE_NODES];
  return kinds.map((kind) => {
    const rows = nodes.filter((node) => node.kind === kind).map((node) => {
      const label = labels.get(node.id) ?? node.label;
      const inner = `<span class="bot-dot" aria-hidden="true"></span><span class="bot-name">${escapeText(label)}</span><span class="bot-state"></span>`;
      const row = `<button type="button" class="bot" data-bot="${escapeAttr(node.id)}" data-pick-agent="${escapeAttr(node.id)}" data-state="free" aria-pressed="false">${inner}</button>`;
      return `<li>${row}</li>`;
    }).join("");
    return rows === "" ? "" : `<li class="bot-group">${escapeText(KIND_LABEL[kind])}</li>${rows}`;
  }).join("");
}

export function escapeText(value: string): string {
  return value.replace(/[&<>]/g, (char) => (char === "&" ? "&amp;" : char === "<" ? "&lt;" : "&gt;"));
}

export function escapeAttr(value: string): string {
  return escapeText(value).replace(/"/g, "&quot;");
}

export function trashIcon(): string {
  return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export function refreshIcon(): string {
  return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v3h-3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

function menuIcon(): string {
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;
}

function chatIcon(): string {
  return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3.5h11a1 1 0 0 1 1 1V10a1 1 0 0 1-1 1H6.8L3.5 13.2V11h-1a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
}

function tokenIcon(): string {
  return `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2.2" y="2.2" width="11.6" height="11.6" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5 6.2h6M5 8.5h4.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`;
}

function roomIcon(): string {
  return `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.8" y="3" width="4.2" height="3.2" rx=".6" fill="none" stroke="currentColor" stroke-width="1.3"/><rect x="10" y="6.4" width="4.2" height="3.2" rx=".6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M6 4.6h2.2a2 2 0 0 1 2 2V8" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>`;
}

function docIcon(): string {
  return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.2h5.2L12.8 6v7.8H4V2.2Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M9.1 2.5V6H12.6M6 8.6h4M6 11h2.8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export function relayIcon(): string {
  return `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.8" y="2.6" width="12.4" height="10.8" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="m4.6 6.4 2 1.6-2 1.6M8.4 10h3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}
