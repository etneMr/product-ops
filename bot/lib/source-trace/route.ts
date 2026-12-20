// Lần từ URL ra code BE: proto-repo (google.api.http) -> service + RPC -> file logic -> lời gọi RPC sang service kế.
// Thuần phần parse; phần đọc repo chỉ dùng runGit chế độ đọc. Tối đa MAX_HOPS nhảy.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { runGit } from "./git";

export const MAX_HOPS = 3;
const MAX_NODES = 6;

export type Route = { service: string; rpc: string; verb: string; path: string };
export type Hop = { service: string; rpc: string; file?: string; line?: number; via: "url" | "call"; from?: string };

/** `rpc X(...) { option (google.api.http) = { post: "/a/{id}" additional_bindings {...} } }`. Pure. */
export function parseProtoRoutes(text: string, service: string): { routes: Route[]; rpcs: string[] } {
  const routes: Route[] = [];
  const rpcs: string[] = [];
  let current: string | undefined;
  for (const line of text.split("\n")) {
    const rpc = /^\s*rpc\s+(\w+)\s*\(/.exec(line)?.[1];
    if (rpc) { current = rpc; rpcs.push(rpc); }
    const http = /^\s*(get|post|put|patch|delete)\s*:\s*"([^"]+)"/.exec(line);
    if (http && current) routes.push({ service, rpc: current, verb: http[1]!.toUpperCase(), path: http[2]! });
  }
  return { routes, rpcs };
}

/** Mẫu `/cs/v1/agent/{uid}` khớp URL thật hoặc URL cũng có `{...}`. Pure. */
export function matchRoute(routes: readonly Route[], url: string, verb?: string): Route[] {
  const clean = url.replace(/\?.*$/, "").replace(/\/+$/, "");
  const seg = (s: string) => s.split("/").filter(Boolean);
  const want = seg(clean);
  return routes.filter((r) => {
    if (verb && r.verb !== verb.toUpperCase()) return false;
    const have = seg(r.path);
    return have.length === want.length && have.every((h, i) => (h.startsWith("{") ? true : want[i]!.startsWith("{") ? true : h === want[i]));
  });
}

export const snake = (rpc: string) => rpc.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2").toLowerCase();
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** `l.svcCtx.PassportClient.UpdateX(` -> {client: "Passport", rpc: "UpdateX"}. Pure. */
export function clientCalls(source: string): { client: string; rpc: string }[] {
  const seen = new Set<string>();
  const out: { client: string; rpc: string }[] = [];
  for (const m of source.matchAll(/\bsvcCtx\.(\w+?)(?:Client)?\.([A-Z]\w+)\(/g)) {
    const key = `${m[1]}.${m[2]}`;
    if (seen.has(key) || /^(Redis|Db|DB|Config|Logger|S3|Kafka)/.test(m[1]!)) continue;
    seen.add(key);
    out.push({ client: m[1]!, rpc: m[2]! });
  }
  return out;
}

export type RouteEnv = {
  /** Cây đã ghim của proto-repo. */
  protoRoot: string;
  /** Cây đã ghim của một service BE theo id (cs-agent-rpc, passport, ...). */
  serviceRoot: (service: string) => Promise<string | undefined>;
};

type ProtoIndex = { routes: Route[]; rpcs: Map<string, string[]> };

export async function indexProto(protoRoot: string): Promise<ProtoIndex> {
  const files = (await runGit(protoRoot, ["ls-files"])).stdout.split("\n").filter((f) => /^[^/]+\/[^/]+\.proto$/.test(f));
  const routes: Route[] = [];
  const rpcs = new Map<string, string[]>();
  for (const f of files) {
    const service = f.split("/")[0]!;
    const parsed = parseProtoRoutes(await readFile(path.join(protoRoot, f), "utf8"), service);
    routes.push(...parsed.routes);
    rpcs.set(service, parsed.rpcs);
  }
  return { routes, rpcs };
}

async function findHandler(root: string, rpc: string): Promise<{ file?: string; line?: number }> {
  const files = (await runGit(root, ["ls-files", "--", "internal/logic"]).catch(() => ({ stdout: "" }))).stdout.split("\n");
  const file = files.find((f) => f.endsWith(`/${snake(rpc)}_logic.go`));
  if (!file) return {};
  const text = await readFile(path.join(root, file), "utf8").catch(() => "");
  const idx = text.split("\n").findIndex((l) => new RegExp(`^func \\(\\w+ \\*\\w+\\) ${rpc}\\(`).test(l));
  return { file, ...(idx >= 0 ? { line: idx + 1 } : {}) };
}

/** URL -> chuỗi nhảy: handler của service nhận URL, rồi các RPC nó gọi sang service khác (tối đa MAX_HOPS nhảy sau handler). */
export async function traceRoute(url: string, env: RouteEnv, verb?: string): Promise<Hop[]> {
  const index = await indexProto(env.protoRoot);
  const first = matchRoute(index.routes, url, verb)[0];
  if (!first) return [];
  const hops: Hop[] = [];
  const visited = new Set<string>();
  let frontier: { service: string; rpc: string; via: Hop["via"]; from?: string }[] = [{ service: first.service, rpc: first.rpc, via: "url" }];
  for (let depth = 0; depth <= MAX_HOPS && frontier.length && hops.length < MAX_NODES; depth++) {
    const next: typeof frontier = [];
    for (const node of frontier) {
      const key = `${node.service}.${node.rpc}`;
      if (visited.has(key) || hops.length >= MAX_NODES) continue;
      visited.add(key);
      const root = await env.serviceRoot(node.service);
      const where = root ? await findHandler(root, node.rpc) : {};
      hops.push({ ...node, ...where });
      if (!root || !where.file || depth === MAX_HOPS) continue;
      const source = await readFile(path.join(root, where.file), "utf8").catch(() => "");
      for (const call of clientCalls(source)) {
        const owners = [...index.rpcs].filter(([svc, list]) => svc !== node.service && list.includes(call.rpc));
        const owner = owners.length === 1 ? owners[0]![0] : owners.find(([svc]) => norm(svc).includes(norm(call.client)))?.[0];
        if (owner) next.push({ service: owner, rpc: call.rpc, via: "call", from: key });
      }
    }
    frontier = next;
  }
  return hops;
}

export function formatHops(url: string, hops: readonly Hop[]): string {
  if (hops.length === 0) return `Không thấy ${url} trong proto-repo.`;
  return [
    `Đường đi của ${url}:`,
    ...hops.map((h) => `- ${h.via === "url" ? "URL → " : `${h.from} → `}${h.service}.${h.rpc}${h.file ? ` (${h.file}${h.line ? `:${h.line}` : ""})` : " (không thấy file logic)"}`),
  ].join("\n");
}
