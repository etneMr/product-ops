function escapeText(value: string): string {
  return value.replace(/[&<>]/g, (char) => (char === "&" ? "&amp;" : char === "<" ? "&lt;" : "&gt;"));
}

function escapeAttr(value: string): string {
  return escapeText(value).replace(/"/g, "&quot;");
}

function isTableLine(line: string): boolean {
  const trim = line.trim();
  return trim.startsWith("|") && trim.endsWith("|") && trim.length > 1;
}

function isListLine(line: string): boolean {
  return /^\s*(?:[-*•]|\d+\.)\s+/.test(line);
}

function startsBlock(line: string): boolean {
  return line.startsWith("```") || isTableLine(line) || isListLine(line) || /^#{1,4}\s+/.test(line) || /^>\s?/.test(line) || /^(-{3,}|\*{3,})$/.test(line.trim());
}

function splitCells(line: string): string[] {
  const cells = line.trim().split("|").map((cell) => cell.trim());
  if (cells[0] === "") cells.shift();
  if (cells[cells.length - 1] === "") cells.pop();
  return cells;
}

function inlineToken(token: string): string {
  if (token.startsWith("`")) return `<code>${escapeText(token.slice(1, -1))}</code>`;
  if (token.startsWith("**") && token.endsWith("**")) return `<strong>${escapeText(token.slice(2, -2))}</strong>`;
  const link = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(token);
  if (link) return `<a href="${escapeAttr(link[2] ?? "")}" target="_blank" rel="noreferrer">${escapeText(link[1] ?? "")}</a>`;
  const href = token.replace(/[),.;:]+$/, "");
  const rest = token.slice(href.length);
  return `<a href="${escapeAttr(href)}" target="_blank" rel="noreferrer">${escapeText(href)}</a>${escapeText(rest)}`;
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

export function renderMarkdown(markdown: string): string {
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
      while (index < lines.length && isListLine(lines[index] ?? "") && /^\s*\d+\.\s+/.test(lines[index] ?? "") === ordered) {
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
