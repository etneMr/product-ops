import { defineChannel, GET, POST } from "@grok/agent-sdk/channels";
import * as z from "zod/v4";
import { readAtlasProjects, renderAtlasPage } from "../lib/atlas";
import { readBotRoster } from "../lib/bot-roster";
import { analyzeRepo, readAnalyzedLabels } from "../lib/gitnexus-run";
import { featureKeywords, readRepoIdentity } from "../lib/project-index";
import { renderPrdFilesPage } from "../lib/prd-view";
import { ensurePrdOutline, listSavedPrdFiles, listSavedPrdPaths, loadPrdDigest, parsePrdSource, persistPrdDigest, type PrdFiles } from "../lib/prd-store";
import { omitPrdDocument, omitPrdPage, omitPrdRow, wikiToken } from "../lib/prd-text";
import { suggestMentions } from "../lib/suggest";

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
      }),
      async handler(request, { params, query, host }) {
        const base = new URL(request.url).pathname.replace(/\/v1\/channels\/map\/board\/[^/]+\/?$/, "");
        if (params.view === "prd") {
          await ensurePrdOutline(host.files);
          const files = await listSavedPrdFiles(host.files);
          const requested = query.file?.trim() ?? "";
          const known = requested === "" ? undefined : files.find((file) => file.path === requested);
          const selected = known ?? files[0];
          const markdown = selected === undefined ? "" : ((await host.files.read(selected.path, FILE_SCOPE)) ?? "");
          const html = renderPrdFilesPage({
            playgroundBase: base,
            files,
            selected,
            markdown,
            unknown: requested !== "" && known === undefined,
          });
          return new Response(html, {
            headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
          });
        }
        if (params.view !== "atlas") return new Response("Not found", { status: 404 });
        const loaded = readAtlasProjects(await host.kv.get(CATALOG_KEY));
        await ensurePrdOutline(host.files);
        const digest = await loadPrdDigest(host.files);
        const savedPaths = await listSavedPrdPaths(host.files);
        const html = renderAtlasPage({
          playgroundBase: base,
          data: {
            projects: loaded.projects,
            sources: digest.sources,
            rows: digest.rows,
            savedPaths,
            catalogError: loaded.error,
          },
        });
        return new Response(html, {
          headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
        });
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
