// Sinh docs/service-map.html từ repo-map.json: `node scripts/repo-map-page.mjs`
import { readFileSync, writeFileSync } from "node:fs";

const map = JSON.parse(readFileSync(new URL("../repo-map.json", import.meta.url), "utf8"));
const data = JSON.stringify(map).replace(/</g, "\\u003c");

const html = `<!doctype html>
<html lang="vi">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Bản đồ repo WellyTalk</title>
<style>
  :root { --ink:#1c2430; --mut:#667085; --line:#d9dee7; --bg:#f7f8fb; --card:#fff;
    --http:#2563eb; --grpc:#6b7280; --kafka:#d97706; --realtime:#059669; --iframe:#7c3aed; --db:#9ca3af; }
  * { box-sizing: border-box; }
  body { margin:0; padding:20px 12px; background:var(--bg); color:var(--ink); font:14px/1.45 system-ui, sans-serif; }
  h1 { font-size:22px; margin:0 0 4px; } h2 { font-size:17px; margin:32px 0 4px; }
  p { margin:0 0 12px; color:var(--mut); }
  .legend { display:flex; flex-wrap:wrap; gap:14px; margin:8px 0 0; font-size:12px; color:var(--mut); }
  .legend i { display:inline-block; width:18px; height:3px; margin-right:6px; vertical-align:middle; }
  .wrap { overflow-x:auto; }
  .graph { position:relative; display:grid; grid-template-columns:repeat(4, 160px); column-gap:44px; justify-content:start; padding:12px 4px; min-width:max-content; }
  .graph.old { grid-template-columns:repeat(3, 160px); }
  .col { display:flex; flex-direction:column; justify-content:center; gap:16px; }
  svg { position:absolute; inset:0; width:100%; height:100%; pointer-events:none; }
  .node { position:relative; z-index:1; background:var(--card); border:1.5px solid var(--line); border-radius:8px; padding:8px 10px; cursor:pointer; text-align:left; font:inherit; color:inherit; }
  .node b { display:block; font-size:13px; overflow-wrap:anywhere; } .node span { font-size:11px; color:var(--mut); }
  .node.fe { border-color:var(--http); } .node.shared { border-style:dashed; } .node.external { border-style:dashed; background:#eef0f4; }
  .node.dim { opacity:.25; } .node.on { box-shadow:0 0 0 3px #bfd3fe; }
  path { fill:none; stroke-width:1.5; opacity:.55; } path.dim { opacity:.05; } path.hi { opacity:1; stroke-width:2.5; }
  .detail { background:var(--card); border:1px solid var(--line); border-radius:8px; padding:10px 14px; min-height:44px; max-width:900px; }
  table { border-collapse:collapse; background:var(--card); max-width:900px; width:100%; }
  td, th { border:1px solid var(--line); padding:6px 10px; text-align:left; vertical-align:top; }
</style>
<h1>Bản đồ repo WellyTalk</h1>
<p>Bấm một ô để thấy nó nối với ai. Nét đứt là phần suy đoán hoặc không có source.</p>
<div class="legend" id="legend"></div>
<div id="systems"></div>
<h2>Bản cũ → bản mới</h2>
<table id="replaced"><tr><th>Bản cũ</th><th>Bản mới (trong wellytalk-monorepo)</th><th>Là gì</th></tr></table>
<h2>Bot chọn repo thế nào</h2>
<table id="rules"></table>
<script>
const map = ${data};
const TYPES = { http:"HTTP (FE gọi BE)", grpc:"gRPC (BE gọi BE)", kafka:"Kafka (hàng đợi)", realtime:"Realtime", iframe:"Nhúng iframe", db:"Qua DB" };
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const byId = Object.fromEntries(map.repos.map(r => [r.id, r]));
for (const [k, v] of Object.entries(TYPES)) legend.append(el("span", {}, el("i", { style: "background:var(--" + k + ")" }), v));
for (const [a, b, c] of map.replaced) replaced.append(el("tr", {}, el("td", { textContent: a }), el("td", { textContent: b }), el("td", { textContent: c })));
for (const s of map.systems) rules.append(el("tr", {}, el("th", { textContent: s.name }), el("td", { textContent: "Dấu hiệu: " + s.signals })));
for (const r of map.rules) rules.append(el("tr", {}, el("th", { textContent: "Quy tắc" }), el("td", { textContent: r })));

const draws = [];
for (const system of [...map.systems].reverse()) {
  const repos = map.repos.filter(r => r.system === system.id);
  const graph = el("div", { className: "graph " + system.id });
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  graph.append(svg);
  const cols = Math.max(...repos.map(r => r.col)) + 1;
  const nodes = {};
  for (let c = 0; c < cols; c++) {
    const col = el("div", { className: "col" });
    for (const r of repos.filter(x => x.col === c)) {
      const sub = { fe: "Frontend", be: "Backend", shared: "Dùng chung", external: "Không có source" }[r.kind];
      nodes[r.id] = el("button", { className: "node " + r.kind }, el("b", { textContent: r.id }), el("span", { textContent: sub }));
      col.append(nodes[r.id]);
    }
    graph.append(col);
  }
  const edges = map.edges.filter(e => nodes[e.from] && nodes[e.to]);
  const detail = el("div", { className: "detail", textContent: "Chưa chọn ô nào." });
  let selected = null;
  const paths = edges.map(e => {
    const p = document.createElementNS(svg.namespaceURI, "path");
    p.style.stroke = "var(--" + e.type + ")";
    if (e.inferred) p.setAttribute("stroke-dasharray", "5 4");
    svg.append(p);
    return p;
  });
  const paint = () => {
    const near = new Set([selected]);
    edges.forEach((e, i) => {
      const hit = e.from === selected || e.to === selected;
      if (hit) near.add(e.from).add(e.to);
      paths[i].setAttribute("class", !selected ? "" : hit ? "hi" : "dim");
    });
    for (const [id, n] of Object.entries(nodes)) n.className = "node " + byId[id].kind + (selected ? (id === selected ? " on" : near.has(id) ? "" : " dim") : "");
  };
  for (const [id, n] of Object.entries(nodes)) n.onclick = () => {
    selected = selected === id ? null : id;
    paint();
    if (!selected) { detail.textContent = "Chưa chọn ô nào."; return; }
    const list = (from, to) => edges.filter(e => e[from] === id).map(e => e[to] + " (" + e.type + (e.inferred ? ", suy đoán" : "") + ")").join(", ") || "không";
    detail.replaceChildren(el("b", { textContent: id }), el("div", { textContent: byId[id].about }),
      el("div", { textContent: "Gọi tới: " + list("from", "to") }), el("div", { textContent: "Được gọi bởi: " + list("to", "from") }));
  };
  const draw = () => {
    const base = graph.getBoundingClientRect();
    edges.forEach((e, i) => {
      const a = nodes[e.from].getBoundingClientRect(), b = nodes[e.to].getBoundingClientRect();
      const same = Math.abs(a.left - b.left) < 1, right = b.left > a.left;
      const x1 = (same || right ? a.right : a.left) - base.left, x2 = (same ? b.right : right ? b.left : b.right) - base.left;
      const back = !same && !right;
      const y1 = a.top + a.height * (back ? .75 : .4) - base.top, y2 = b.top + b.height * (back ? .75 : .5) - base.top;
      const c1 = same ? x1 + 60 : (x1 + x2) / 2, c2 = same ? x2 + 60 : (x1 + x2) / 2;
      const dir = same || back ? 1 : -1;
      paths[i].setAttribute("d", "M" + x1 + " " + y1 + " C" + c1 + " " + y1 + " " + c2 + " " + y2 + " " + x2 + " " + y2 +
        " M" + (x2 + 7 * dir) + " " + (y2 - 4) + " L" + x2 + " " + y2 + " L" + (x2 + 7 * dir) + " " + (y2 + 4));
    });
  };
  draws.push(draw);
  systems.append(el("h2", { textContent: system.name }), el("p", { textContent: system.signals }), detail, el("div", { className: "wrap" }, graph));
}
const redraw = () => draws.forEach(d => d());
addEventListener("resize", redraw);
redraw();
</script>
</html>
`;

writeFileSync(new URL("../docs/service-map.html", import.meta.url), html);
console.log("docs/service-map.html");
