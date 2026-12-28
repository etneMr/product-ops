import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ClaudeLimitError } from "../claude-limit";
import { acceptPicks, repoPicker, type RepoMap } from "./pick-repos";

const map: RepoMap = {
  systems: [],
  rules: [],
  repos: ["a", "b", "c", "d"].map((id) => ({ id, system: "new", path: `/r/${id}`, about: id })),
};

test("acceptPicks keeps every mapped id in order; the source branch owns the time/model budget", () => {
  assert.deepEqual(acceptPicks('ok {"repos":["c","nope","a","c","b","d"],"confidence":0.9}', map).map((r) => r.id), ["c", "a", "b", "d"]);
  assert.deepEqual(acceptPicks('{"repos":["a"],"confidence":0.2}', map), []);
  assert.deepEqual(acceptPicks("không biết", map), []);
});

test("repoPicker returns nothing when the model fails or there is no model", async () => {
  const input = { messages: [], evidence: [] };
  assert.deepEqual(await repoPicker(async () => { throw new Error("x"); }, map)(input), []);
  assert.deepEqual(await repoPicker(undefined, map)(input), []);
  await assert.rejects(repoPicker(async () => { throw new ClaudeLimitError("5-hour limit"); }, map)(input), /hết hạn mức/, "chưa ai tìm thì không được báo là không thấy");
});

test("the chat name reaches the model", async () => {
  let asked = "";
  const messages = [{ chatId: "oc_1", content: "lỗi", deleted: false }] as never;
  await repoPicker(async (_s, request) => ((asked = request), "{}"), map, async () => "WellyTalk Refactor")({ messages, evidence: [] });
  assert.ok(asked.includes("Tên nhóm chat (dữ liệu): WellyTalk Refactor"));
});

test("repo-map.json: every edge and replaced entry names a known repo", () => {
  const raw = JSON.parse(readFileSync(new URL("../../../repo-map.json", import.meta.url), "utf8")) as { repos: { id: string }[]; edges: { from: string; to: string }[] };
  const ids = new Set(raw.repos.map((r) => r.id));
  for (const e of raw.edges) assert.ok(ids.has(e.from) && ids.has(e.to), `${e.from} -> ${e.to}`);
});
