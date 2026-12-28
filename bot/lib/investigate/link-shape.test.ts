import assert from "node:assert/strict";
import test from "node:test";
import type { IncomingMessage } from "../contracts";
import { eventTime } from "./branches/grafana";
import { identifiers, isSpecificId } from "./grafana-query";
import { linkShapes } from "./link-shape";

const SITE = "01a25b71-0000-76b4-956e-bcb2b933d9f4";
const KEY = "ab12".repeat(16);
const CODE = Buffer.from(`${SITE}|${KEY}`).toString("base64");
const msg = (content: string): IncomingMessage => ({
  schemaVersion: 1, chatId: "oc_1", messageId: "om_1", sender: { id: "ou_a", name: "A", type: "user" }, createdAt: "2026-12-20T01:00:00.000Z",
  messageType: "text", content, resources: [], deleted: false, edited: false, ingestedAt: "2026-12-20T01:00:00.000Z",
});
const shape = (content: string) => linkShapes([msg(content)])[0]?.text;

test("a well-formed link reads differently from the same link with parameters pasted beside or into it", () => {
  assert.match(shape(`https://w.example.com/${CODE}?user_id=abc123&user_name=Lan`)!, /tham số sau dấu \?: user_id \(6 ký tự\), user_name \(3 ký tự\)$/);
  assert.match(shape(`https://w.example.com/${CODE} user_id= ' ' & user_name = ' '`)!, /không có dấu \?.*nằm ngoài link: user_id = \(chỉ có "' '"\)/);
  assert.match(shape(`https://w.example.com/${CODE}%20user_id=%20'%20'?user_id=7`)!, /dính thêm chữ trong đường dẫn: user_id = .*; tham số sau dấu \?: user_id \(1 ký tự\)/);
});

test("text pasted after a link without ? is said to end up in the path; a link with ? is not", () => {
  assert.match(shape(`https://w.example.com/${CODE} user_id= ' ' & user_name = ' '`)!, /thành một phần của đường dẫn/);
  assert.doesNotMatch(shape(`https://w.example.com/${CODE}?a=1 user_id= ' '`)!, /thành một phần của đường dẫn/);
  assert.doesNotMatch(shape(`https://w.example.com/${CODE} ?user_id=7`)!, /thành một phần của đường dẫn/);
});

test("nothing that could be a key is shown, in the path or in a parameter", () => {
  for (const text of [`https://w.example.com/${CODE}?token=hunter2hunter2`, `https://w.example.com/reset/${KEY} token=hunter2hunter2`]) {
    const out = shape(text)!;
    for (const leak of [CODE, KEY, "hunter2"]) assert.ok(!out.includes(leak), `${leak} in ${out}`);
  }
});

test("plain links and links to work tools are not customer data", () => {
  for (const text of ["https://api.example.com/cs/v1/visitor/get-site-token, HTTP 401", "https://x.larksuite.com/wiki/ABCDEFGHIJKLMNOPQRSTUVWXYZ?a=1", "không có link"]) assert.equal(shape(text), undefined);
});

test("the site code inside a widget link becomes an id to search logs for", () => {
  const ids = identifiers([msg(`https://w.example.com/${CODE} user_id= ' '`)]).filter(isSpecificId);
  assert.deepEqual(ids, [SITE]);
});

test("a time written with UTC before the offset is the event time", () => {
  assert.equal(eventTime([msg("HTTP 401, 2026-12-19 15:31:04 UTC+08:00")]), "2026-12-19 15:31:04+08:00");
  assert.equal(eventTime([msg("lúc 2026-12-19T15:31:04+07:00")]), "2026-12-19T15:31:04+07:00");
});
