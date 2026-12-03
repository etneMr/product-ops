import { foldMention, nameNeedles } from "./mention";
import { parsePrdDigest, type PrdRow } from "./prd-text";

const AGENTS = [
  {
    id: "find-bug",
    role: "Tìm log trong ngữ cảnh đã đưa.",
    writesPrd: false,
  },
  {
    id: "check-bug",
    role: "Đối chiếu bug với source đã đưa.",
    writesPrd: false,
  },
  {
    id: "summarize-report",
    role: "Tóm tắt hội thoại hoặc report.",
    writesPrd: false,
  },
  {
    id: "prd-digest",
    role: "Ghi bảng PRD dùng chung.",
    writesPrd: true,
  },
] as const;

export type AtlasProject = {
  id: string;
  name: string;
  path: string;
  areas: string[];
  remote: string;
  keywords: string[];
  graph: string[];
  graphNote: string;
  indexedAt: string;
};

export type AtlasData = {
  projects: AtlasProject[];
  sources: string[];
  rows: PrdRow[];
  catalogError?: string;
};

export function readAtlasProjects(value: unknown): { projects: AtlasProject[]; error?: string } {
  if (value === undefined) return { projects: [] };
  if (!isRecord(value) || !Array.isArray(value.projects)) {
    return { projects: [], error: "Kho dự án đã lưu không đọc được." };
  }
  const projects: AtlasProject[] = [];
  for (const item of value.projects) {
    if (!isRecord(item)) return { projects: [], error: "Kho dự án đã lưu không đọc được." };
    const id = asString(item.id);
    const name = asString(item.name);
    const projectPath = asString(item.path);
    if (id === undefined || name === undefined || projectPath === undefined) {
      return { projects: [], error: "Kho dự án đã lưu không đọc được." };
    }
    const keywords = asStrings(item.keywords);
    const areas = asStrings(item.areas);
    const graph = asStrings(item.graph);
    if (keywords === undefined || areas === undefined || graph === undefined) {
      return { projects: [], error: "Kho dự án đã lưu không đọc được." };
    }
    projects.push({
      id,
      name,
      path: projectPath,
      areas,
      remote: asString(item.remote) ?? "",
      keywords,
      graph,
      graphNote: asString(item.graphNote) ?? "",
      indexedAt: asString(item.indexedAt) ?? "",
    });
  }
  projects.sort((a, b) => a.name.localeCompare(b.name));
  return { projects };
}

export function renderAtlasPage(input: { data: AtlasData; playgroundBase: string }): string {
  const playgroundHref = `${input.playgroundBase}/playground`;
  const tokenHref = `${input.playgroundBase}/v1/channels/usage/board/tokens`;
  const mapHref = `${input.playgroundBase}/v1/channels/map/board/atlas`;
  const links = linkRows(input.data.rows, input.data.projects);
  const missingKeywords = input.data.projects.filter((project) => project.graphNote === "").length;
  const agents = AGENTS.map((agent) => {
    const count = agent.writesPrd ? input.data.rows.length : 0;
    return `<article class="agent ${agent.writesPrd ? "writes" : ""}">
      <header><span class="dot"></span><strong>${escapeText(agent.id)}</strong></header>
      <p>${escapeText(agent.role)}</p>
      <p class="count">${agent.writesPrd ? `${formatNum(count)} yêu cầu trong bảng` : "Không ghi bảng PRD"}</p>
    </article>`;
  }).join("");
  const prdGroups = groupRows(input.data.rows)
    .map((group, index) => {
      const rows = group.rows
        .map((row) => {
          const projects = links.get(row.id) ?? [];
          const text = `${row.id} ${row.requirement} ${row.source} ${row.status} ${row.note} ${projects.map((project) => project.name).join(" ")}`;
          const projectChips = projects
            .map(
              (project) =>
                `<button type="button" class="mention" data-mention="@${escapeAttr(project.name)}">@${escapeText(project.name)}</button>`,
            )
            .join("");
          return `<li data-text="${escapeAttr(text.toLowerCase())}">
            <div class="row-head">
              <button type="button" class="mention" data-mention="@${escapeAttr(row.id)}">@${escapeText(row.id)}</button>
              <span class="status ${statusClass(row.status)}">${escapeText(row.status || "chưa ghi")}</span>
              <button type="button" class="danger" data-remove="prd" data-id="${escapeAttr(row.id)}" data-label="${escapeAttr(row.id)}">Xóa</button>
            </div>
            <p>${escapeText(row.requirement)}</p>
            <div class="links">${projectChips}${row.link === "" ? "" : `<a href="${escapeAttr(row.link)}">Nguồn</a>`}</div>
          </li>`;
        })
        .join("");
      return `<details class="group" ${index === 0 ? "open" : ""}>
        <summary><strong>${escapeText(group.source || "Không ghi nguồn")}</strong><span>${formatNum(group.rows.length)}</span></summary>
        <ul>${rows}</ul>
      </details>`;
    })
    .join("");
  const projectCards = input.data.projects
    .map((project) => {
      const related = input.data.rows.filter((row) => (links.get(row.id) ?? []).some((item) => item.id === project.id));
      const shown = related.slice(0, 12);
      const more = related.length - shown.length;
      const keywordChips =
        project.graphNote !== ""
          ? ""
          : [
              `<span class="chip missing">Chưa analyze. Index để lấy cụm từ graph.</span>`,
              ...project.keywords.slice(0, 24).map((keyword) => `<span class="chip">${escapeText(keyword)}</span>`),
              project.keywords.length > 24 ? `<span class="chip">+${formatNum(project.keywords.length - 24)}</span>` : "",
            ].join("");
      const graphChips =
        project.graph.length === 0
          ? ""
          : project.graph
              .slice(0, 12)
              .map((label) => `<span class="chip graph">${escapeText(label)}</span>`)
              .join("") +
            (project.graph.length > 12 ? `<span class="chip graph">+${formatNum(project.graph.length - 12)}</span>` : "");
      const traits = [
        project.areas.length > 0 ? project.areas.join(" / ") : "Ở thư mục gốc của lần index",
        remoteHost(project.remote),
        project.graphNote,
        project.indexedAt === "" ? "" : `Index ${formatTime(project.indexedAt)}`,
      ].filter((trait) => trait !== "");
      const text = `${project.name} ${project.path} ${project.keywords.join(" ")} ${project.graph.join(" ")} ${traits.join(" ")} ${related.map((row) => row.id).join(" ")}`;
      return `<article class="project" data-text="${escapeAttr(text.toLowerCase())}">
        <header>
          <div>
            <h3><label class="pick"><input type="checkbox" data-pick value="${escapeAttr(project.id)}" /> ${escapeText(project.name)}</label></h3>
            <p class="path">${escapeText(project.path)}</p>
          </div>
          <button type="button" class="mention" data-mention="@${escapeAttr(project.name)}">Chép @</button>
          <button type="button" class="danger" data-remove="project" data-id="${escapeAttr(project.id)}" data-label="${escapeAttr(project.name)}">Xóa</button>
        </header>
        <p class="traits">${traits.map((trait) => `<span>${escapeText(trait)}</span>`).join("")}</p>
        ${keywordChips === "" ? "" : `<div class="chips">${keywordChips}</div>`}
        ${graphChips === "" ? "" : `<div class="chips">${graphChips}</div>`}
        <p class="related">${
          shown.length === 0
            ? "Chưa thấy yêu cầu PRD nhắc tên dự án này."
            : `PRD: ${shown.map((row) => `@${escapeText(row.id)}`).join(" ")}${more > 0 ? ` +${formatNum(more)}` : ""}`
        }</p>
      </article>`;
    })
    .join("");
  const keywordNote =
    missingKeywords > 0
      ? `<p class="note">${formatNum(missingKeywords)} dự án chưa analyze. Chọn các thẻ bên dưới, hoặc index toàn bộ. Mỗi repo có thể mất nhiều phút.</p>`
      : "";
  const catalogNote =
    input.data.catalogError !== undefined ? `<p class="note">${escapeText(input.data.catalogError)}</p>` : "";
  return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Bản đồ product-ops</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; display: flex; font: 14px/1.5 "Segoe UI", ui-sans-serif, system-ui, sans-serif; background: #0c0f13; color: #e8edf2; }
    .product-ops-nav { width: 232px; flex: none; height: 100vh; position: sticky; top: 0; padding: 22px 14px; background: #10141a; border-right: 1px solid rgba(255,255,255,.06); }
    .product-ops-nav .brand { display: flex; align-items: center; gap: 10px; margin: 0 8px 22px; font-weight: 650; }
    .product-ops-nav .mark, .hub .mark { width: 28px; height: 28px; border-radius: 8px; display: grid; place-items: center; background: #d7e4f5; color: #10141a; font-size: 12px; font-weight: 750; }
    .product-ops-nav .section { margin: 0 10px 8px; color: #7d8794; font-size: 11px; letter-spacing: .08em; text-transform: uppercase; }
    .product-ops-nav a { display: flex; align-items: center; gap: 10px; margin-top: 2px; padding: 9px 10px; border-radius: 10px; color: #c5ced6; text-decoration: none; }
    .product-ops-nav a svg { width: 16px; height: 16px; flex: none; }
    .product-ops-nav a:hover { background: rgba(255,255,255,.04); color: #fff; }
    .product-ops-nav a.active { background: #1c2430; color: #fff; }
    main { flex: 1; min-width: 0; padding: 28px 32px 48px; }
    h1 { font-size: 26px; line-height: 1.2; margin: 0; letter-spacing: -.03em; }
    h2 { margin: 28px 0 12px; font-size: 18px; letter-spacing: -.02em; }
    .lede, .note { max-width: 760px; color: #8b95a1; }
    .search { margin-top: 16px; width: min(420px, 100%); border: 1px solid rgba(255,255,255,.1); background: #141920; color: #e8edf2; border-radius: 999px; padding: 10px 14px; }
    .index-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 0 0 12px; }
    .index-bar button, .index-bar label { border: 1px solid rgba(255,255,255,.1); background: #171c23; color: #e8edf2; border-radius: 999px; padding: 8px 14px; font: inherit; cursor: pointer; }
    .index-bar button:disabled { opacity: 0.5; cursor: default; }
    .index-bar .status { color: #8b95a1; }
    .pick { display: inline-flex; gap: 8px; align-items: center; cursor: pointer; }
    .diagram { margin-top: 22px; padding: 22px; border: 1px solid rgba(255,255,255,.06); border-radius: 18px; background: radial-gradient(circle at top, #18202b, #141920 55%); }
    .hub { width: fit-content; margin: 0 auto; display: flex; gap: 10px; align-items: center; padding: 10px 14px; border-radius: 14px; background: #10141a; border: 1px solid rgba(255,255,255,.08); }
    .hub p, .agent p { margin: 2px 0 0; color: #8b95a1; }
    .stem { width: 1px; height: 22px; margin: 0 auto; background: rgba(255,255,255,.16); }
    .agents { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; }
    .agent { padding: 12px 14px; border-radius: 14px; background: #10141a; border: 1px solid rgba(255,255,255,.06); }
    .agent header { display: flex; align-items: center; gap: 8px; }
    .dot { width: 8px; height: 8px; border-radius: 99px; background: #6f7884; }
    .agent.writes { border-color: rgba(240, 215, 162, .45); }
    .agent.writes .dot { background: #f0d7a2; }
    .count { font-size: 12px; }
    .groups, .projects { display: grid; gap: 10px; }
    .projects { grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); }
    .group, .project { border: 1px solid rgba(255,255,255,.06); border-radius: 16px; background: #141920; }
    .group summary { cursor: pointer; display: flex; justify-content: space-between; gap: 12px; padding: 12px 14px; list-style: none; }
    .group summary::-webkit-details-marker { display: none; }
    .group summary span, .path, .traits, .related { color: #8b95a1; }
    .group ul { list-style: none; margin: 0; padding: 0 14px 12px; display: grid; gap: 10px; }
    .group li { padding-top: 10px; border-top: 1px solid rgba(255,255,255,.05); }
    .group li p, .project .related { margin: 6px 0; }
    .row-head, .project header, .links, .chips, .traits { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .project { padding: 14px; }
    .project h3 { margin: 0; font-size: 16px; }
    .project header { justify-content: space-between; align-items: flex-start; }
    .path { margin: 4px 0 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; word-break: break-all; }
    .mention, .links a { border: 0; border-radius: 999px; padding: 4px 8px; background: #1c3044; color: #d7e4f5; font: inherit; cursor: pointer; text-decoration: none; }
    .mention.copied { background: #173026; color: #b7e4c7; }
    .danger { border: 0; border-radius: 999px; padding: 4px 8px; background: #3a2424; color: #f0c2c2; font: inherit; cursor: pointer; }
    .danger:disabled { opacity: 0.6; cursor: default; }
    .status, .chip { border-radius: 999px; padding: 2px 8px; background: #222833; color: #c5ced6; font-size: 12px; }
    .status.todo { background: #3a2424; color: #f0c2c2; }
    .status.part { background: #332915; color: #f0d7a2; }
    .status.done { background: #173026; color: #b7e4c7; }
    .chip.missing { background: #332915; color: #f0d7a2; }
    .chip.graph { background: #1c3044; color: #d7e4f5; }
    [hidden] { display: none !important; }
    @media (max-width: 980px) { body { display: block; } .product-ops-nav { width: auto; height: auto; position: static; } }
  </style>
</head>
<body>
  <aside class="product-ops-nav">
    <div class="brand"><span class="mark">po</span><span>product-ops</span></div>
    <div class="section">Điều hướng</div>
    <a href="${escapeAttr(playgroundHref)}">${chatIcon()}Hội thoại</a>
    <a href="${escapeAttr(tokenHref)}">${tokenIcon()}Token</a>
    <a class="active" href="${escapeAttr(mapHref)}">${mapIcon()}Bản đồ</a>
  </aside>
  <main>
    <h1>Bản đồ mô hình</h1>
    <p class="lede">Bốn agent, bảng PRD mà prd-digest đã ghi, và các checkout đã index. Bấm Chép @ rồi dán vào chat: agent lấy đúng mục đó, không liệt kê cả kho.</p>
    <input class="search" id="q" type="search" placeholder="Lọc dự án, từ khóa, hoặc yêu cầu" />
    ${catalogNote}
    ${keywordNote}
    <section class="diagram" aria-label="Mô hình agent">
      <div class="hub"><span class="mark">po</span><div><strong>product-ops</strong><p>Cửa ngõ. Giao một agent con.</p></div></div>
      <div class="stem"></div>
      <div class="agents">${agents}</div>
    </section>
    <h2>PRD đã tổng hợp</h2>
    <p class="lede">${formatNum(input.data.rows.length)} yêu cầu từ ${formatNum(input.data.sources.length)} nguồn. Chỉ prd-digest ghi bảng này.</p>
    <div class="groups">${prdGroups || `<p class="note">Chưa có bảng PRD.</p>`}</div>
    <h2>Dự án đã index</h2>
    <p class="lede">${formatNum(input.data.projects.length)} thư mục repo. Index chạy GitNexus analyze và lấy từ khóa từ cụm code. Graph nằm ngoài thư mục repo. Chip xanh là cụm đó.</p>
    <div class="index-bar">
      <label><input type="checkbox" id="pick-visible" /> Chọn đang hiện</label>
      <button type="button" id="index-selected" disabled>Index đã chọn</button>
      <button type="button" id="index-all">Index toàn bộ</button>
      <span class="status" id="index-status"></span>
    </div>
    <div class="projects">${projectCards || `<p class="note">Chưa index dự án nào.</p>`}</div>
  </main>
  <script>
    document.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const link = target?.closest(".product-ops-nav a");
      if (link) {
        event.preventDefault();
        if (link.href !== location.href) location.assign(link.href);
        return;
      }
      const remove = target?.closest("[data-remove]");
      if (remove instanceof HTMLButtonElement) {
        event.preventDefault();
        const kind = remove.dataset.remove || "";
        const id = remove.dataset.id || "";
        const label = remove.dataset.label || id;
        const message = kind === "project"
          ? "Xóa " + label + " khỏi chỉ mục? Checkout trên máy vẫn còn."
          : "Xóa @" + label + " khỏi bảng PRD đã lưu?";
        if (!window.confirm(message)) return;
        remove.disabled = true;
        fetch(${JSON.stringify(`${input.playgroundBase}/v1/channels/map`)} + "/remove/" + kind, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id }),
        }).then(async (response) => {
          const payload = await response.json().catch(() => null);
          if (!response.ok) throw new Error(payload && payload.error ? payload.error : "Không xóa được.");
          location.reload();
        }).catch((error) => {
          remove.disabled = false;
          window.alert(error instanceof Error ? error.message : "Không xóa được.");
        });
        return;
      }
      const button = target?.closest("[data-mention]");
      if (!button || !(button instanceof HTMLButtonElement)) return;
      const mention = button.dataset.mention || "";
      navigator.clipboard.writeText(mention).then(() => {
        button.classList.add("copied");
        window.setTimeout(() => button.classList.remove("copied"), 1200);
      });
    }, true);
    document.querySelector("#q")?.addEventListener("input", (event) => {
      const q = event.target instanceof HTMLInputElement ? event.target.value.trim().toLowerCase() : "";
      for (const node of document.querySelectorAll("[data-text]")) {
        const text = node instanceof HTMLElement ? node.dataset.text || "" : "";
        if (node instanceof HTMLElement) node.hidden = q !== "" && !text.includes(q);
      }
      for (const group of document.querySelectorAll("details.group")) {
        const visible = [...group.querySelectorAll("[data-text]")].some((node) => node instanceof HTMLElement && !node.hidden);
        if (group instanceof HTMLElement) group.hidden = q !== "" && !visible;
      }
      syncIndexButton();
    });
    const mapApi = ${JSON.stringify(`${input.playgroundBase}/v1/channels/map`)};
    const selectedButton = document.querySelector("#index-selected");
    const allButton = document.querySelector("#index-all");
    const status = document.querySelector("#index-status");
    const pickVisible = document.querySelector("#pick-visible");
    const picks = () => [...document.querySelectorAll("[data-pick]")].filter((node) => node instanceof HTMLInputElement);
    const visiblePicks = () => picks().filter((node) => node.closest("[data-text]") instanceof HTMLElement && !node.closest("[data-text]")?.hidden);
    function syncIndexButton() {
      const count = picks().filter((node) => node.checked).length;
      if (selectedButton instanceof HTMLButtonElement) selectedButton.disabled = count === 0;
      if (selectedButton instanceof HTMLButtonElement) selectedButton.textContent = count === 0 ? "Index đã chọn" : "Index đã chọn (" + count + ")";
    }
    document.addEventListener("change", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement)) return;
      if (target === pickVisible) {
        for (const node of visiblePicks()) node.checked = target.checked;
      }
      if (target.dataset.pick !== undefined || target === pickVisible) syncIndexButton();
    });
    async function runIndex(ids) {
      if (!(status instanceof HTMLElement) || ids.length === 0) return;
      if (selectedButton instanceof HTMLButtonElement) selectedButton.disabled = true;
      if (allButton instanceof HTMLButtonElement) allButton.disabled = true;
      let indexed = 0;
      let graphed = 0;
      let missing = 0;
      const failed = [];
      for (let i = 0; i < ids.length; i += 1) {
        status.textContent = "Đang analyze " + (i + 1) + "/" + ids.length + ". Có thể mất nhiều phút.";
        try {
          const response = await fetch(mapApi + "/index", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ids: [ids[i]] }),
          });
          const payload = await response.json().catch(() => null);
          if (!response.ok) throw new Error(payload && payload.error ? payload.error : "Không index được.");
          indexed += payload && payload.indexed ? payload.indexed : 0;
          graphed += payload && payload.graphed ? payload.graphed : 0;
          missing += payload && Array.isArray(payload.missing) ? payload.missing.length : 0;
          if (payload && Array.isArray(payload.failed)) failed.push(...payload.failed);
        } catch (error) {
          failed.push(error instanceof Error ? error.message : "Không index được.");
        }
      }
      const failNote = failed.length > 0 ? " Lỗi " + failed.length + ": " + failed[0] : "";
      status.textContent = "Đã analyze " + indexed + ". Có cụm " + graphed + (missing > 0 ? ". Không thấy " + missing + " thư mục." : ".") + failNote;
      if (indexed > 0) window.setTimeout(() => location.reload(), 1200);
      else {
        syncIndexButton();
        if (allButton instanceof HTMLButtonElement) allButton.disabled = false;
      }
    }
    selectedButton?.addEventListener("click", () => {
      const ids = picks().filter((node) => node.checked).map((node) => node.value);
      if (ids.length === 0) return;
      runIndex(ids);
    });
    allButton?.addEventListener("click", () => {
      runIndex(picks().map((node) => node.value));
    });
  </script>
</body>
</html>`;
}

function linkRows(rows: readonly PrdRow[], projects: readonly AtlasProject[]): Map<string, AtlasProject[]> {
  const links = new Map<string, AtlasProject[]>();
  for (const row of rows) {
    const hay = foldMention(`${row.requirement} ${row.source} ${row.note}`);
    const matched = projects.filter((project) => nameNeedles(project.name).some((needle) => hay.includes(needle)));
    links.set(row.id, matched);
  }
  return links;
}

function groupRows(rows: readonly PrdRow[]): { source: string; rows: PrdRow[] }[] {
  const groups: { source: string; rows: PrdRow[] }[] = [];
  for (const row of rows) {
    const current = groups[groups.length - 1];
    if (current !== undefined && current.source === row.source) {
      current.rows.push(row);
      continue;
    }
    groups.push({ source: row.source, rows: [row] });
  }
  return groups;
}

function remoteHost(remote: string): string {
  const at = remote.indexOf("@");
  const colon = remote.indexOf(":");
  if (at >= 0 && colon > at && !remote.includes("://")) return remote.slice(at + 1, colon);
  try {
    return new URL(remote).host;
  } catch {
    return "";
  }
}

function statusClass(status: string): string {
  if (status === "chưa làm") return "todo";
  if (status === "một phần") return "part";
  if (status === "") return "open";
  return "done";
}

function formatNum(value: number): string {
  return value.toLocaleString("vi-VN");
}

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("vi-VN", { dateStyle: "short", timeStyle: "short" }).format(date);
}

function chatIcon(): string {
  return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3.5h11a1 1 0 0 1 1 1V10a1 1 0 0 1-1 1H6.8L3.5 13.2V11h-1a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
}

function tokenIcon(): string {
  return `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2.2" y="2.2" width="11.6" height="11.6" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5 6.2h6M5 8.5h4.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`;
}

function mapIcon(): string {
  return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3.5 6 2.2l4 1.6 3.5-1.3v10.1L10 14l-4-1.6-3.5 1.3V3.5Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M6 2.2v10.2M10 3.8v10.2" stroke="currentColor" stroke-width="1.4"/></svg>`;
}

function escapeText(value: string): string {
  return value.replace(/[&<>]/g, (char) => (char === "&" ? "&amp;" : char === "<" ? "&lt;" : "&gt;"));
}

function escapeAttr(value: string): string {
  return escapeText(value).replace(/"/g, "&quot;");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asStrings(value: unknown): string[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) return undefined;
  return value.filter((item): item is string => typeof item === "string");
}
