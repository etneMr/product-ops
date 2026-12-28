import assert from "node:assert/strict";
import test from "node:test";
import { projectChoices, repoDescriptions } from "./chat-projects";
import { projectResolver } from "./investigate/resolve-project";

const ALL = [{ id: "p1", name: "web", keywords: ["web"] }, { id: "p2", name: "admin", keywords: ["admin"] }];
const MAP = { oc_admin: [{ project: "admin", hint: "Trang quản trị" }] };

test("a chat with its own list can only resolve to that list; other chats see every project with its description", () => {
  assert.deepEqual(projectChoices(ALL, "oc_admin", MAP).map((p) => p.id), ["p2"]);
  assert.deepEqual(projectChoices(ALL, "oc_other", MAP).map((p) => [p.id, p.hint]), [["p1", undefined], ["p2", "Trang quản trị"]]);
});

test("the resolver is given the chat of the incident, so evidence cannot pull it to another group's project", async () => {
  const resolve = projectResolver(async () => '{"project":"p1","confidence":0.9}', async (chatId) => projectChoices(ALL, chatId, MAP));
  const input = (chatId: string) => ({ incident: {} as never, messages: [{ chatId, content: "x", deleted: false } as never], evidence: [] });
  assert.equal(await resolve(input("oc_other")), "p1");
  assert.equal(await resolve(input("oc_admin")), undefined);
});

test("the repo map says which generation a project is, so a report about the new version can be placed", () => {
  const all = [{ id: "a", name: "cs-frontend", keywords: [] }, { id: "b", name: "wellytalk-monorepo", keywords: [] }];
  const [old, current] = projectChoices(all, "oc_other", { oc_x: [{ project: "cs-frontend", hint: "Trang workbench." }] });
  assert.match(old!.hint!, /^Bản cũ: .* Trang workbench\.$/);
  assert.match(current!.hint!, /^Bản mới/);
  assert.equal(repoDescriptions("/nonexistent.json").size, 0);
});
