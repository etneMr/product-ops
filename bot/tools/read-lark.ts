import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";

const PORT = 9333;
const MAX_CHARS = 60_000;
const MAX_IMAGES = 3;
const MIN_IMAGE_EDGE = 80;
const MAX_IMAGE_CHARS = 700_000;

type ContentImage = {
  index: number;
  alt: string;
  width: number;
  height: number;
  partial: boolean;
};

type CapturedImage = ContentImage & {
  data: string;
  mimeType: "image/jpeg";
};

type ReadLarkResult = {
  url: string;
  ok: boolean;
  needsLogin: boolean;
  title: string;
  truncated: boolean;
  text: string;
  imageCount: number;
  images: ContentImage[];
  error?: string;
};

type LarkContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

type ReadLarkOutput =
  | ReadLarkResult
  | { content: LarkContent[]; structuredContent: ReadLarkResult };

type CdpTarget = {
  type?: string;
  url?: string;
  webSocketDebuggerUrl?: string;
};

type PageRead = {
  href: string;
  needsLogin: boolean;
  title: string;
  text: string;
  images: CapturedImage[];
};

function empty(url: string, error: string, needsLogin = false): ReadLarkResult {
  return {
    url,
    ok: false,
    needsLogin,
    title: "",
    truncated: false,
    text: "",
    imageCount: 0,
    images: [],
    error,
  };
}

function profileDir(): string {
  return path.join(homedir(), ".config", "product-ops", "lark-profile");
}

function chromePath(): string | undefined {
  const candidates = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
  ];
  return candidates.find((candidate) => existsSync(candidate));
}

function isLarkHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "larksuite.com" ||
    host.endsWith(".larksuite.com") ||
    host === "feishu.cn" ||
    host.endsWith(".feishu.cn")
  );
}

async function debuggerReady(): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/json/version`, {
      signal: AbortSignal.timeout(800),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function ensureChrome(): Promise<string | undefined> {
  if (await debuggerReady()) return undefined;
  const binary = chromePath();
  if (!binary) {
    return "Không thấy Google Chrome trên máy này.";
  }
  const dir = profileDir();
  mkdirSync(dir, { recursive: true });
  const child = spawn(
    binary,
    [
      `--user-data-dir=${dir}`,
      `--remote-debugging-port=${PORT}`,
      "--remote-allow-origins=*",
      "--no-first-run",
      "--no-default-browser-check",
      "--new-window",
      "about:blank",
    ],
    { detached: true, stdio: "ignore" },
  );
  child.unref();
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (await debuggerReady()) return undefined;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return "Chrome đã mở nhưng cổng gỡ lỗi chưa sẵn sàng.";
}

function larkPage(target: CdpTarget): boolean {
  if (target.type !== "page" || !target.webSocketDebuggerUrl || !target.url) {
    return false;
  }
  try {
    return isLarkHost(new URL(target.url).hostname);
  } catch {
    return false;
  }
}

async function pageSocket(url: string): Promise<string> {
  const listed = await fetch(`http://127.0.0.1:${PORT}/json/list`, {
    signal: AbortSignal.timeout(5_000),
  });
  const targets = (await listed.json()) as CdpTarget[];
  const existing = targets.find(larkPage);
  if (existing?.webSocketDebuggerUrl) return existing.webSocketDebuggerUrl;

  const created = await fetch(
    `http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`,
    { method: "PUT", signal: AbortSignal.timeout(5_000) },
  );
  const target = (await created.json()) as CdpTarget;
  if (!target.webSocketDebuggerUrl) {
    throw new Error("Chrome không tạo được tab.");
  }
  return target.webSocketDebuggerUrl;
}

function cdpCall(
  ws: WebSocket,
  id: number,
  method: string,
  params?: Record<string, unknown>,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.removeEventListener("message", onMessage);
      reject(new Error(`Chrome không trả lời ${method}.`));
    }, 45_000);
    const onMessage = (event: MessageEvent) => {
      const data = typeof event.data === "string" ? event.data : "";
      const message = JSON.parse(data) as {
        id?: number;
        result?: unknown;
        error?: { message?: string };
      };
      if (message.id !== id) return;
      clearTimeout(timer);
      ws.removeEventListener("message", onMessage);
      if (message.error) {
        reject(new Error(message.error.message ?? method));
        return;
      }
      resolve(message.result);
    };
    ws.addEventListener("message", onMessage);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function readPage(socketUrl: string, url: string, includeImages: boolean): Promise<PageRead> {
  const ws = new WebSocket(socketUrl);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Không nối được Chrome.")), 10_000);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      resolve();
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("Không nối được Chrome."));
    });
  });

  let id = 0;
  const call = (method: string, params?: Record<string, unknown>) =>
    cdpCall(ws, ++id, method, params);

  try {
    await call("Page.enable");
    await call("Page.navigate", { url });
    let page: PageRead | undefined;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const result = (await call("Runtime.evaluate", {
        expression: `(() => ({ href: location.href, len: document.body ? document.body.innerText.length : 0, title: document.title }))()`,
        returnByValue: true,
      })) as { result?: { value?: { href?: string; len?: number; title?: string } } };
      const value = result.result?.value;
      const href = value?.href ?? "";
      if (href.includes("/accounts/page/login")) {
        page = { href, needsLogin: true, title: value?.title ?? "", text: "", images: [] };
        break;
      }
      if ((value?.len ?? 0) > 80 && !href.startsWith("about:")) {
        break;
      }
    }
    if (page?.needsLogin) return page;

    const read = (await call("Runtime.evaluate", {
      expression: READ_EXPRESSION,
      awaitPromise: true,
      returnByValue: true,
    })) as { result?: { value?: PageRead } };
    const value = read.result?.value;
    if (!value) throw new Error("Không đọc được nội dung trang.");
    const images = includeImages && !value.needsLogin ? await captureImages(call) : [];
    return { ...value, images };
  } finally {
    ws.close();
  }
}

type CdpCaller = (method: string, params?: Record<string, unknown>) => Promise<unknown>;

function cdpValue(result: unknown): unknown {
  if (typeof result !== "object" || result === null) return undefined;
  const inner = Reflect.get(result, "result");
  if (typeof inner !== "object" || inner === null) return undefined;
  return Reflect.get(inner, "value");
}

async function captureImages(call: CdpCaller): Promise<CapturedImage[]> {
  let listed: unknown;
  try {
    listed = cdpValue(
      await call("Runtime.evaluate", {
        expression: COLLECT_IMAGES,
        returnByValue: true,
      }),
    );
  } catch {
    return [];
  }
  const metas = parseImageMetas(listed);
  const images: CapturedImage[] = [];
  for (const meta of metas) {
    try {
      const shot = await captureOne(call, meta.index);
      if (shot === undefined) continue;
      images.push({ ...meta, partial: shot.partial, data: shot.data, mimeType: shot.mimeType });
    } catch {
      continue;
    }
    if (images.length >= MAX_IMAGES) break;
  }
  await call("Runtime.evaluate", {
    expression: "window.__productOpsShots = undefined",
    returnByValue: true,
  }).catch(() => undefined);
  return images;
}

function parseImageMetas(value: unknown): ContentImage[] {
  if (!Array.isArray(value)) return [];
  const metas: ContentImage[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const index = Reflect.get(item, "index");
    const alt = Reflect.get(item, "alt");
    const width = Reflect.get(item, "width");
    const height = Reflect.get(item, "height");
    if (
      typeof index !== "number" ||
      typeof alt !== "string" ||
      typeof width !== "number" ||
      typeof height !== "number"
    ) {
      continue;
    }
    metas.push({
      index,
      alt,
      width: Math.round(width),
      height: Math.round(height),
      partial: false,
    });
  }
  return metas;
}

async function captureOne(
  call: CdpCaller,
  index: number,
): Promise<{ data: string; mimeType: "image/jpeg"; partial: boolean } | undefined> {
  const box = cdpValue(
    await call("Runtime.evaluate", {
      expression: boxExpression(index),
      awaitPromise: true,
      returnByValue: true,
    }),
  );
  const clip = parseClip(box);
  if (clip === undefined) return undefined;
  const shot = (await call("Page.captureScreenshot", {
    format: "jpeg",
    quality: 60,
    captureBeyondViewport: false,
    clip,
  })) as { data?: string };
  if (typeof shot.data !== "string" || shot.data.length === 0 || shot.data.length > MAX_IMAGE_CHARS) {
    return undefined;
  }
  return { data: shot.data, mimeType: "image/jpeg", partial: clip.partial };
}

function parseClip(
  value: unknown,
): { x: number; y: number; width: number; height: number; scale: number; partial: boolean } | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const x = Reflect.get(value, "x");
  const y = Reflect.get(value, "y");
  const width = Reflect.get(value, "width");
  const height = Reflect.get(value, "height");
  const elementWidth = Reflect.get(value, "elementWidth");
  const elementHeight = Reflect.get(value, "elementHeight");
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof width !== "number" ||
    typeof height !== "number" ||
    typeof elementWidth !== "number" ||
    typeof elementHeight !== "number"
  ) {
    return undefined;
  }
  if (width < 40 || height < 40) return undefined;
  const longest = Math.max(width, height);
  const scale = longest > 1280 ? 1280 / longest : 1;
  return {
    x,
    y,
    width,
    height,
    scale,
    partial: elementWidth - width > 24 || elementHeight - height > 24,
  };
}

function boxExpression(index: number): string {
  return `(async () => {
  const img = window.__productOpsShots && window.__productOpsShots[${index - 1}];
  if (!img) return null;
  img.scrollIntoView({ block: "center", inline: "nearest" });
  if (img.tagName === "IMG" && img.complete === false) {
    await new Promise((resolve) => {
      img.addEventListener("load", resolve, { once: true });
      img.addEventListener("error", resolve, { once: true });
      setTimeout(resolve, 1500);
    });
  }
  await new Promise((resolve) => setTimeout(resolve, 150));
  const rect = img.getBoundingClientRect();
  const viewWidth = window.innerWidth;
  const viewHeight = window.innerHeight;
  const x = Math.max(0, rect.left);
  const y = Math.max(0, rect.top);
  const width = Math.min(viewWidth, rect.right) - x;
  const height = Math.min(viewHeight, rect.bottom) - y;
  if (width < 40 || height < 40) return null;
  return {
    x, y, width, height,
    elementWidth: rect.width,
    elementHeight: rect.height,
  };
})()`;
}

const COLLECT_IMAGES = `(() => {
  const minEdge = ${MIN_IMAGE_EDGE};
  const maxImages = ${MAX_IMAGES};
  const noisy = /avatar|emoji|icon|logo|badge/i;
  const found = [];
  const visit = (root) => {
    if (!root || !root.querySelectorAll) return;
    for (const img of root.querySelectorAll("img")) found.push(img);
    for (const el of root.querySelectorAll("*")) {
      if (el.shadowRoot) visit(el.shadowRoot);
    }
  };
  visit(document);
  const seen = new Set();
  const picked = [];
  for (const img of found) {
    const width = Math.max(img.naturalWidth || 0, img.clientWidth || 0);
    const height = Math.max(img.naturalHeight || 0, img.clientHeight || 0);
    if (width < minEdge || height < minEdge) continue;
    const src = img.currentSrc || img.src || "";
    const alt = img.alt || "";
    if (noisy.test(src) && width < 200) continue;
    if (noisy.test(alt) && width < 200) continue;
    if (src && seen.has(src)) continue;
    if (src) seen.add(src);
    picked.push(img);
    if (picked.length >= maxImages) break;
  }
  window.__productOpsShots = picked;
  return picked.map((img, offset) => {
    const rect = img.getBoundingClientRect();
    return {
      index: offset + 1,
      alt: (img.alt || "").slice(0, 200),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  });
})()`;

const READ_EXPRESSION = `(async () => {
  const href = location.href;
  const title = document.title || "";
  const body = document.body ? document.body.innerText : "";
  const login = href.includes("/accounts/page/login") || body.includes("Enter your email address");
  if (login) return { href, needsLogin: true, title, text: "" };
  const seen = [];
  const add = () => {
    const nodes = document.querySelectorAll(".ace-line");
    if (nodes.length === 0) {
      const text = (document.body ? document.body.innerText : "").trim();
      if (text && !seen.includes(text)) seen.push(text);
      return;
    }
    for (const el of nodes) {
      let marks = "";
      for (const img of el.querySelectorAll("img")) {
        const width = Math.max(img.naturalWidth || 0, img.clientWidth || 0);
        const height = Math.max(img.naturalHeight || 0, img.clientHeight || 0);
        if (width >= 80 && height >= 80) marks += " [ảnh]";
      }
      const line = (el.innerText.replace(/[\\u200b\\u2060\\ufeff]/g, "").trim() + marks).trim();
      if (line && !seen.includes(line)) seen.push(line);
    }
  };
  const findScroller = () => {
    const candidates = [...document.querySelectorAll("div")].filter(
      (el) => el.scrollHeight > el.clientHeight + 80 && el.clientHeight > 200,
    );
    candidates.sort(
      (a, b) => b.scrollHeight - b.clientHeight - (a.scrollHeight - a.clientHeight),
    );
    return candidates[0] || null;
  };
  let scroller = null;
  for (let wait = 0; wait < 25 && !scroller; wait++) {
    scroller = document.querySelector(".bear-web-x-container") || findScroller();
    if (scroller && scroller.scrollHeight > scroller.clientHeight + 80) break;
    scroller = null;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  if (!scroller) {
    add();
    return { href, needsLogin: false, title, text: seen.join("\\n") };
  }
  scroller.scrollTop = 0;
  let stable = 0;
  for (let guard = 0; stable < 2 && guard < 50; guard++) {
    const before = seen.length;
    add();
    const max = scroller.scrollHeight;
    const atEnd = scroller.scrollTop + scroller.clientHeight >= max - 30;
    if (atEnd && seen.length === before) stable += 1;
    else stable = 0;
    if (!atEnd) {
      scroller.scrollTop = Math.min(max, scroller.scrollTop + scroller.clientHeight * 0.8);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  add();
  return { href, needsLogin: false, title, text: seen.join("\\n") };
})()`;

export default defineTool({
  description:
    "Đọc một trang Lark hoặc Feishu bằng hồ sơ Chrome riêng trên máy này. includeImages bỏ trống thì đính kèm tối đa 3 ảnh nội dung đủ lớn, để đoạn bug nhìn chữ và trạng thái trên ảnh. Với PRD, truyền includeImages false. Nếu needsLogin là true, cửa sổ Chrome đang mở: người dùng đăng nhập Lark ở đó, rồi gọi lại đúng URL. Không dùng read-link cho các host này.",
  inputSchema: z.object({
    url: z.string(),
    includeImages: z.boolean().optional(),
  }),
  effect: "read",
  async execute({ url, includeImages }): Promise<ReadLarkOutput> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return empty(url, "URL không hợp lệ.");
    }
    if (parsed.protocol !== "https:") {
      return empty(url, "Chỉ đọc URL https của Lark hoặc Feishu.");
    }
    if (!isLarkHost(parsed.hostname)) {
      return empty(url, "Chỉ đọc host larksuite.com hoặc feishu.cn.");
    }

    const startupError = await ensureChrome();
    if (startupError) return empty(url, startupError);

    try {
      const socketUrl = await pageSocket(parsed.toString());
      const page = await readPage(socketUrl, parsed.toString(), includeImages !== false);
      if (!isLarkHost(new URL(page.href).hostname) && !page.needsLogin) {
        return empty(url, "Trang đã rời khỏi Lark. Không lấy nội dung.");
      }
      if (page.needsLogin) {
        return empty(
          url,
          "Cửa sổ Chrome đang chờ đăng nhập Lark. Đăng nhập trong cửa sổ đó, rồi gửi lại link.",
          true,
        );
      }
      const truncated = page.text.length > MAX_CHARS;
      const images = page.images.map((image) => ({
        index: image.index,
        alt: image.alt,
        width: image.width,
        height: image.height,
        partial: image.partial,
      }));
      const result: ReadLarkResult = {
        url: page.href || url,
        ok: true,
        needsLogin: false,
        title: page.title,
        truncated,
        text: truncated ? page.text.slice(0, MAX_CHARS) : page.text,
        imageCount: images.length,
        images,
      };
      if (page.images.length === 0) return result;
      return {
        content: [
          { type: "text", text: JSON.stringify(result) },
          ...page.images.map((image) => ({
            type: "image" as const,
            data: image.data,
            mimeType: image.mimeType,
          })),
        ],
        structuredContent: result,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Không đọc được trang Lark.";
      return empty(url, message);
    }
  },
});
