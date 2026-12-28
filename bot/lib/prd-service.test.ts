import assert from "node:assert/strict";
import test from "node:test";
import { FAKE_TOKEN, startFakePrd } from "../../evals/fake-prd";
import { createPrdSearch, prdProjectKey } from "./prd-service";

const ITEM = {
  section_id: "s1", source_id: "d1", project: "wellytalk", source_title: "V99.1 Notice", source_type: "prd", release: "99.1.0", url: "https://example.com/wiki/Fake#create",
  heading_path: ["公告", "创建公告"], original_text: "公告标题：最多37个字符", deployment_status: "on_production", deployment_note: null, last_synced_at: "2026-12-22T10:00:00",
  warnings: [], matched_by: ["vector"], relation_note: "", superseded: false, superseded_rules: [], planned_rules: [],
};

test("prd search sends the question and project, and reads the answer", async () => {
  const fake = await startFakePrd({ search: () => ({ body: { groups: [{ group_status: "single", note: "", items: [ITEM] }], warnings: [], truncated: false } }) });
  try {
    const answer = await createPrdSearch(FAKE_TOKEN, fake.url)("x".repeat(1_500), "wellytalk");
    assert.equal(answer.groups[0]!.items[0]!.original_text, ITEM.original_text);
    const sent = fake.requests[0]!.body;
    assert.deepEqual({ ...sent, query: String(sent.query).length }, { query: 1_000, project: "wellytalk", limit: 3 });
  } finally {
    await fake.close();
  }
});

test("prd search fails with a reason and never repeats the token or the question", async () => {
  const fake = await startFakePrd({ search: (body) => (body.project === "odd" ? { body: { groups: "?" } } : { status: 503, body: { error: { code: "database_unavailable", message: "x" } } }) });
  const reason = async (work: Promise<unknown>) => work.then(() => "answered", (error: Error) => error.message);
  try {
    assert.equal(await reason(createPrdSearch("wrong-token", fake.url)("secret question", "wellytalk")), "HTTP 401 unauthorized");
    assert.equal(await reason(createPrdSearch(FAKE_TOKEN, fake.url)("secret question", "wellytalk")), "HTTP 503 database_unavailable");
    assert.match(await reason(createPrdSearch(FAKE_TOKEN, fake.url)("secret question", "odd")), /^unexpected answer at /);
  } finally {
    await fake.close();
  }
  assert.equal(await reason(createPrdSearch(FAKE_TOKEN, fake.url)("secret question", "wellytalk")), "not reachable");
});

test("only repositories of the new WellyTalk have a project in the PRD service", () => {
  assert.equal(prdProjectKey("wellytalk-monorepo"), "wellytalk");
  assert.equal(prdProjectKey("cs-chat-rpc"), "wellytalk");
  for (const other of ["cs-frontend", "cra-chat-bubble-plugin-frontend", "STWEB", ""]) assert.equal(prdProjectKey(other), undefined);
  assert.equal(prdProjectKey("wellytalk-monorepo", "/nonexistent/map.json"), undefined);
});
