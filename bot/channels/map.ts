import { defineChannel, GET, POST } from "@grok/agent-sdk/channels";
import * as z from "zod/v4";
import { readAtlasProjects } from "../lib/atlas";
import { listBots, readAgentResult, readBotRoster, readContinuationToken, readSessionTrails, readTalk } from "../lib/bot-roster";
import { redirectPath, renderPrdBoard, renderRoomBoard, renderTokenBoard } from "../lib/dashboard";
import { loadRoomCards } from "../lib/room-card";
import { labelKey } from "../lib/room-mark";
import { loadUsageIndex } from "../lib/usage-index";
import { analyzeRepo, readAnalyzedLabels } from "../lib/gitnexus-run";
import { featureKeywords, readRepoIdentity } from "../lib/project-index";
import { ensurePrdOutline, listSavedPrdFiles, loadPrdDigest, parsePrdSource, persistPrdDigest, type PrdFiles } from "../lib/prd-store";
import { omitPrdDocument, omitPrdPage, omitPrdRow, wikiToken } from "../lib/prd-text";
import { suggestMentions } from "../lib/suggest";
import { approveBundle, draftBundle, listCases, listPlans, markPlanDone, openPlan } from "../lib/plan-store";
import { benchMessage } from "../lib/bench";
import { readSessionTrace, saveCase } from "../lib/trace-log";

const CATALOG_KEY = "projects/catalog";
const FILE_SCOPE = { scope: "deployment" as const };

const removeBody = z.object({
  id: z.string().min(1).max(500),
});

const indexBody = z.object({
  all: z.boolean().optional(),
  ids: z.array(z.string().min(1).max(200)).max(500).optional(),
});

export default defineChannel({
  routes: [
    GET("/board/:view", {
      querySchema: z.object({
        file: z.string().max(180).optional(),
        id: z.string().max(80).optional(),
        rebuild: z.string().optional(),
      }),
      async handler(request, { params, query, host }) {
        const base = new URL(request.url).pathname.replace(/\/v1\/channels\/map\/board\/[^/]+\/?$/, "");
        const view = params.view;
        if (view === "atlas" || view === "relay") return redirectPath("/");
        if (view === "home" || view === "room" || view === "phong" || view === "hoi-thoai") {
          const html = renderRoomBoard({
            base,
            cards: await loadRoomCards(host.kv, listBots()),
            sessions: await readSessionTrails(),
            selected: query.id,
          });
          return htmlResponse(html);
        }
        if (view === "prd") {
          await ensurePrdOutline(host.files);
          const files = await listSavedPrdFiles(host.files);
          const requested = query.file?.trim() ?? "";
          const known = requested === "" ? undefined : files.find((file) => file.path === requested);
          const selectedFile = known ?? files[0];
          const markdown = selectedFile === undefined ? "" : ((await host.files.read(selectedFile.path, FILE_SCOPE)) ?? "");
          const html = renderPrdBoard({
            base,
            files,
            selected: selectedFile,
            markdown,
            unknown: requested !== "" && known === undefined,
          });
          return htmlResponse(html);
        }
        if (view === "token") {
          const html = renderTokenBoard({
            base,
            usage: await loadUsageIndex(
              {
                get: (key) => host.kv.get(key),
                put: (key, value) => host.kv.put(key, value),
              },
              query.rebuild === "1",
            ),
          });
          return htmlResponse(html);
        }
        return new Response("Not found", { status: 404 });
      },
    }),
    GET("/trail", {
      querySchema: z.object({}),
      async handler() {
        return Response.json({ sessions: await readSessionTrails() }, { headers: { "cache-control": "no-store" } });
      },
    }),
    GET("/talk", {
      querySchema: z.object({
        session: z.string().max(80).optional(),
      }),
      async handler(_request, { query }) {
        const session = query.session?.trim() ?? "";
        if (session === "") return Response.json({ id: "", items: [], waiting: false }, { headers: { "cache-control": "no-store" } });
        const talk = await readTalk(session);
        if (talk === undefined) return Response.json({ error: "Không có phiên này." }, { status: 404 });
        return Response.json(talk, { headers: { "cache-control": "no-store" } });
      },
    }),
    POST("/stop", {
      bodySchema: z.object({
        session: z.string().trim().regex(/^ses_[A-Za-z0-9]+$/),
      }),
      async handler(request, { body }) {
        if (!sameOrigin(request)) return Response.json({ error: "Sai origin." }, { status: 403 });
        const sent = await stopTalk(request, body.session);
        return Response.json(sent.body, { status: sent.status, headers: { "cache-control": "no-store" } });
      },
    }),
    POST("/talk", {
      bodySchema: z.object({
        message: z.string().trim().min(1).max(20000),
        session: z.string().trim().max(80).optional(),
      }),
      async handler(request, { body }) {
        if (!sameOrigin(request)) return Response.json({ error: "Sai origin." }, { status: 403 });
        const sent = await sendTalk(request, body.message, body.session);
        return Response.json(sent.body, { status: sent.status, headers: { "cache-control": "no-store" } });
      },
    }),
    GET("/turn", {
      querySchema: z.object({
        session: z.string().max(80),
        agent: z.string().max(80),
      }),
      async handler(_request, { query }) {
        return Response.json(await readAgentResult(query.session, query.agent), { headers: { "cache-control": "no-store" } });
      },
    }),
    GET("/trace", {
      querySchema: z.object({
        session: z.string().max(80),
      }),
      async handler(_request, { query }) {
        const trace = await readSessionTrace(query.session);
        if (trace === undefined) return Response.json({ error: "Không có phiên này." }, { status: 404 });
        return Response.json(trace, { headers: { "cache-control": "no-store" } });
      },
    }),
    POST("/case", {
      bodySchema: z.object({
        session: z.string().trim().regex(/^ses_[A-Za-z0-9]+$/),
        turn: z.number().int().min(1).max(50),
        scope: z.enum(["agent", "session"]),
        agent: z.string().trim().regex(/^[a-z0-9-]+$/).max(80).optional(),
        grade: z.number().int().min(1).max(5),
        note: z.string().max(2000).optional(),
        wish: z.string().max(2000).optional(),
      }),
      async handler(request, { body }) {
        if (!sameOrigin(request)) return Response.json({ error: "Sai origin." }, { status: 403 });
        const note = body.note?.trim() ?? "";
        if (body.grade <= 3 && note === "") return Response.json({ error: "Điểm từ 1 đến 3 cần một dòng điểm sai." }, { status: 400 });
        if (body.scope === "agent") {
          if (body.agent === undefined || !listBots().some((bot) => bot.id === body.agent)) {
            return Response.json({ error: "Không có agent này." }, { status: 404 });
          }
        }
        const saved = await saveCase({
          scope: body.scope,
          agent: body.agent ?? "",
          sessionId: body.session,
          turn: body.turn,
          grade: body.grade,
          note,
          wish: body.wish?.trim() ?? "",
        });
        if ("error" in saved) return Response.json({ error: saved.error }, { status: 404 });
        return Response.json(saved);
      },
    }),
    GET("/cases", {
      querySchema: z.object({
        agent: z.string().trim().regex(/^[a-z0-9-]+$/).max(80),
        all: z.string().optional(),
      }),
      async handler(_request, { query }) {
        if (!listBots().some((bot) => bot.id === query.agent) || query.agent === "tuner") {
          return Response.json({ error: "Không có agent này." }, { status: 404 });
        }
        const notes = await listCases(query.agent, query.all === "1");
        const open = await openPlan(query.agent);
        return Response.json({ notes, openPlan: open?.path ?? "" }, { headers: { "cache-control": "no-store" } });
      },
    }),
    GET("/plans", {
      querySchema: z.object({
        all: z.string().optional(),
      }),
      async handler(_request, { query }) {
        const plans = await listPlans(query.all === "1");
        return Response.json({ plans }, { headers: { "cache-control": "no-store" } });
      },
    }),
    POST("/plan", {
      bodySchema: z.object({
        agent: z.string().trim().regex(/^[a-z0-9-]+$/).max(80),
        paths: z.array(z.string().trim().max(180)).min(1).max(20),
      }),
      async handler(request, { body }) {
        if (!sameOrigin(request)) return Response.json({ error: "Sai origin." }, { status: 403 });
        const draft = await draftBundle(body.agent, body.paths);
        if ("error" in draft) return Response.json({ error: draft.error }, { status: 400 });
        const sent = await sendTalk(request, benchMessage("tuner", draft.body), undefined);
        if (!sent.body.ok || sent.body.sessionId === undefined) {
          return Response.json({ error: sent.body.error || "Chưa lập được plan." }, { status: sent.status });
        }
        return Response.json({ ok: true, sessionId: sent.body.sessionId, file: draft.file, replaces: draft.replaces });
      },
    }),
    POST("/plan/approve", {
      bodySchema: z.object({
        file: z.string().trim().max(180),
      }),
      async handler(request, { body }) {
        if (!sameOrigin(request)) return Response.json({ error: "Sai origin." }, { status: 403 });
        const next = await approveBundle(body.file);
        if ("error" in next) return Response.json({ error: next.error }, { status: 400 });
        const sent = await sendTalk(request, benchMessage("tuner", next.body), undefined);
        if (!sent.body.ok || sent.body.sessionId === undefined) {
          return Response.json({ error: sent.body.error || "Chưa duyệt được plan." }, { status: sent.status });
        }
        return Response.json({ ok: true, sessionId: sent.body.sessionId, file: next.file });
      },
    }),
    POST("/plan/done", {
      bodySchema: z.object({
        file: z.string().trim().max(180),
      }),
      async handler(request, { body }) {
        if (!sameOrigin(request)) return Response.json({ error: "Sai origin." }, { status: 403 });
        const done = await markPlanDone(body.file);
        if ("error" in done) return Response.json({ error: done.error }, { status: 400 });
        return Response.json(done);
      },
    }),
    POST("/label", {
      bodySchema: z.object({
        id: z.string().trim().min(1).max(80),
        label: z.string().trim().max(80),
      }),
      async handler(request, { body, host }) {
        if (!sameOrigin(request)) return Response.json({ error: "Sai origin." }, { status: 403 });
        const known = listBots().find((bot) => bot.id === body.id);
        if (known === undefined) return Response.json({ error: "Không có agent này." }, { status: 404 });
        if (body.label === "" || body.label === known.label) {
          await host.kv.delete(labelKey(body.id));
          return Response.json({ label: known.label });
        }
        await host.kv.put(labelKey(body.id), { label: body.label });
        return Response.json({ label: body.label });
      },
    }),
    GET("/bots", {
      querySchema: z.object({}),
      async handler() {
        return Response.json({ bots: await readBotRoster() }, { headers: { "cache-control": "no-store" } });
      },
    }),
    GET("/suggest", {
      querySchema: z.object({
        q: z.string().max(80).optional(),
      }),
      async handler(_request, { query, host }) {
        const loaded = readAtlasProjects(await host.kv.get(CATALOG_KEY));
        if (loaded.error !== undefined) return Response.json({ error: loaded.error }, { status: 500 });
        await ensurePrdOutline(host.files);
        const digest = await loadPrdDigest(host.files);
        const items = suggestMentions({
          query: query.q ?? "",
          projects: loaded.projects,
          rows: digest.rows,
        });
        return Response.json({ items });
      },
    }),
    POST("/index", {
      bodySchema: indexBody,
      async handler(_request, { body, host }) {
        const ids = body.all === true ? "all" : body.ids;
        if (ids === undefined || (Array.isArray(ids) && ids.length === 0)) {
          return Response.json({ error: "Chọn ít nhất một dự án, hoặc index toàn bộ." }, { status: 400 });
        }
        const result = await indexProjects(host.kv, ids);
        if (result.error !== undefined) return Response.json({ error: result.error }, { status: result.status });
        return Response.json({
          indexed: result.indexed,
          missing: result.missing,
          failed: result.failed,
          graphed: result.graphed,
        });
      },
    }),
    POST("/remove/:kind", {
      bodySchema: removeBody,
      async handler(_request, { params, body, host }) {
        if (params.kind === "project") {
          const removed = await removeProject(host.kv, body.id);
          if (removed.error !== undefined) return Response.json({ error: removed.error }, { status: removed.status });
          return Response.json({ removed: true, kind: "project", id: body.id });
        }
        if (params.kind === "prd") {
          const removed = await removePrd(host.files, body.id);
          if (removed.error !== undefined) return Response.json({ error: removed.error }, { status: removed.status });
          return Response.json({ removed: true, kind: "prd", id: body.id });
        }
        if (params.kind === "prd-doc") {
          const removed = await removePrdDocument(host.files, body.id);
          if (removed.error !== undefined) return Response.json({ error: removed.error }, { status: removed.status });
          return Response.json({ removed: true, kind: "prd-doc", id: body.id });
        }
        return Response.json({ error: "Không có loại chỉ mục này." }, { status: 404 });
      },
    }),
  ],
});

async function indexProjects(
  kv: { get(key: string): Promise<unknown>; put(key: string, value: never): Promise<void> },
  ids: string[] | "all",
): Promise<{
  indexed: number;
  missing: string[];
  failed: string[];
  graphed: number;
  error?: string;
  status: number;
}> {
  const value = await kv.get(CATALOG_KEY);
  if (value === undefined) {
    return { indexed: 0, missing: [], failed: [], graphed: 0, error: "Chưa có dự án trong chỉ mục.", status: 404 };
  }
  if (!isRecord(value) || !Array.isArray(value.projects)) {
    return { indexed: 0, missing: [], failed: [], graphed: 0, error: "Kho dự án đã lưu không đọc được.", status: 500 };
  }
  const loaded = readAtlasProjects(value);
  if (loaded.error !== undefined) {
    return { indexed: 0, missing: [], failed: [], graphed: 0, error: loaded.error, status: 500 };
  }
  const wanted = ids === "all" ? loaded.projects : loaded.projects.filter((project) => ids.includes(project.id));
  const missing = ids === "all" ? [] : ids.filter((id) => !loaded.projects.some((project) => project.id === id));
  let indexed = 0;
  let graphed = 0;
  const failed: string[] = [];
  for (const project of wanted) {
    const record = value.projects.find((entry) => isRecord(entry) && entry.id === project.id);
    if (!isRecord(record)) {
      failed.push(project.name);
      continue;
    }
    const identity = await readRepoIdentity(project.path);
    if (identity === undefined) {
      missing.push(project.name);
      continue;
    }
    const analyzed = await analyzeRepo(project.path);
    if (!analyzed.ok) {
      failed.push(`${project.name}: ${analyzed.error}`);
      continue;
    }
    const graph = await readAnalyzedLabels(project.path);
    if (!graph.saved) {
      failed.push(`${project.name}: không đọc được cụm từ graph.`);
      continue;
    }
    record.keywords = featureKeywords(graph.labels);
    record.graph = graph.labels;
    record.graphNote = graph.note;
    record.indexedAt = new Date().toISOString();
    record.name = identity.name;
    if (identity.remote !== "") record.remote = identity.remote;
    indexed += 1;
    if (graph.labels.length > 0) graphed += 1;
    await kv.put(CATALOG_KEY, value as never);
  }
  return { indexed, missing, failed, graphed, status: 200 };
}

async function removeProject(
  kv: { get(key: string): Promise<unknown>; put(key: string, value: never): Promise<void> },
  id: string,
): Promise<{ error?: string; status: number }> {
  const value = await kv.get(CATALOG_KEY);
  if (value === undefined) return { error: "Không thấy dự án trong chỉ mục.", status: 404 };
  if (!isRecord(value) || !Array.isArray(value.projects)) {
    return { error: "Kho dự án đã lưu không đọc được.", status: 500 };
  }
  const projects = value.projects.filter((item) => !isRecord(item) || item.id !== id);
  if (projects.length === value.projects.length) return { error: "Không thấy dự án trong chỉ mục.", status: 404 };
  await kv.put(CATALOG_KEY, { projects } as never);
  return { status: 200 };
}

async function removePrd(files: PrdFiles, id: string): Promise<{ error?: string; status: number }> {
  const next = omitPrdRow(await loadPrdDigest(files), id);
  if (next === undefined) return { error: "Không thấy yêu cầu trong bảng PRD.", status: 404 };
  await persistPrdDigest(files, next);
  return { status: 200 };
}

const SOURCE_FILE = /^prd\/sources\/[A-Za-z0-9]{8,80}\.md$/;
const PAGE_INDEX = /^prd\/pages\/[A-Za-z0-9]{8,80}\/index\.md$/;

async function removePrdDocument(files: PrdFiles, id: string): Promise<{ error?: string; status: number }> {
  const loaded = await loadPrdDigest(files);
  if (SOURCE_FILE.test(id) || PAGE_INDEX.test(id)) {
    const markdown = (await files.read(id, FILE_SCOPE)) ?? "";
    if (markdown.trim() === "") return { error: "Không thấy tài liệu đã lưu.", status: 404 };
    const header = parsePrdSource(markdown);
    const next = omitPrdPage(loaded, { token: wikiToken(header.url), title: header.title });
    if (next === undefined) {
      await files.remove(id, FILE_SCOPE);
      return { status: 200 };
    }
    await persistPrdDigest(files, next);
    return { status: 200 };
  }
  const next = omitPrdDocument(loaded, id);
  if (next === undefined) return { error: "Không thấy tài liệu này trong bảng PRD.", status: 404 };
  await persistPrdDigest(files, next);
  return { status: 200 };
}

function htmlResponse(html: string): Response {
  return new Response(html, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) return true;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

async function stopTalk(request: Request, session: string): Promise<{ status: number; body: { ok: boolean; interrupted?: boolean; error?: string } }> {
  const url = new URL(request.url);
  const base = url.pathname.replace(/\/v1\/channels\/map\/stop\/?$/, "");
  const headers: Record<string, string> = { "content-type": "application/json" };
  const cookie = request.headers.get("cookie");
  const authorization = request.headers.get("authorization");
  if (cookie !== null) headers.cookie = cookie;
  if (authorization !== null) headers.authorization = authorization;
  let response: Response;
  try {
    response = await fetch(`${url.origin}${base}/v1/session/${session}/stop`, { method: "POST", headers, body: "{}" });
  } catch {
    return { status: 502, body: { ok: false, error: "Chưa dừng được." } };
  }
  const result = (await response.json().catch(() => ({}))) as { interrupted?: boolean; message?: string };
  if (!response.ok) return { status: response.status, body: { ok: false, error: result.message || "Chưa dừng được." } };
  return { status: 200, body: { ok: true, interrupted: result.interrupted === true } };
}

async function sendTalk(request: Request, message: string, session: string | undefined): Promise<{ status: number; body: { ok: boolean; sessionId?: string; error?: string } }> {
  const url = new URL(request.url);
  const base = url.pathname.replace(/\/v1\/channels\/map\/.*$/, "");
  const headers: Record<string, string> = { "content-type": "application/json" };
  const cookie = request.headers.get("cookie");
  const authorization = request.headers.get("authorization");
  if (cookie !== null) headers.cookie = cookie;
  if (authorization !== null) headers.authorization = authorization;
  let target = `${url.origin}${base}/v1/session`;
  let payload: { message: string; continuationToken?: string } = { message };
  if (session !== undefined && session !== "") {
    const token = await readContinuationToken(session);
    if (token === undefined) return { status: 404, body: { ok: false, error: "Phiên này không nhận tin tiếp." } };
    target = `${target}/${session}`;
    payload = { message, continuationToken: token };
  }
  let response: Response;
  try {
    response = await fetch(target, { method: "POST", headers, body: JSON.stringify(payload) });
  } catch {
    return { status: 502, body: { ok: false, error: "Chưa gửi được." } };
  }
  const result = (await response.json().catch(() => ({}))) as { sessionId?: string; message?: string };
  if (!response.ok || typeof result.sessionId !== "string") {
    return { status: response.status, body: { ok: false, error: result.message || "Chưa gửi được." } };
  }
  return { status: 200, body: { ok: true, sessionId: result.sessionId } };
}
