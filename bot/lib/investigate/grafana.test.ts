import assert from "node:assert/strict";
import { test } from "node:test";
import { eventTime, grafanaBranch, linkedConversations, servicesFor } from "./branches/grafana";
import type { McpReader } from "./branches/meegle";
import { compactLine, GRAFANA_READ_TOOL, GRAFANA_SERVICES, GRAFANA_STATS_TOOL, loadGrafanaMap, logWindow, lookupLogs, type LookupDeps } from "./grafana";
import { assertCheap, budgetFor, createGate, MAX_BYTES, type AuditEntry } from "./grafana-guard";
import { identifiers, reportedCid, reportedTimes, snowflakeTime } from "./grafana-query";
import { acceptLogQuery, loadRpcMethods } from "./pick-log-query";
import { planBranches } from "./plan";

const CONV = "2133040946520821760";
const OTHER = "2133040946520821761";
const MAP = loadGrafanaMap();
const TRACE = "54e860b644dacdb98a0d33a719310d5a";
const NOW = new Date("2026-12-16T09:00:00Z");
const FIND = { service: ["cs-agent-rpc"], find: [CONV] };

type Call = { tool: string; logql: string; from: number; to: number };
function fake(reply: (call: Call) => string | Error, bytes: (call: Call) => number = () => 1_000): McpReader & { calls: Call[]; logs: () => Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    logs: () => calls.filter((c) => c.tool === GRAFANA_READ_TOOL),
    names: () => ["grafana"],
    async callTool(_c, tool, args = {}) {
      const call = { tool, logql: String(args.logql), from: Date.parse(String(args.startRfc3339)), to: Date.parse(String(args.endRfc3339)) };
      calls.push(call);
      const r = tool === GRAFANA_STATS_TOOL ? JSON.stringify({ bytes: bytes(call) }) : reply(call);
      return r instanceof Error ? { isError: true, content: [{ type: "text", text: r.message }] } : { content: [{ type: "text", text: r }] };
    },
  };
}
/** Fresh gate without the spacing, no audit file, no cache shared between tests. */
const deps = (extra: LookupDeps = {}): LookupDeps => ({ map: MAP, now: NOW, gate: createGate(0), audit: () => {}, cache: new Map(), ...extra });
const stream = (...lines: string[]) =>
  JSON.stringify({ streams: [{ labels: { namespace: "cs-agent-rpc" }, lines: lines.map((line, i) => ({ timestamp: String(1797392240568000000n + BigInt(i) * 1000000n), line })) }] });
const EMPTY = JSON.stringify({ streams: [] });
const CLOSED = `2026-12-16T03:37:20.568Z\t info \tconversation closed\tagent_uid=9932\ttrace=${TRACE}\tspan=33aa\tconv_id=${CONV}`;

test("snowflake: ids date themselves; other numbers do not; bare ids are picked up", () => {
  assert.equal(snowflakeTime(CONV, NOW)?.toISOString(), "2026-12-16T03:26:06.291Z");
  assert.equal(snowflakeTime("9999999999999999999", NOW), undefined);
  assert.equal(snowflakeTime("12345", NOW), undefined);
  assert.deepEqual(identifiers([{ content: `${CONV} - nguyenth89`, deleted: false } as never]), [CONV]);
});

test("guard: the three queries DevOps refused, and anything wider than the rules, never leave the host", () => {
  const at = Date.parse("2026-12-16T03:00:00Z");
  const ten = at + 10 * 60_000;
  for (const bad of [
    `count_over_time({namespace=~".+"} |= "${CONV}" [1800s])`,
    'count_over_time({cluster="prod",namespace=~"wellytalk.*|cs.*"} |= "https://static.textedge.net/" [1800s])',
    '{cluster="dev"} |~ "manual_recharge.secret_loaded|billing.manual_recharge_secret_loaded"',
    `{cluster="prod",namespace=~"cs-.*"} |= "${CONV}"`,
    `{cluster="prod"} |= "${CONV}"`,
    '{cluster="prod",namespace="cs-agent-rpc"}',
    `{cluster="prod",namespace="cs-agent-rpc"} |~ "(?i)error.*"`,
  ]) assert.throws(() => assertCheap(bad, at, ten), /bị chặn/, bad);
  assertCheap(`{cluster="prod",namespace=~"cs-agent-rpc|passport"} |~ "${CONV}|${OTHER}" |= "4650" != "gray-check"`, at, ten);
  assert.throws(() => assertCheap(`{cluster="prod",namespace="passport"} |= "${CONV}"`, at, ten + 1), /10 phút/);
});

test("window: 30 minutes from the id or around `at`; minutes asks for the whole span, 60 at most", () => {
  const span = (w: { from: Date; to: Date }) => (w.to.getTime() - w.from.getTime()) / 60_000;
  assert.equal(logWindow({ find: [CONV] }, NOW).from.toISOString(), "2026-12-16T03:24:06.291Z");
  assert.equal(span(logWindow({ find: [CONV] }, NOW)), 30);
  assert.equal(logWindow({ find: [CONV], at: "2026-12-16T10:37:20+07:00" }, NOW).from.toISOString(), "2026-12-16T03:32:20.000Z");
  assert.equal(span(logWindow({ find: [CONV], minutes: 60 }, NOW)), 60);
  assert.equal(span(logWindow({ find: [CONV], at: "2026-12-16T03:00:00Z", minutes: 60 }, NOW)), 60);
  assert.throws(() => logWindow({ find: [CONV], at: "2026-12-16T10:37:20" }, NOW), /múi giờ/);
  assert.throws(() => logWindow({ find: ["register_or_search_start"] }, NOW));
});

test("lookup: stops at the first slice with lines; prod and one service; trace followed; noise dropped", async () => {
  const mcp = fake((c) => (c.logql.includes(TRACE) ? stream(CLOSED, "x\t info \tgray-check") : stream(CLOSED)));
  const found = await lookupLogs(mcp, FIND, deps());
  assert.equal(mcp.logs().length, 2); // one search, one trace
  assert.ok(mcp.calls.every((c) => c.logql.startsWith('{cluster="prod",namespace')));
  assert.ok(mcp.logs()[0]!.logql.includes('namespace="cs-agent-rpc"}'));
  assert.equal(mcp.calls[0]!.tool, GRAFANA_STATS_TOOL);
  assert.equal(found.rows.length, 1);
  assert.match(found.rows[0]!.text, /conversation closed agent_uid=9932/);
  assert.equal(found.gaps.length, 0);
  assert.match(found.note!, /minutes/);
});

test("lookup: nothing found widens to the next services, then the next slice, and stays within six calls", async () => {
  const mcp = fake(() => EMPTY);
  const found = await lookupLogs(mcp, { ...FIND, find: [CONV, OTHER] }, deps());
  assert.equal(mcp.logs().length, 6);
  assert.ok(mcp.logs()[0]!.logql.includes(`|~ "${CONV}|${OTHER}"`), "ids share one query");
  assert.ok(mcp.logs()[1]!.logql.includes('namespace=~"cs-chat-rpc|passport"'));
  assert.equal(mcp.logs()[1]!.from, mcp.logs()[0]!.from);
  assert.ok(mcp.logs().every((c) => c.to - c.from <= 10 * 60_000));
  assert.equal(found.rows.length, 0);
});

test("lookup: a whole 60 minute span stays on the first service and within six calls", async () => {
  const mcp = fake((c) => (c.logql.includes(TRACE) ? EMPTY : stream(CLOSED)));
  await lookupLogs(mcp, { ...FIND, minutes: 60 }, deps());
  assert.equal(mcp.logs().filter((c) => !c.logql.includes(TRACE)).length, 6);
  assert.ok(mcp.logs().every((c) => !c.logql.includes("passport") || c.logql.includes(TRACE)));
});

test("lookup: a span keeps reading the next services after their first lines", async () => {
  const mcp = fake((c) => (c.logql.includes("cs-chat-rpc") && !c.logql.includes(TRACE) ? stream(CLOSED) : EMPTY));
  await lookupLogs(mcp, { ...FIND, minutes: 30 }, deps());
  const chat = mcp.logs().filter((c) => c.logql.includes("passport") && !c.logql.includes(TRACE));
  assert.equal(chat.length, 2, "four slices for the first service, the two calls left for the next ones");
});

test("lookup: timeouts are not retried and two in a row stop it; a limit error stops at once", async () => {
  const timeout = fake(() => new Error("mcp tool call timed out"));
  await assert.rejects(lookupLogs(timeout, FIND, deps()), /timed out/);
  assert.equal(timeout.logs().length, 2);
  const limit = fake(() => new Error("the query would read too many bytes (limit exceeded)"));
  await assert.rejects(lookupLogs(limit, FIND, deps()), /too many bytes/);
  assert.equal(limit.logs().length, 1);
  await assert.rejects(lookupLogs(fake(() => new Error("401 unauthorized")), FIND, deps()), /401/);
});

test("lookup: heavy streams get half the window, or no query at all", async () => {
  const half = fake(() => stream(CLOSED), (c) => (c.to - c.from > 5 * 60_000 ? MAX_BYTES + 1 : 1));
  const found = await lookupLogs(half, FIND, deps());
  assert.ok(half.logs().filter((c) => !c.logql.includes(TRACE)).every((c) => c.to - c.from <= 5 * 60_000));
  assert.ok(found.gaps.some((g) => /5 phút đầu/.test(g)));
  const heavy = fake(() => stream(CLOSED), () => MAX_BYTES + 1);
  assert.ok((await lookupLogs(heavy, FIND, deps())).gaps.length > 0);
  assert.equal(heavy.logs().length, 0);
});

test("lookup: cached windows and a shared budget cost nothing more; every call is audited", async () => {
  const mcp = fake(() => EMPTY);
  const cache = new Map();
  const audit: AuditEntry[] = [];
  const budget = budgetFor("test-session");
  const first = deps({ cache, budget, audit: (e) => audit.push(e) });
  await lookupLogs(mcp, FIND, first);
  assert.equal(audit.length, mcp.calls.length);
  await lookupLogs(mcp, FIND, first);
  assert.equal(mcp.logs().length, 6, "same question answered from the cache");
  const other = await lookupLogs(mcp, { ...FIND, find: [OTHER] }, first);
  assert.equal(mcp.logs().length, 6, "budget of the conversation is spent");
  assert.ok(other.gaps.some((g) => /hết ngân sách/.test(g)));
});

test("gate: one call at a time", async () => {
  const gate = createGate(0);
  let running = 0;
  let most = 0;
  await Promise.all([1, 2, 3].map(() => gate(async () => {
    most = Math.max(most, ++running);
    await new Promise((done) => setTimeout(done, 5));
    running -= 1;
  })));
  assert.equal(most, 1);
});

test("lookup: a word needs a tenant and stands alone; unknown services and injected text are refused", async () => {
  const mcp = fake(() => EMPTY);
  const at = "2026-12-16T03:00:00Z";
  await assert.rejects(lookupLogs(mcp, { ...FIND, find: ["register_or_search_start"], at }, deps()), /cid/);
  await assert.rejects(lookupLogs(mcp, { ...FIND, find: ["conversation closed", CONV], cid: "4650", at }, deps()), /dấu cách/);
  await assert.rejects(lookupLogs(mcp, { ...FIND, cid: '1" | x' }, deps()), /cid/);
  await assert.rejects(lookupLogs(mcp, { ...FIND, service: ["cs-chat-storage-svc"] }, deps()), /không tra được/);
  assert.equal(mcp.calls.length, 0);
  await lookupLogs(mcp, { ...FIND, find: ['abc" | drop'], cid: "4650", at }, deps());
  assert.ok(mcp.logs()[0]!.logql.includes('|= "abc\\" | drop" |= "4650"'));
});

test("lookup: a cid search never returns another tenant's line; the request's trace is followed, not trace_id", async () => {
  const other = "error passport failed cid=2588 caller=x trace=aa036c0eeaa9146508334ca5bccd35a1";
  const unnamed = "error rpc status_error method=/x trace=aa036c0eeaa9146508334ca5bccd35a1";
  const own = `error rpc status_error cid=4650 trace_id=${"b".repeat(32)} trace=${TRACE}`;
  const mcp = fake((c) => (c.logql.includes(TRACE) ? stream(own) : stream(other, unnamed, own)));
  const found = await lookupLogs(mcp, { ...FIND, find: ["status_error"], cid: "4650", at: "2026-12-16T03:00:00Z" }, deps());
  assert.ok(found.rows.length > 0);
  assert.ok(found.rows.every((r) => /cid=4650/.test(r.text) && r.trace === TRACE), "nothing of cid 2588 or without a cid");
});

test("lines: plumbing dropped, PII redacted", () => {
  const out = compactLine(JSON.stringify({ content: "tcg_auth_success", customer_name: "01779982706", client_ip: "1.2.3.4", span: "a", email: "a@b.co" }));
  assert.match(out, /tcg_auth_success/);
  assert.ok(!/01779982706|1\.2\.3\.4|a@b\.co|span/.test(out), out);
});

test("branch: an event long after creation still reaches the evidence, ahead of routine errors", async () => {
  const noise = Array.from({ length: 30 }, (_, i) => `x\t error \tpending version changed before clear n=${i} ${"y".repeat(150)}`);
  const mcp = fake((c) => (c.logql.includes(TRACE) ? EMPTY : c.from < Date.parse("2026-12-16T03:34:00Z") ? stream(...noise) : stream(CLOSED)));
  const branch = grafanaBranch(mcp, { ...deps(), pickRepos: async () => [{ id: "cs-chat-rpc" }] });
  const [finding] = (await branch.run({ messages: [{ content: CONV, deleted: false, createdAt: "2026-12-16T04:00:00Z" }], signal: new AbortController().signal } as never)) as { excerpt: string }[];
  assert.match(finding!.excerpt, /conversation closed/);
  assert.ok(finding!.excerpt.length <= 3_000);
  assert.match(finding!.excerpt, /không đưa vào đây/);
});

test("map and branch: services come from the picked repos; the old system is never searched", async () => {
  assert.deepEqual(Object.keys(MAP.services).sort(), [...GRAFANA_SERVICES].sort());
  assert.deepEqual(servicesFor([{ id: "cs-frontend" }, { id: "cra-chat-bubble" }]), []);
  assert.deepEqual(servicesFor([{ id: "wellytalk-monorepo" }]), ["cs-agent-rpc", "cs-visitor-rpc"]);
  assert.deepEqual(servicesFor([{ id: "wellytalk-monorepo" }, { id: "cs-chat-rpc" }]), ["cs-chat-rpc"]);

  const ctx = (content: string) => ({ messages: [{ content, deleted: false, createdAt: "2026-12-16T04:00:00Z" }], signal: new AbortController().signal }) as never;
  const mcp = fake(() => stream(CLOSED));
  const branch = grafanaBranch(mcp, { ...deps(), pickRepos: async () => [{ id: "cs-agent-rpc" }] });
  const [finding] = (await branch.run(ctx(`xem ${CONV} giúp`))) as { excerpt: string; environment: string }[];
  assert.match(finding!.excerpt, /conversation closed/);
  assert.equal(finding!.environment, "prod");
  const before = mcp.calls.length;
  assert.deepEqual(await branch.run(ctx("không có id")), []);
  for (const pickRepos of [async () => [{ id: "cs-frontend" }], undefined]) {
    await assert.rejects(grafanaBranch(mcp, { ...deps(), pickRepos }).run(ctx(CONV)), /không tra Grafana/);
  }
  assert.equal(mcp.calls.length, before);
});

const said = (content: string, createdAt = "2026-12-14T03:00:00Z") => ({ content, deleted: false, createdAt, resources: [] }) as never;

test("report: cid and clock times; yesterday and later-than-sent move to the day before; dates are left alone", () => {
  assert.equal(reportedCid([said("cid 4650 báo lỗi"), said("x")]), "4650");
  assert.equal(reportedCid([said("company id: 77")]), "77");
  assert.equal(reportedCid([said("không có")]), undefined);
  // sent 2026-12-14 10:00 +07
  assert.deepEqual(reportedTimes([said("Reported yesterday: 17:36 and 18:24, 17:36 again")]), ["2026-12-13T17:36:00+07:00", "2026-12-13T18:24:00+07:00"]);
  assert.deepEqual(reportedTimes([said("1. 17:36: After receiving; 2. 18:24: While")]), ["2026-12-13T17:36:00+07:00", "2026-12-13T18:24:00+07:00"]);
  assert.deepEqual(reportedTimes([said("lỗi lúc 17:36")]), ["2026-12-13T17:36:00+07:00"]);
  assert.deepEqual(reportedTimes([said("lỗi lúc 09:30")]), ["2026-12-14T09:30:00+07:00"]);
  assert.deepEqual(reportedTimes([said("at 2026-12-13 17:36 ok, v1.2.3, 12345:67")]), []);
});

test("plan: a cid and a time are enough for the grafana branch; neither alone is", () => {
  const plan = (text: string) => planBranches({ incident: { project: { status: "unresolved" } } as never, messages: [said(text)], prdMapped: false, sourceReady: false }).some((p) => p.branch === "grafana");
  assert.equal(plan("cid 4650 lỗi lúc 17:36"), true);
  assert.equal(plan("cid 4650 lỗi"), false);
  assert.equal(plan("lỗi lúc 17:36"), false);
});

test("log query: only listed services and one-word, specific terms are accepted", () => {
  const ok = acceptLogQuery('{"services":["cs-agent-rpc","nope"],"terms":["GetBusinessRecords","timeout","two words","status_error"],"confidence":0.8}');
  assert.deepEqual(ok, { services: ["cs-agent-rpc"], terms: ["GetBusinessRecords"] });
  assert.equal(acceptLogQuery('{"services":["cs-agent-rpc"],"terms":[],"confidence":0.9}'), undefined);
  assert.equal(acceptLogQuery('{"services":["cs-agent-rpc"],"terms":["GetBusinessRecords"],"confidence":0.2}'), undefined);
  assert.equal(acceptLogQuery("không biết"), undefined);
  const made = '{"services":["cs-agent-rpc"],"terms":["listMessages","GetBusinessRecords"],"confidence":0.9}';
  assert.deepEqual(acceptLogQuery(made, new Set(["GetBusinessRecords"])), { services: ["cs-agent-rpc"], terms: ["GetBusinessRecords"] });
  assert.equal(acceptLogQuery('{"services":["cs-agent-rpc"],"terms":["listMessages"],"confidence":0.9}', new Set(["GetBusinessRecords"])), undefined);
});

test("proto methods: GetBusinessRecords is a real method when proto-repo is on this machine", () => {
  const methods = loadRpcMethods();
  if (methods) assert.ok(methods.has("GetBusinessRecords") && !methods.has("listMessages"));
});

test("branch: a tenant and a time without an id are searched by method name, then the nearest requests are followed", async () => {
  const permission = `permission.gateway_allowed cid=4650 method=/csagentrpc.CsAgentRpc/GetBusinessRecords trace=${TRACE}`;
  const failed = `rpc status_error method=/csagentrpc.CsAgentRpc/GetBusinessRecords error_code=21404 duration_ms=10028 trace=${TRACE}`;
  const leaked = "permission.gateway_allowed cid=2588 method=/x trace=ffffffffffffffffffffffffffffffff";
  const mcp = fake((c) => (c.logql.includes(TRACE) ? stream(permission, failed) : stream(permission, leaked)));
  const pickQuery = async () => ({ services: ["cs-agent-rpc"], terms: ["GetBusinessRecords"] });
  const ctx = (content: string) => ({ messages: [said(content)], signal: new AbortController().signal }) as never;
  const branch = grafanaBranch(mcp, { ...deps(), pickQuery });
  const found = (await branch.run(ctx("cid 4650: yesterday 17:36 and 18:24 errors"))) as { excerpt: string; reference: string }[];
  assert.equal(found.length, 2, "one finding per reported time");
  assert.match(found[0]!.excerpt, /error_code=21404/);
  assert.ok(!/cid=2588/.test(found[0]!.excerpt));
  assert.ok(mcp.logs().every((c) => !c.logql.includes(TRACE) || !c.logql.includes('"4650"')), "a followed request is not filtered by tenant");
  assert.ok(mcp.logs().length <= 6 + 2, "one budget for the whole report");
  // nothing to search for: not guessed
  await assert.rejects(grafanaBranch(mcp, deps()).run(ctx("cid 4650: 17:36")), /không tra Grafana/);
  assert.deepEqual(await branch.run(ctx("lỗi chung chung")), []);
});

test("branch: id khách dán là visitor_uid thì tra tiếp conv_id trong log của nó, chung một ngân sách", async () => {
  const visitor = CONV;
  const conv = "2133040990120821763";
  const read = `x\t info \thydrate message read state\tvisitor_uid=${visitor}\tconv_id=${conv}\tcurrent_agent_uid=1980`;
  const closed = `x\t info \tconversation closed\tagent_uid=1980\tconv_id=${conv}`;
  const mcp = fake((c) => (c.logql.includes(conv) ? stream(closed) : c.logql.includes(visitor) ? stream(read) : EMPTY));
  const branch = grafanaBranch(mcp, { ...deps(), pickRepos: async () => [{ id: "cs-chat-rpc" }] });
  const run = (content: string) => branch.run({ messages: [{ content, deleted: false, createdAt: "2026-12-16T04:00:00Z" }], signal: new AbortController().signal } as never) as Promise<{ excerpt: string; reference: string }[]>;
  const [finding] = await run(`conversation ID: ${visitor}, đóng lúc 2026-12-16 11:37+08:00`);
  assert.match(finding!.excerpt, new RegExp(`trỏ tới conv_id ${conv}`));
  assert.match(finding!.excerpt, /conversation closed.*agent_uid=1980/);
  assert.match(finding!.reference, new RegExp(conv));
  assert.ok(mcp.logs().length <= 10, "không vượt ngân sách của một báo lỗi");

  const row = (text: string) => ({ time: "t", namespace: "n", text });
  assert.deepEqual(linkedConversations([row(`conv_id=${conv}`), row(`"conversation_id":"${conv}"`)], [visitor]), [conv]);
  assert.deepEqual(linkedConversations([row(`conv_id=${visitor}`)], [visitor]), []);
  assert.deepEqual(linkedConversations([row(`conv_id=${conv}`), row("conversation closed")], [visitor]), [], "đã thấy sự kiện thì không tốn thêm truy vấn");
});

test("branch: tra tiếp conv_id lỗi thì vẫn giữ dòng đã đọc", async () => {
  const conv = "2133040990120821763";
  const mcp = fake((c) => (c.logql.includes(conv) ? new Error("timeout") : stream(`x\t info \tassign\tvisitor_uid=${CONV}\tconv_id=${conv}`)));
  const branch = grafanaBranch(mcp, { ...deps(), pickRepos: async () => [{ id: "cs-chat-rpc" }] });
  const [finding] = (await branch.run({ messages: [{ content: `${CONV} lúc 2026-12-16 11:37+08:00`, deleted: false, createdAt: "2026-12-16T04:00:00Z" }], signal: new AbortController().signal } as never)) as { excerpt: string }[];
  assert.match(finding!.excerpt, /Chưa đọc được conv_id/);
  assert.match(finding!.excerpt, /assign/);
});

test("cổng mạng trả trang HTML thì dừng ngay và nói rõ, không gọi tiếp", async () => {
  const mcp = fake(() => new Error("Streamable HTTP error: Error POSTing to endpoint: <!DOCTYPE html>\n<html class=\"no-js\">"));
  await assert.rejects(lookupLogs(mcp, FIND, deps()), /cổng mạng trả trang HTML/);
  assert.equal(mcp.logs().length, 1);
});
