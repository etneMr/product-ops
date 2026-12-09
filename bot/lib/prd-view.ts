import { parsePrdSource, type SavedPrdFile } from "./prd-store";
import { escapeAttr, escapeText, renderShell, trashIcon, type BoardPart } from "./ui-shell";

export function renderPrdFilesPage(input: {
  playgroundBase: string;
  files: SavedPrdFile[];
  selected?: SavedPrdFile;
  markdown: string;
  unknown: boolean;
}): string {
  const part = renderPrdPart(input);
  return renderShell({
    base: input.playgroundBase,
    title: "File PRD",
    description: "Đọc các file markdown PRD mà prd-digest đã lưu.",
    body: part.body,
    css: part.css,
    script: part.script,
  });
}

export function renderPrdPart(input: {
  playgroundBase: string;
  files: SavedPrdFile[];
  selected?: SavedPrdFile;
  markdown: string;
  unknown: boolean;
}): BoardPart {
  const base = input.playgroundBase;
  const prdHref = `${base}/v1/channels/map/board/home#prd-files`;
  const groups = [
    { title: "Mục lục", kinds: ["index"] },
    { title: "Thay đổi", kinds: ["change"] },
    { title: "Theo mục", kinds: ["section"] },
    { title: "Từng yêu cầu", kinds: ["item"] },
    { title: "Trang đã đọc", kinds: ["page"] },
  ] as const;
  const fileList = groups
    .map((group) => {
      const files = input.files.filter((file) => (group.kinds as readonly string[]).includes(file.kind));
      if (files.length === 0) return "";
      const links = files
        .map((file) => {
          const current = file.path === input.selected?.path ? ' aria-current="page"' : "";
          return `<li data-text="${escapeAttr(file.label.toLowerCase())}"><a href="${escapeAttr(prdFileHref(prdHref, file.path))}"${current}>${escapeText(file.label)}</a></li>`;
        })
        .join("");
      return `<section class="file-group" aria-label="${escapeAttr(group.title)}"><p class="group-label">${escapeText(group.title)} <span>${formatNum(files.length)}</span></p><ul>${links}</ul></section>`;
    })
    .join("");
  const unknown = input.unknown
    ? `<p class="note">Không thấy file đã chọn.${input.selected === undefined ? "" : " Đang mở file đầu tiên."}</p>`
    : "";
  const document =
    input.selected === undefined
      ? `<p class="empty">Chưa có file markdown nào. Khi prd-digest ghi PRD, mục lục, thay đổi và từng yêu cầu sẽ hiện ở đây.</p>`
      : renderDocument(input.selected, input.markdown);
  const currentLabel = input.selected?.label ?? "Chưa chọn file";
  const body = `<div class="wrap">
    <header class="page-head">
      <div>
        <h2>File PRD đã lưu</h2>
        <p class="lede">${formatNum(input.files.length)} file markdown do prd-digest ghi: mục lục, thay đổi, từng yêu cầu theo ngôn ngữ và trang đã đọc.</p>
      </div>
    </header>
    ${unknown}
    <div class="reader">
      <details class="files" open>
        <summary><span>File: <strong>${escapeText(currentLabel)}</strong></span><span class="chev" aria-hidden="true"></span></summary>
        <div class="files-body">
          <div class="field">
            <label for="file-q">Lọc file</label>
            <input class="input" id="file-q" type="search" placeholder="Tên mục hoặc mã yêu cầu" autocomplete="off" />
          </div>
          <nav aria-label="File đã lưu">${fileList || `<p class="muted-line">Chưa có file.</p>`}</nav>
          <p class="muted-line" id="file-none" hidden>Không có file nào khớp.</p>
        </div>
      </details>
      <article class="doc panel">${document}</article>
    </div>
  </div>`;
  return { body, css: PRD_CSS, script: prdScript(`${base}/v1/channels/map`, prdHref) };
}

export function prdFileHref(prdHref: string, path: string): string {
  const hashAt = prdHref.indexOf("#");
  const hash = hashAt === -1 ? "" : prdHref.slice(hashAt);
  const stem = hashAt === -1 ? prdHref : prdHref.slice(0, hashAt);
  const join = stem.includes("?") ? "&" : "?";
  return `${stem}${join}file=${encodeURIComponent(path)}${hash}`;
}

function renderDocument(file: SavedPrdFile, markdown: string): string {
  if (file.kind === "page" && file.path.endsWith("/index.md")) {
    const header = parsePrdSource(markdown);
    const title = header.title === "" ? file.label : header.title;
    const url = header.url === "" ? "" : `<a class="btn btn--sm" href="${escapeAttr(header.url)}">Mở bản gốc</a>`;
    const bar = `<div class="doc-bar"><p class="doc-path mono">${escapeText(file.path)}</p><div class="actions">${url}<button type="button" class="btn btn--sm btn--danger" data-remove="prd-doc" data-id="${escapeAttr(file.path)}" data-label="${escapeAttr(title)}">${trashIcon()}Xóa tài liệu</button></div></div>`;
    return `${bar}<div class="md"><h1>${escapeText(title)}</h1>${renderPrdMarkdown(header.text)}</div>`;
  }
  return `<div class="doc-bar"><p class="doc-path mono">${escapeText(file.path)}</p></div><div class="md">${renderPrdMarkdown(markdown)}</div>`;
}

const PRD_CSS = `
.reader { display: grid; grid-template-columns: 300px minmax(0, 1fr); gap: 24px; margin-top: 28px; align-items: start; }
.files { position: sticky; top: 24px; max-height: calc(100vh - 48px); overflow: auto; border: 1px solid var(--line); border-radius: var(--r-lg); background: var(--surface); }
.files summary { display: none; }
.files-body { padding: 16px; display: grid; gap: 18px; }
.group-label { display: flex; justify-content: space-between; margin: 0 0 6px; padding: 0 10px; color: var(--muted); font-size: 12.5px; font-weight: 500; }
.file-group ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 1px; }
.file-group a { display: flex; align-items: center; min-height: 40px; padding: 6px 10px; border-radius: var(--r-md); color: var(--ink-2); text-decoration: none; line-height: 1.35; overflow-wrap: anywhere; transition: background-color 150ms var(--ease), color 150ms var(--ease); }
.file-group a:hover { background: var(--surface-2); color: var(--ink); }
.file-group a[aria-current="page"] { background: var(--accent-soft); color: var(--accent-deep); font-weight: 500; }
.muted-line { margin: 0; color: var(--muted); font-size: 14px; }
.chev { width: 8px; height: 8px; border-right: 1.5px solid var(--muted); border-bottom: 1.5px solid var(--muted); transform: rotate(45deg); transition: transform 150ms var(--ease); flex: none; }
.files[open] .chev { transform: rotate(-135deg); }
.doc { padding: 28px 36px 40px; min-width: 0; }
.doc-bar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; padding-bottom: 16px; margin-bottom: 24px; border-bottom: 1px solid var(--line); }
.doc-path { margin: 0; color: var(--muted); font-size: 12.5px; overflow-wrap: anywhere; }
.md { max-width: 76ch; font-size: 15px; line-height: 1.75; overflow-wrap: anywhere; }
.md h1, .md h2, .md h3, .md h4 { font-weight: 600; letter-spacing: -.02em; line-height: 1.3; }
.md h1 { font-size: 28px; margin: 0 0 16px; }
.md h2 { font-size: 21px; margin: 36px 0 10px; }
.md h3, .md h4 { font-size: 17px; margin: 28px 0 8px; }
.md p { margin: 0 0 16px; }
.md ul, .md ol { margin: 0 0 16px; padding-left: 1.3em; }
.md li + li { margin-top: 6px; }
.md blockquote { margin: 0 0 16px; padding: 4px 0 4px 16px; border-left: 2px solid var(--accent); color: var(--ink-2); }
.md hr { border: 0; border-top: 1px solid var(--line); margin: 28px 0; }
.md code { padding: 1px 5px; border-radius: var(--r-sm); background: var(--surface-2); }
.md pre { overflow: auto; padding: 14px 16px; border-radius: var(--r-md); background: #f7f8fa; border: 1px solid var(--line); line-height: 1.55; }
.md pre code { padding: 0; background: transparent; }
.md-table { overflow-x: auto; margin: 0 0 18px; border: 1px solid var(--line); border-radius: var(--r-md); }
.md table { width: 100%; border-collapse: collapse; font-size: 14px; line-height: 1.55; }
.md th, .md td { padding: 10px 12px; border-bottom: 1px solid var(--line); vertical-align: top; text-align: left; }
.md tr:last-child td { border-bottom: 0; }
.md th { background: #f7f8fa; color: var(--ink-2); font-weight: 500; }
@media (max-width: 1023px) {
  .reader { grid-template-columns: 1fr; gap: 16px; }
  .files { position: static; max-height: none; }
  .files summary { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 52px; padding: 0 16px; cursor: pointer; list-style: none; color: var(--muted); }
  .files summary::-webkit-details-marker { display: none; }
  .files summary strong { color: var(--ink); font-weight: 500; }
  .files[open] .files-body { padding-top: 4px; max-height: 60vh; overflow: auto; }
  .doc { padding: 20px 20px 28px; }
}
@media (max-width: 640px) {
  .doc-bar .actions, .doc-bar .actions .btn { width: 100%; }
  .md h1 { font-size: 24px; }
}
`;

function prdScript(mapApi: string, prdHref: string): string {
  return `
(() => {
  const files = document.querySelector("details.files");
  if (files instanceof HTMLDetailsElement && window.matchMedia("(max-width: 1023px)").matches) files.open = false;
  const none = document.getElementById("file-none");
  document.getElementById("file-q")?.addEventListener("input", (event) => {
    const q = event.target instanceof HTMLInputElement ? event.target.value.trim().toLowerCase() : "";
    let shown = 0;
    for (const node of document.querySelectorAll(".file-group li")) {
      if (!(node instanceof HTMLElement)) continue;
      node.hidden = q !== "" && !(node.dataset.text || "").includes(q);
      if (!node.hidden) shown += 1;
    }
    for (const group of document.querySelectorAll(".file-group")) {
      if (group instanceof HTMLElement) group.hidden = ![...group.querySelectorAll("li")].some((li) => li instanceof HTMLElement && !li.hidden);
    }
    if (none) none.hidden = shown > 0;
  });
  document.addEventListener("click", (event) => {
    const remove = event.target instanceof Element ? event.target.closest("[data-remove]") : null;
    if (!(remove instanceof HTMLButtonElement)) return;
    event.preventDefault();
    const label = remove.dataset.label || "tài liệu này";
    if (!window.confirm("Xóa tài liệu «" + label + "» cùng mọi yêu cầu và nguyên văn đã lưu?")) return;
    remove.disabled = true;
    fetch(${JSON.stringify(mapApi)} + "/remove/prd-doc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: remove.dataset.id || "" }),
    }).then(async (response) => {
      const payload = await response.json().catch(() => null);
      if (!response.ok) throw new Error(payload && payload.error ? payload.error : "Không xóa được.");
      location.assign(${JSON.stringify(prdHref)});
    }).catch((error) => {
      remove.disabled = false;
      window.poToast(error instanceof Error ? error.message : "Không xóa được.", "bad");
    });
  });
})();
`;
}

export function renderPrdMarkdown(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.trim() === "") {
      index += 1;
      continue;
    }
    if (line.startsWith("```")) {
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !(lines[index] ?? "").startsWith("```")) {
        body.push(lines[index] ?? "");
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push(`<pre><code>${escapeText(body.join("\n"))}</code></pre>`);
      continue;
    }
    if (isTableLine(line)) {
      const rows: string[] = [];
      while (index < lines.length && isTableLine(lines[index] ?? "")) {
        rows.push(lines[index] ?? "");
        index += 1;
      }
      blocks.push(renderTable(rows));
      continue;
    }
    if (isListLine(line)) {
      const ordered = /^\s*\d+\.\s+/.test(line);
      const items: string[] = [];
      while (
        index < lines.length &&
        isListLine(lines[index] ?? "") &&
        /^\s*\d+\.\s+/.test(lines[index] ?? "") === ordered
      ) {
        items.push((lines[index] ?? "").replace(/^\s*(?:[-*•]|\d+\.)\s+/, ""));
        index += 1;
      }
      const tag = ordered ? "ol" : "ul";
      blocks.push(`<${tag}>${items.map((item) => `<li>${inline(item)}</li>`).join("")}</${tag}>`);
      continue;
    }
    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    if (heading) {
      const level = heading[1]?.length ?? 1;
      blocks.push(`<h${level}>${inline(heading[2] ?? "")}</h${level}>`);
      index += 1;
      continue;
    }
    if (/^>\s?/.test(line)) {
      const quote: string[] = [];
      while (index < lines.length && /^>\s?/.test(lines[index] ?? "")) {
        quote.push((lines[index] ?? "").replace(/^>\s?/, ""));
        index += 1;
      }
      blocks.push(`<blockquote><p>${quote.map((part) => inline(part)).join("<br>")}</p></blockquote>`);
      continue;
    }
    if (/^(-{3,}|\*{3,})$/.test(line.trim())) {
      blocks.push("<hr>");
      index += 1;
      continue;
    }
    const para: string[] = [];
    while (index < lines.length && (lines[index] ?? "").trim() !== "" && !startsBlock(lines[index] ?? "")) {
      para.push(lines[index] ?? "");
      index += 1;
    }
    blocks.push(`<p>${para.map((part) => inline(part)).join("<br>")}</p>`);
  }
  return blocks.join("\n");
}

function renderTable(rows: string[]): string {
  const parsed = rows.map(splitCells);
  let body = parsed;
  let head = "";
  if (parsed.length >= 2 && (parsed[1] ?? []).every((cell) => /^:?-+:?$/.test(cell))) {
    head = `<thead><tr>${(parsed[0] ?? []).map((cell) => `<th>${inline(cell)}</th>`).join("")}</tr></thead>`;
    body = parsed.slice(2);
  }
  const bodyHtml = body.map((row) => `<tr>${row.map((cell) => `<td>${inline(cell)}</td>`).join("")}</tr>`).join("");
  return `<div class="md-table"><table>${head}<tbody>${bodyHtml}</tbody></table></div>`;
}

function startsBlock(line: string): boolean {
  return (
    line.startsWith("```") ||
    isTableLine(line) ||
    isListLine(line) ||
    /^#{1,4}\s+/.test(line) ||
    /^>\s?/.test(line) ||
    /^(-{3,}|\*{3,})$/.test(line.trim())
  );
}

function isTableLine(line: string): boolean {
  const trim = line.trim();
  return trim.startsWith("|") && trim.endsWith("|") && trim.length > 1;
}

function isListLine(line: string): boolean {
  return /^\s*(?:[-*•]|\d+\.)\s+/.test(line);
}

function splitCells(line: string): string[] {
  const cells = line.trim().split("|").map((cell) => cell.trim());
  if (cells[0] === "") cells.shift();
  if (cells[cells.length - 1] === "") cells.pop();
  return cells;
}

function inline(raw: string): string {
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\(https?:\/\/[^)\s]+\)|https?:\/\/[^\s<]+)/g;
  let html = "";
  let last = 0;
  for (const match of raw.matchAll(pattern)) {
    const at = match.index ?? 0;
    html += escapeText(raw.slice(last, at));
    html += inlineToken(match[0]);
    last = at + match[0].length;
  }
  html += escapeText(raw.slice(last));
  return html;
}

function inlineToken(token: string): string {
  if (token.startsWith("`")) return `<code>${escapeText(token.slice(1, -1))}</code>`;
  if (token.startsWith("**") && token.endsWith("**")) return `<strong>${escapeText(token.slice(2, -2))}</strong>`;
  const link = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(token);
  if (link) return `<a href="${escapeAttr(link[2] ?? "")}">${escapeText(link[1] ?? "")}</a>`;
  const href = token.replace(/[),.;:]+$/, "");
  const rest = token.slice(href.length);
  return `<a href="${escapeAttr(href)}">${escapeText(href)}</a>${escapeText(rest)}`;
}

function formatNum(value: number): string {
  return value.toLocaleString("vi-VN");
}

