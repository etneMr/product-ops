import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const marker = "/* product-ops: GET / serves the map board */";
const needle = `        const request = await toFetchRequest(req);
        hostedDeliveryRequest = request.headers.get(HOSTED_DELIVERY_HEADER) === "1";`;
const block = `${marker}
        if (request.method === "GET" || request.method === "HEAD") {
            const incoming = new URL(request.url);
            const pages = { "/": "home", "/phong": "home", "/hoi-thoai": "home", "/prd": "prd", "/token": "token" };
            const page = pages[incoming.pathname];
            if (page) {
                const homeRoute = router.routes.find((entry) => entry.route.method === "GET" && String(entry.route.pattern).endsWith("/v1/channels/map/board/:view"));
                if (homeRoute) {
                    incoming.pathname = String(homeRoute.route.pattern).replace(/:view$/, page);
                    request = new Request(incoming, request);
                }
            }
        }`;
const replacement = `        let request = await toFetchRequest(req);
        hostedDeliveryRequest = request.headers.get(HOSTED_DELIVERY_HEADER) === "1";
        ${block}`;

const require = createRequire(import.meta.url);

let serverPath;
try {
  const pkg = require.resolve("@grok/agent-sdk/package.json");
  serverPath = join(dirname(pkg), "dist/internal/server.js");
} catch {
  process.exit(0);
}

const source = readFileSync(serverPath, "utf8");
if (source.includes('const pages = { "/": "home"')) process.exit(0);
if (source.includes(marker)) {
  const start = source.indexOf(marker);
  const end = source.indexOf("        const requestErrorResponse", start);
  if (end === -1) {
    console.error("patch-root-home: could not find the end of the home rewrite.");
    process.exit(0);
  }
  writeFileSync(serverPath, `${source.slice(0, start)}${block}\n${source.slice(end)}`);
  process.exit(0);
}
if (!source.includes(needle)) {
  console.error("patch-root-home: server.js layout changed; GET / was not wired.");
  process.exit(0);
}
writeFileSync(serverPath, source.replace(needle, replacement));
