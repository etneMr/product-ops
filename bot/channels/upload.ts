import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineChannel, GET, POST } from "@grok/agent-sdk/channels";
import * as z from "zod/v4";

const MAX_IMAGE_BYTES = 1_500_000;
const widgetPath = fileURLToPath(new URL("../lib/playground-upload.js", import.meta.url));

const bodySchema = z.object({
  data: z.string().min(1).max(2_100_000),
  mimeType: z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"]),
});

const extensions: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

export default defineChannel({
  routes: [
    GET("/client/:file", {
      querySchema: z.object({}),
      handler(_request, { params }) {
        if (params.file !== "widget.js") return new Response("Not found", { status: 404 });
        return new Response(new Uint8Array(readFileSync(widgetPath)), {
          headers: {
            "content-type": "text/javascript; charset=utf-8",
            "cache-control": "no-store",
          },
        });
      },
    }),
    POST("/save/:slot", {
      bodySchema,
      async handler(_request, { body }) {
        const saved = await saveImage(body.data, body.mimeType);
        if (saved.error !== undefined) return Response.json({ error: saved.error }, { status: 400 });
        return Response.json({ path: saved.path });
      },
    }),
  ],
});

async function saveImage(data: string, claimed: string): Promise<{ path?: string; error?: string }> {
  const bytes = Buffer.from(data, "base64");
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) {
    return { error: "Ảnh lớn hơn 1.5 MB hoặc rỗng." };
  }
  const mimeType = sniff(bytes);
  if (mimeType === undefined || mimeType !== claimed) {
    return { error: "Chỉ nhận ảnh png, jpeg, gif, hoặc webp." };
  }
  const dir = path.join(homedir(), ".config", "product-ops", "uploads");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${randomBytes(8).toString("hex")}.${extensions[mimeType]}`);
  await writeFile(file, bytes, { mode: 0o600 });
  return { path: file };
}

function sniff(bytes: Uint8Array): string | undefined {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "image/gif";
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return undefined;
}
