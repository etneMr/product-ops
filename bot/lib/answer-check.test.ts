import assert from "node:assert/strict";
import test from "node:test";
import { dropHanGloss, larkDocLinks, repairLarkLinks } from "./answer-check";

const PAGE = "https://acme.sg.larksuite.com/wiki/PageTokenAAA";
const KNOWN = [`${PAGE}#SectionBBB`, `${PAGE}#SectionCCC`];

test("a section id written as the page id gets its real link back", () => {
  const r = repairLarkLinks("Nguồn: [Quy tắc](https://acme.sg.larksuite.com/wiki/SectionBBB).", KNOWN);
  assert.equal(r.text, `Nguồn: [Quy tắc](${PAGE}#SectionBBB).`);
  assert.deepEqual([r.fixed, r.unknown], [1, []]);
});

test("a correct link is untouched and an unknown one is reported, not guessed", () => {
  const text = `[a](${PAGE}#SectionCCC) [b](${PAGE}) [c](https://acme.sg.larksuite.com/wiki/Other)`;
  const r = repairLarkLinks(text, KNOWN);
  assert.equal(r.text, text);
  assert.deepEqual([r.fixed, r.unknown], [0, ["https://acme.sg.larksuite.com/wiki/Other"]]);
});

test("links are read out of JSON-escaped tool output", () => {
  const output = JSON.stringify({ output: `Cite as: [x](${PAGE}#SectionBBB)\nSource: prd ${PAGE}\n` });
  assert.deepEqual(larkDocLinks(output), [`${PAGE}#SectionBBB`, PAGE]);
});

test("a Chinese gloss in brackets is dropped; other brackets, links and bare Chinese stay", () => {
  assert.deepEqual(dropHanGloss("**kỳ hạn thanh toán (账期)** còn lại（剩余账期）: 30 ngày (Free)"), { text: "**kỳ hạn thanh toán** còn lại: 30 ngày (Free)", left: false });
  const link = "[mục A](https://acme.sg.larksuite.com/wiki/P#S) (bản 26.2.2)";
  assert.deepEqual(dropHanGloss(link), { text: link, left: false });
  assert.deepEqual(dropHanGloss("nút 续订 (bản 26, 续订)"), { text: "nút 续订 (bản 26, 续订)", left: true });
});
