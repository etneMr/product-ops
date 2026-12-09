import { foldMention, nameNeedles } from "./mention";
import { prdPageIndexPath } from "./prd-store";
import { prdDocuments, prdItemPath, type PrdRow } from "./prd-text";
import { prdFileHref } from "./prd-view";
import { escapeAttr, escapeText, renderShell, trashIcon, type BoardPart } from "./ui-shell";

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
  savedPaths: string[];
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
  const part = renderAtlasPart(input);
  return renderShell({
    base: input.playgroundBase,
    title: "Bản đồ",
    description: "Agent con, bảng PRD đã tổng hợp và các repo đã index của product-ops.",
    body: part.body,
    css: part.css,
    script: part.script,
  });
}

export function renderAtlasPart(input: { data: AtlasData; playgroundBase: string }): BoardPart {
  const base = input.playgroundBase;
  const home = `${base}/v1/channels/map/board/home`;
  const playgroundHref = `${home}#hoi-thoai`;
  const prdHref = `${home}#prd-files`;
  const mapApi = `${base}/v1/channels/map`;
  const saved = new Set(input.data.savedPaths);
  const links = linkRows(input.data.rows, input.data.projects);
  const missingKeywords = input.data.projects.filter((project) => project.graphNote === "").length;
  const agents = AGENTS.map(
    (agent) => `<li class="agent${agent.writesPrd ? " writes" : ""}">
      <strong>${escapeText(agent.id)}</strong>
      <p>${escapeText(agent.role)}</p>
      <span class="agent-meta">${agent.writesPrd ? `Ghi ${formatNum(input.data.rows.length)} yêu cầu` : "Chỉ đọc"}</span>
    </li>`,
  ).join("");
  const prdGroups = prdDocuments(input.data.rows)
    .map((group, index) => {
      const sections = group.sections
        .map((section) => {
          const rows = section.rows
            .map((row) => {
              const projects = links.get(row.id) ?? [];
              const text = `${row.id} ${row.section} ${row.requirement} ${row.source} ${row.status} ${row.note} ${projects.map((project) => project.name).join(" ")}`;
              const projectTags = projects
                .map((project) => `<button type="button" class="tag" data-copy="@${escapeAttr(project.name)}">@${escapeText(project.name)}</button>`)
                .join("");
              const fileLinks = `${savedFileLinks(prdHref, saved, row)}${row.link === "" ? "" : `<a class="tag" href="${escapeAttr(row.link)}">Nguồn</a>`}`;
              return `<li class="req" data-text="${escapeAttr(text.toLowerCase())}">
                <div class="req-id">
                  <button type="button" class="tag tag--mention" data-copy="@${escapeAttr(row.id)}" aria-label="Chép @${escapeAttr(row.id)}">@${escapeText(row.id)}</button>
                  <span class="pill ${statusClass(row.status)}">${escapeText(row.status || "chưa ghi")}</span>
                </div>
                <p class="req-text">${escapeText(row.requirement)}</p>
                <div class="req-links">${projectTags}${fileLinks}</div>
                <button type="button" class="icon-btn req-del" data-remove="prd" data-id="${escapeAttr(row.id)}" data-label="${escapeAttr(row.id)}" aria-label="Xóa yêu cầu ${escapeAttr(row.id)}">${trashIcon()}</button>
              </li>`;
            })
            .join("");
          return `<h3>${escapeText(section.section)}</h3><ul class="reqs">${rows}</ul>`;
        })
        .join("");
      const sourceName = group.source || "Không ghi nguồn";
      const sourceId = group.source === "" ? "__none__" : group.source;
      const count = group.sections.reduce((sum, section) => sum + section.rows.length, 0);
      return `<details class="doc"${index === 0 ? " open" : ""}>
        <summary>
          <span class="chev" aria-hidden="true"></span>
          <strong>${escapeText(sourceName)}</strong>
          <span class="chip">${formatNum(count)} yêu cầu</span>
          <button type="button" class="icon-btn" data-remove="prd-doc" data-id="${escapeAttr(sourceId)}" data-label="${escapeAttr(sourceName)}" aria-label="Xóa tài liệu ${escapeAttr(sourceName)}">${trashIcon()}</button>
        </summary>
        <div class="doc-body">${sections}</div>
      </details>`;
    })
    .join("");
  const projectCards = input.data.projects
    .map((project) => {
      const related = input.data.rows.filter((row) => (links.get(row.id) ?? []).some((item) => item.id === project.id));
      const shown = related.slice(0, 8);
      const more = related.length - shown.length;
      const keywordChips =
        project.graphNote !== ""
          ? ""
          : [
              `<span class="chip chip--warn">Chưa analyze</span>`,
              ...project.keywords.slice(0, 16).map((keyword) => `<span class="chip">${escapeText(keyword)}</span>`),
              project.keywords.length > 16 ? `<span class="chip">+${formatNum(project.keywords.length - 16)}</span>` : "",
            ].join("");
      const graphChips =
        project.graph.length === 0
          ? ""
          : project.graph
              .slice(0, 10)
              .map((label) => `<span class="chip chip--accent">${escapeText(label)}</span>`)
              .join("") + (project.graph.length > 10 ? `<span class="chip chip--accent">+${formatNum(project.graph.length - 10)}</span>` : "");
      const traits = [
        project.areas.length > 0 ? project.areas.join(" / ") : "",
        remoteHost(project.remote),
        project.indexedAt === "" ? "Chưa index" : `Index ${formatTime(project.indexedAt)}`,
      ].filter((trait) => trait !== "");
      const text = `${project.name} ${project.path} ${project.keywords.join(" ")} ${project.graph.join(" ")} ${traits.join(" ")} ${related.map((row) => row.id).join(" ")}`;
      const relatedTags =
        shown.length === 0
          ? `<p class="muted-line">Chưa có yêu cầu PRD nhắc tới repo này.</p>`
          : `<div class="tags">${shown.map((row) => `<button type="button" class="tag" data-copy="@${escapeAttr(row.id)}">@${escapeText(row.id)}</button>`).join("")}${more > 0 ? `<span class="chip">+${formatNum(more)}</span>` : ""}</div>`;
      return `<article class="repo panel" data-text="${escapeAttr(text.toLowerCase())}">
        <header class="repo-head">
          <label class="check repo-name"><input type="checkbox" data-pick value="${escapeAttr(project.id)}" /><span>${escapeText(project.name)}</span></label>
          <div class="repo-actions">
            <button type="button" class="btn btn--sm" data-copy="@${escapeAttr(project.name)}">Chép @</button>
            <button type="button" class="icon-btn" data-remove="project" data-id="${escapeAttr(project.id)}" data-label="${escapeAttr(project.name)}" aria-label="Xóa ${escapeAttr(project.name)} khỏi chỉ mục">${trashIcon()}</button>
          </div>
        </header>
        <p class="repo-path mono">${escapeText(project.path)}</p>
        <p class="repo-traits">${traits.map((trait) => `<span>${escapeText(trait)}</span>`).join("")}</p>
        ${graphChips === "" ? "" : `<div class="tags">${graphChips}</div>`}
        ${keywordChips === "" ? "" : `<div class="tags">${keywordChips}</div>`}
        <div class="repo-prd"><span class="repo-label">PRD liên quan</span>${relatedTags}</div>
      </article>`;
    })
    .join("");
  const notes = [
    input.data.catalogError === undefined ? "" : `<p class="note">${escapeText(input.data.catalogError)}</p>`,
    missingKeywords > 0
      ? `<p class="note">${formatNum(missingKeywords)} repo chưa analyze. Chọn repo rồi bấm Index, mỗi repo có thể mất vài phút.</p>`
      : "",
  ].join("");
  const body = `<div class="wrap">
    <header class="page-head">
      <div>
        <h2>Bản đồ agent, PRD và repo</h2>
        <p class="lede">Chép @mã của một yêu cầu hay một repo, rồi dán vào hội thoại. Agent chỉ đọc đúng mục đó.</p>
      </div>
      <div class="actions"><a class="btn btn--primary" href="${escapeAttr(playgroundHref)}">Mở hội thoại</a></div>
    </header>
    <dl class="stats">
      <div class="stat"><dt>Agent con</dt><dd>${formatNum(AGENTS.length)}</dd></div>
      <div class="stat"><dt>Yêu cầu PRD</dt><dd>${formatNum(input.data.rows.length)}</dd></div>
      <div class="stat"><dt>Nguồn PRD</dt><dd>${formatNum(input.data.sources.length)}</dd></div>
      <div class="stat"><dt>Repo đã index</dt><dd>${formatNum(input.data.projects.length)}</dd></div>
    </dl>
    ${notes}
    <div class="filter-bar">
      <div class="field">
        <label for="q">Lọc yêu cầu và repo</label>
        <input class="input" id="q" type="search" placeholder="Tên repo, mã yêu cầu, từ khóa" autocomplete="off" />
      </div>
      <nav class="jump" aria-label="Trên trang này">
        <a href="#agents">Agent</a><a href="#prd">PRD</a><a href="#repos">Repo</a>
      </nav>
    </div>
    <section class="block" id="agents" aria-labelledby="agents-h">
      <div class="block-head"><h2 id="agents-h">Agent con</h2><p>product-ops nhận tin rồi giao cho đúng một agent con.</p></div>
      <div class="flow panel">
        <div class="hub"><span class="mark" aria-hidden="true">po</span><div><strong>product-ops</strong><p>Đọc yêu cầu, chọn agent con.</p></div></div>
        <ul class="agents">${agents}</ul>
      </div>
    </section>
    <section class="block" id="prd" aria-labelledby="prd-h">
      <div class="block-head">
        <div><h2 id="prd-h">Yêu cầu PRD</h2><p>${formatNum(input.data.rows.length)} yêu cầu, ${formatNum(input.data.savedPaths.length)} file markdown đã lưu.</p></div>
        <a class="btn btn--sm" href="${escapeAttr(prdHref)}">Đọc file PRD</a>
      </div>
      <div class="docs">${prdGroups || `<p class="empty">Chưa có bảng PRD. Gửi link PRD trong hội thoại để prd-digest ghi bảng.</p>`}</div>
      <p class="empty" id="prd-none" hidden>Không có yêu cầu nào khớp bộ lọc.</p>
    </section>
    <section class="block" id="repos" aria-labelledby="repos-h">
      <div class="block-head"><div><h2 id="repos-h">Repo đã index</h2><p>Index chạy GitNexus analyze và lấy cụm chức năng từ code.</p></div></div>
      <div class="index-bar panel">
        <label class="check"><input type="checkbox" id="pick-visible" /> Chọn các repo đang hiện</label>
        <div class="actions">
          <button type="button" class="btn btn--primary" id="index-selected" disabled>Index repo đã chọn</button>
          <button type="button" class="btn" id="index-all">Index toàn bộ</button>
        </div>
        <p class="index-status" id="index-status" role="status" aria-live="polite"></p>
      </div>
      <div class="repos">${projectCards || `<p class="empty">Chưa index repo nào. Nhờ agent trong hội thoại thêm checkout vào chỉ mục.</p>`}</div>
      <p class="empty" id="repo-none" hidden>Không có repo nào khớp bộ lọc.</p>
    </section>
  </div>`;
  return { body, css: ATLAS_CSS, script: atlasScript(mapApi) };
}

const ATLAS_CSS = `
.filter-bar { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 12px 24px; margin-top: 32px; }
.filter-bar .field { flex: 1 1 320px; max-width: 480px; }
.jump { display: flex; gap: 4px; }
.jump a { display: inline-flex; align-items: center; min-height: 44px; padding: 0 14px; border-radius: var(--r-md); color: var(--ink-2); text-decoration: none; font-weight: 500; transition: background-color 150ms var(--ease), color 150ms var(--ease); }
.jump a:hover { background: var(--surface); color: var(--ink); }
.block { scroll-margin-top: 72px; }
.flow { padding: 20px; display: grid; grid-template-columns: minmax(220px, 280px) 1fr; gap: 20px; align-items: center; }
.hub { display: flex; gap: 12px; align-items: center; padding: 16px; border-radius: var(--r-lg); background: var(--tint-mint); border: 1px solid var(--line-2); position: relative; }
.hub p, .agent p { margin: 2px 0 0; color: var(--muted); font-size: 14px; }
.agents { list-style: none; margin: 0; padding: 0 0 0 20px; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; border-left: 1px solid var(--line-2); }
.agent { padding: 14px 16px; border-radius: var(--r-lg); background: #fff; border: 1px solid var(--line); }
.agent strong { font-family: var(--font-mono); font-size: 14px; font-weight: 500; }
.agent-meta { display: inline-block; margin-top: 8px; font-size: 12.5px; color: var(--muted); }
.agent.writes { border-color: #b7cbff; background: var(--tint-sky); }
.agent.writes .agent-meta { color: var(--accent); }
.docs { display: grid; gap: 10px; }
.doc { border: 1px solid var(--line); border-radius: var(--r-lg); background: var(--surface); }
.doc summary { display: flex; align-items: center; gap: 12px; min-height: 56px; padding: 6px 10px 6px 16px; cursor: pointer; list-style: none; border-radius: var(--r-lg); }
.doc summary::-webkit-details-marker { display: none; }
.doc summary strong { flex: 1; min-width: 0; font-weight: 500; overflow-wrap: anywhere; }
.doc summary:hover { background: #f7f9fc; }
.chev { width: 8px; height: 8px; border-right: 1.5px solid var(--muted); border-bottom: 1.5px solid var(--muted); transform: rotate(-45deg); transition: transform 150ms var(--ease); flex: none; }
.doc[open] .chev { transform: rotate(45deg); }
.doc-body { padding: 0 16px 8px; border-top: 1px solid var(--line); }
.doc-body h3 { margin: 18px 0 4px; font-size: 13px; font-weight: 500; color: var(--muted); }
.reqs { list-style: none; margin: 0; padding: 0; }
.req { display: grid; grid-template-columns: 200px minmax(0, 1fr) auto; grid-template-areas: "id text del" "id links del"; gap: 6px 16px; padding: 14px 0; border-bottom: 1px solid var(--line); }
.reqs .req:last-child { border-bottom: 0; }
.req-id { grid-area: id; display: flex; flex-direction: column; align-items: flex-start; gap: 6px; }
.req-text { grid-area: text; margin: 0; line-height: 1.6; }
.req-links { grid-area: links; display: flex; flex-wrap: wrap; gap: 6px; }
.req-links:empty { display: none; }
.req-del { grid-area: del; }
.index-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; padding: 10px 16px; margin-bottom: 14px; }
.index-status { flex-basis: 100%; margin: 0; color: var(--muted); font-size: 14px; }
.index-status:empty { display: none; }
.repos { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 360px), 1fr)); gap: 12px; align-items: start; }
.repo { padding: 16px 18px; display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.repo-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.repo-name { min-height: 36px; color: var(--ink); font-size: 16px; font-weight: 500; min-width: 0; }
.repo-name span { overflow-wrap: anywhere; }
.repo-actions { display: flex; gap: 4px; align-items: center; flex: none; }
.repo-path { margin: 0; color: var(--muted); font-size: 12.5px; overflow-wrap: anywhere; }
.repo-traits { margin: 0; display: flex; flex-wrap: wrap; gap: 4px 0; color: var(--muted); font-size: 13px; }
.repo-traits span + span::before { content: "·"; margin: 0 8px; }
.tags { display: flex; flex-wrap: wrap; gap: 6px; }
.repo-prd { padding-top: 10px; border-top: 1px solid var(--line); display: grid; gap: 8px; }
.repo-label { color: var(--muted); font-size: 12.5px; font-weight: 500; }
.muted-line { margin: 0; color: var(--muted); font-size: 14px; }
@media (min-width: 1024px) {
  .filter-bar { position: sticky; top: 0; z-index: 10; margin-left: calc(-1 * var(--gutter)); margin-right: calc(-1 * var(--gutter)); padding: 12px var(--gutter); background: rgba(255,255,255,.94); backdrop-filter: blur(10px); border-bottom: 1px solid var(--line); }
}
@media (max-width: 1023px) {
  .flow { grid-template-columns: 1fr; }
  .agents { padding: 16px 0 0; border-left: 0; border-top: 1px solid var(--line-2); }
}
@media (max-width: 640px) {
  .agents { grid-template-columns: 1fr; }
  .req { grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "id del" "text text" "links links"; }
  .req-id { flex-direction: row; align-items: center; flex-wrap: wrap; }
  .jump { width: 100%; }
  .jump a { flex: 1; justify-content: center; background: var(--surface); }
}
`;

function atlasScript(mapApi: string): string {
  return `
(() => {
  const mapApi = ${JSON.stringify(mapApi)};
  const toast = (message, tone) => window.poToast(message, tone);
  document.addEventListener("click", (event) => {
    const remove = event.target instanceof Element ? event.target.closest("[data-remove]") : null;
    if (!(remove instanceof HTMLButtonElement)) return;
    event.preventDefault();
    event.stopPropagation();
    const kind = remove.dataset.remove || "";
    const id = remove.dataset.id || "";
    const label = remove.dataset.label || id;
    const message = kind === "project"
      ? "Xóa " + label + " khỏi chỉ mục? Checkout trên máy vẫn giữ nguyên."
      : kind === "prd-doc"
        ? "Xóa tài liệu «" + label + "» cùng mọi yêu cầu và nguyên văn đã lưu?"
        : "Xóa yêu cầu " + label + " khỏi bảng PRD?";
    if (!window.confirm(message)) return;
    remove.disabled = true;
    fetch(mapApi + "/remove/" + kind, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id }),
    }).then(async (response) => {
      const payload = await response.json().catch(() => null);
      if (!response.ok) throw new Error(payload && payload.error ? payload.error : "Không xóa được.");
      toast("Đã xóa " + label + ".", "ok");
      setTimeout(() => location.reload(), 600);
    }).catch((error) => {
      remove.disabled = false;
      toast(error instanceof Error ? error.message : "Không xóa được.", "bad");
    });
  }, true);

  const prdNone = document.getElementById("prd-none");
  const repoNone = document.getElementById("repo-none");
  document.getElementById("q")?.addEventListener("input", (event) => {
    const q = event.target instanceof HTMLInputElement ? event.target.value.trim().toLowerCase() : "";
    for (const node of document.querySelectorAll("[data-text]")) {
      if (node instanceof HTMLElement) node.hidden = q !== "" && !(node.dataset.text || "").includes(q);
    }
    let docs = 0;
    for (const doc of document.querySelectorAll("details.doc")) {
      const visible = [...doc.querySelectorAll("[data-text]")].some((node) => node instanceof HTMLElement && !node.hidden);
      if (doc instanceof HTMLDetailsElement) {
        doc.hidden = q !== "" && !visible;
        if (q !== "" && visible) doc.open = true;
        if (!doc.hidden) docs += 1;
      }
    }
    const repos = [...document.querySelectorAll(".repo")].filter((node) => node instanceof HTMLElement && !node.hidden).length;
    if (prdNone) prdNone.hidden = !(q !== "" && docs === 0 && document.querySelector("details.doc"));
    if (repoNone) repoNone.hidden = !(q !== "" && repos === 0 && document.querySelector(".repo"));
    syncIndexButton();
  });

  const selectedButton = document.getElementById("index-selected");
  const allButton = document.getElementById("index-all");
  const status = document.getElementById("index-status");
  const pickVisible = document.getElementById("pick-visible");
  const picks = () => [...document.querySelectorAll("[data-pick]")].filter((node) => node instanceof HTMLInputElement);
  const visiblePicks = () => picks().filter((node) => !node.closest(".repo")?.hidden);
  function syncIndexButton() {
    const count = picks().filter((node) => node.checked).length;
    if (selectedButton instanceof HTMLButtonElement) {
      selectedButton.disabled = count === 0;
      selectedButton.textContent = count === 0 ? "Index repo đã chọn" : "Index " + count + " repo đã chọn";
    }
  }
  document.addEventListener("change", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (target === pickVisible) for (const node of visiblePicks()) node.checked = target.checked;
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
      status.textContent = "Đang analyze " + (i + 1) + "/" + ids.length + ". Mỗi repo có thể mất vài phút.";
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
    status.textContent = "Đã analyze " + indexed + " repo, " + graphed + " repo có cụm chức năng" + (missing > 0 ? ", " + missing + " thư mục không còn." : ".") + failNote;
    if (indexed > 0) setTimeout(() => location.reload(), 1200);
    else {
      syncIndexButton();
      if (allButton instanceof HTMLButtonElement) allButton.disabled = false;
    }
  }
  selectedButton?.addEventListener("click", () => runIndex(picks().filter((node) => node.checked).map((node) => node.value)));
  allButton?.addEventListener("click", () => {
    if (window.confirm("Index toàn bộ " + picks().length + " repo? Có thể mất nhiều phút.")) runIndex(picks().map((node) => node.value));
  });
})();
`;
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
  if (status === "chưa làm") return "bad";
  if (status === "một phần") return "warn";
  if (status === "") return "";
  return "ok";
}

function formatNum(value: number): string {
  return value.toLocaleString("vi-VN");
}

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("vi-VN", { dateStyle: "short", timeStyle: "short" }).format(date);
}

function savedFileLinks(prdHref: string, saved: ReadonlySet<string>, row: PrdRow): string {
  const itemPath = prdItemPath(row.id);
  const file = itemPath !== undefined && saved.has(itemPath) ? fileTag(prdHref, itemPath, "File") : "";
  const langs = row.passages
    .filter((passage) => passage.path !== "" && saved.has(passage.path))
    .map((passage) => fileTag(prdHref, passage.path, passage.lang))
    .join("");
  const pagePath = row.link === "" ? undefined : prdPageIndexPath(row.link);
  const page = pagePath !== undefined && saved.has(pagePath) ? fileTag(prdHref, pagePath, "Trang") : "";
  return `${file}${langs}${page}`;
}

function fileTag(prdHref: string, path: string, label: string): string {
  return `<a class="tag" href="${escapeAttr(prdFileHref(prdHref, path))}">${escapeText(label)}</a>`;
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
