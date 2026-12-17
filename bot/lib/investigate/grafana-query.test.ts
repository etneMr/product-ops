import assert from "node:assert/strict";
import { test } from "node:test";
import type { IncomingMessage } from "../contracts";
import { identifiers, logqlString, redactLog } from "./grafana-query";

function msg(content: string, createdAt = "2026-12-15T04:00:00.000Z"): IncomingMessage {
  return { schemaVersion: 1, chatId: "oc_1", messageId: "om_1", sender: { id: "u", name: "u", type: "user" }, createdAt, messageType: "text", content, resources: [], deleted: false, edited: false, ingestedAt: createdAt } as IncomingMessage;
}

test("identifiers: ids and uuids and error-looking quotes; capped; deleted messages ignored", () => {
  const ids = identifiers([msg('chat id: 2132682802838241280\nuuid 123e4567-e89b-12d3-a456-426614174000\nlỗi "Invalid token for request" hiện ra\nnói "hôm nay trời đẹp lắm nhé"')]);
  assert.deepEqual(ids, ["2132682802838241280", "123e4567-e89b-12d3-a456-426614174000", "Invalid token for request"]);
  assert.equal(identifiers([{ ...msg("order id: ABC12345"), deleted: true }]).length, 0);
  assert.equal(identifiers([msg("trace id 111111 trace id 222222 trace id 333333 trace id 444444 trace id 555555")]).length, 4);
});

test("logql: values are escaped inside the quoted string and cannot break out", () => {
  assert.equal(logqlString('a"b\\c\nd'), '"a\\"b\\\\c d"');
});

test("redact: credentials, tokens, emails and phone numbers do not survive; ordinary text does", () => {
  const raw = [
    "Authorization: Bearer abcdefghijklmnop12345",
    "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig_abcdef",
    "user ha.ngo@stacktech.org gọi 0912 345 678 lỗi",
    "GET /cb?token=abc123secret&x=1",
    "cookie: sid=zzz999",
    "error at chat 2132682802838241280 failed",
  ].join("\n");
  const out = redactLog(raw);
  for (const leak of ["abcdefghijklmnop12345", "eyJhbGci", "ha.ngo@", "0912 345 678", "abc123secret", "sid=zzz999"]) assert.ok(!out.includes(leak), `leaked ${leak}`);
  assert.ok(out.includes("error at chat 2132682802838241280 failed"));
});
