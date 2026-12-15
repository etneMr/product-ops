import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decide } from "./ingest-pipeline";
import { normalizeLarkMessage } from "./lark-normalize";

/**
 * Detection gate for the deterministic stage (plan §12 golden set).
 * Data lives in fixtures/detection-golden.json; adding a case is adding a row.
 */
type Expect = "open" | "classify" | "work" | "none";
type Case = {
  id: string;
  lang: "vi" | "en" | "zh" | "mix";
  kind: "bug" | "non_bug";
  severity: "critical" | "normal" | "none";
  expect: Expect;
  text: string;
  sender?: "user" | "app";
  knownFailing?: string;
};
const golden = JSON.parse(readFileSync(new URL("./fixtures/detection-golden.json", import.meta.url), "utf8")) as {
  projects: { id: string; keywords: string[] }[];
  cases: Case[];
};

type Got = "open" | "classify" | "none";
function run(c: Case): Got {
  const msg = normalizeLarkMessage(
    {
      message_id: "om_golden",
      msg_type: "text",
      content: c.text,
      create_time: "2026-12-15 09:00",
      sender: { id: "ou_a", sender_type: c.sender ?? "user" },
    },
    { chatId: "oc_golden", ingestedAt: "2026-12-15T03:00:00.000Z" },
  );
  assert.ok(msg, c.id);
  const d = decide({ messages: [msg], prior: [], projects: golden.projects, baseline: false });
  return d.decision === "open_incident" ? "open" : d.decision === "classify" ? "classify" : "none";
}

const ok = (c: Case, got: Got): boolean => (c.expect === "work" ? got !== "none" : got === c.expect);
const results = golden.cases.map((c) => ({ c, got: run(c) }));
const pct = (n: number, d: number) => (d === 0 ? "n/a" : `${((100 * n) / d).toFixed(1)}%`);

test("golden set is well formed and covers the planned case kinds", () => {
  assert.ok(golden.cases.length >= 30, `need at least 30 cases, have ${golden.cases.length}`);
  assert.equal(new Set(golden.cases.map((c) => c.id)).size, golden.cases.length, "ids must be unique");
  for (const lang of ["vi", "en", "zh", "mix"] as const) assert.ok(golden.cases.some((c) => c.lang === lang), `no ${lang} case`);
  assert.ok(golden.cases.filter((c) => c.severity === "critical").length >= 8, "critical set too small");
  assert.ok(golden.cases.filter((c) => c.kind === "non_bug").length >= 15, "non-bug set too small");
  for (const c of golden.cases) {
    assert.equal(c.kind === "bug", c.severity !== "none", `${c.id}: severity must match kind`);
    if (c.severity === "critical") assert.equal(c.knownFailing, undefined, `${c.id}: critical cases cannot be marked known-failing`);
  }
});

test("every case gives its expected decision; known-failing cases still fail", () => {
  const wrong = results.filter(({ c, got }) => !c.knownFailing && !ok(c, got)).map(({ c, got }) => `${c.id}: expected ${c.expect}, got ${got}`);
  assert.deepEqual(wrong, []);
  const fixed = results.filter(({ c, got }) => c.knownFailing && ok(c, got)).map(({ c }) => c.id);
  assert.deepEqual(fixed, [], "these known-failing cases now pass: remove their knownFailing mark");
});

test("critical set: every critical bug reaches work (100%)", () => {
  const critical = results.filter(({ c }) => c.severity === "critical");
  const missed = critical.filter(({ c, got }) => !ok(c, got)).map(({ c }) => c.id);
  assert.deepEqual(missed, []);
});

test("an incident is never opened without a model for something that is not a bug", () => {
  const falseOpen = results.filter(({ c, got }) => c.kind === "non_bug" && got === "open").map(({ c }) => c.id);
  assert.deepEqual(falseOpen, []);
});

test("recall and precision stay above the floor, and are reported by severity and language", () => {
  const bugs = results.filter(({ c }) => c.kind === "bug");
  const work = results.filter(({ got }) => got !== "none");
  const hit = bugs.filter(({ got }) => got !== "none");
  const truePositive = work.filter(({ c }) => c.kind === "bug");
  const recall = hit.length / bugs.length;
  const precision = truePositive.length / work.length;

  const rows: string[] = ["", "  group           recall            work precision"];
  const groups: [string, (r: (typeof results)[number]) => boolean][] = [
    ["critical", (r) => r.c.severity === "critical"],
    ["normal", (r) => r.c.severity === "normal"],
    ["vi", (r) => r.c.lang === "vi"],
    ["en", (r) => r.c.lang === "en"],
    ["zh", (r) => r.c.lang === "zh"],
    ["mix", (r) => r.c.lang === "mix"],
  ];
  for (const [name, pick] of groups) {
    const b = bugs.filter(pick);
    const w = work.filter(pick);
    rows.push(
      `  ${name.padEnd(14)}  ${`${b.filter((r) => r.got !== "none").length}/${b.length} ${pct(b.filter((r) => r.got !== "none").length, b.length)}`.padEnd(16)}  ${`${w.filter((r) => r.c.kind === "bug").length}/${w.length} ${pct(w.filter((r) => r.c.kind === "bug").length, w.length)}`}`,
    );
  }
  rows.push(`  ${"all".padEnd(14)}  ${`${hit.length}/${bugs.length} ${pct(hit.length, bugs.length)}`.padEnd(16)}  ${`${truePositive.length}/${work.length} ${pct(truePositive.length, work.length)}`}`);
  const known = results.filter(({ c }) => c.knownFailing).map(({ c }) => `${c.id} (${c.knownFailing})`);
  rows.push(`  known-failing: ${known.length === 0 ? "none" : `\n    ${known.join("\n    ")}`}`);
  console.log(rows.join("\n"));

  assert.ok(recall >= 0.9, `recall ${pct(hit.length, bugs.length)} is below 90%`);
  assert.ok(precision >= 0.9, `work precision ${pct(truePositive.length, work.length)} is below 90%`);
});
