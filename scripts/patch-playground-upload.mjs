import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const tag = '<script src="../v1/channels/upload/client/widget.js"></script>';
const require = createRequire(import.meta.url);

let indexPath;
try {
  const pkg = require.resolve("@grok/agent-sdk/package.json");
  indexPath = join(dirname(pkg), "dist/playground/index.html");
} catch {
  process.exit(0);
}

const html = readFileSync(indexPath, "utf8");
if (html.includes(tag) || !html.includes("</body>")) process.exit(0);
writeFileSync(indexPath, html.replace("</body>", `    ${tag}\n  </body>`));
