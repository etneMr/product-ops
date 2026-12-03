import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";

const MAX_IMAGE_BYTES = 1_500_000;

const CLIPBOARD_SCRIPT = `
function run(argv) {
  ObjC.import("AppKit");
  const out = argv[0];
  const pb = $.NSPasteboard.generalPasteboard;
  const png = pb.dataForType("public.png");
  if (!png.isNil()) {
    png.writeToFileAtomically(out, true);
    return "png";
  }
  const jpeg = pb.dataForType("public.jpeg");
  if (!jpeg.isNil()) {
    jpeg.writeToFileAtomically(out, true);
    return "jpeg";
  }
  const tiff = pb.dataForType("public.tiff");
  if (!tiff.isNil()) {
    tiff.writeToFileAtomically(out + ".tiff", true);
    return "tiff";
  }
  return "none";
}
`;

const inputSchema = z.object({
  source: z.enum(["clipboard", "file"]),
  path: z.string().min(1).optional(),
});

type ReadImageResult = {
  source: "clipboard" | "file";
  path: string;
  mimeType: string;
  imageCount: number;
  error?: string;
};

type ImageContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

type ReadImageOutput =
  | ReadImageResult
  | { content: ImageContent[]; structuredContent: ReadImageResult };

export default defineTool({
  description:
    "Đưa một ảnh local vào lượt chat này. source file đọc path tuyệt đối hoặc file://. source clipboard đọc ảnh đang copy trên macOS. Dùng khi người dùng không gửi được ảnh trong khung chat.",
  inputSchema,
  effect: "read",
  async execute(input): Promise<ReadImageOutput> {
    if (input.source === "clipboard") {
      return readClipboard();
    }
    const located = locate(input.path ?? "");
    if (located.error !== undefined || located.path === undefined) {
      return miss("file", "", located.error ?? "Thiếu đường dẫn ảnh.");
    }
    try {
      const info = await stat(located.path);
      if (!info.isFile()) return miss("file", located.path, "Đường dẫn không phải file ảnh.");
      if (info.size > MAX_IMAGE_BYTES) return miss("file", located.path, "Ảnh lớn hơn 1.5 MB.");
      const bytes = new Uint8Array(await readFile(located.path));
      return packed("file", located.path, bytes);
    } catch {
      return miss("file", located.path, "Không thấy file ảnh này trên máy đang chạy agent.");
    }
  },
});

async function readClipboard(): Promise<ReadImageOutput> {
  if (process.platform !== "darwin") {
    return miss("clipboard", "", "Clipboard ảnh chỉ đọc được trên macOS của máy đang chạy agent.");
  }
  const dir = await mkdtemp(path.join(tmpdir(), "product-ops-clip-"));
  const file = path.join(dir, "clip");
  try {
    const saved = await run("osascript", ["-l", "JavaScript", "-e", CLIPBOARD_SCRIPT, "--", file], 8_000);
    const kind = saved.stdout.trim();
    if (saved.code !== 0 || kind === "none" || kind === "") {
      return miss("clipboard", "", "Clipboard không có ảnh. Hãy copy ảnh rồi gửi lại.");
    }
    const imagePath = kind === "tiff" ? await pngFromTiff(`${file}.tiff`, file) : file;
    const info = await stat(imagePath);
    if (info.size > MAX_IMAGE_BYTES) return miss("clipboard", "", "Ảnh lớn hơn 1.5 MB.");
    const bytes = new Uint8Array(await readFile(imagePath));
    return packed("clipboard", "", bytes);
  } catch {
    return miss("clipboard", "", "Không đọc được ảnh trong clipboard.");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function pngFromTiff(tiffPath: string, pngPath: string): Promise<string> {
  const converted = await run("sips", ["-s", "format", "png", tiffPath, "--out", pngPath], 8_000);
  if (converted.code !== 0) throw new Error("sips failed");
  return pngPath;
}

function packed(source: "clipboard" | "file", filePath: string, bytes: Uint8Array): ReadImageOutput {
  const mimeType = sniff(bytes);
  if (mimeType === undefined) {
    return miss(source, filePath, "File không phải ảnh png, jpeg, gif, hoặc webp.");
  }
  if (bytes.byteLength > MAX_IMAGE_BYTES) return miss(source, filePath, "Ảnh lớn hơn 1.5 MB.");
  const result: ReadImageResult = {
    source,
    path: filePath,
    mimeType,
    imageCount: 1,
  };
  return {
    content: [
      { type: "text", text: JSON.stringify(result) },
      { type: "image", data: Buffer.from(bytes).toString("base64"), mimeType },
    ],
    structuredContent: result,
  };
}

function miss(source: "clipboard" | "file", filePath: string, error: string): ReadImageResult {
  return { source, path: filePath, mimeType: "", imageCount: 0, error };
}

function locate(input: string): { path?: string; error?: string } {
  const trimmed = input.trim();
  if (trimmed === "") return { error: "Thiếu đường dẫn ảnh." };
  if (trimmed.startsWith("file://")) {
    try {
      return { path: fileURLToPath(trimmed) };
    } catch {
      return { error: "Link file:// không hợp lệ." };
    }
  }
  if (trimmed === "~" || trimmed.startsWith("~/")) {
    const home = homedir();
    return { path: trimmed === "~" ? home : path.join(home, trimmed.slice(2)) };
  }
  if (!path.isAbsolute(trimmed)) {
    return { error: "Cần đường dẫn tuyệt đối của file ảnh, hoặc link file://." };
  }
  return { path: trimmed };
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

function run(command: string, args: string[], timeoutMs: number): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("timeout"));
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout });
    });
  });
}
