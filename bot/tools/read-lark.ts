import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";

const PORT = 9333;
const MAX_CHARS = 60_000;

type ReadLarkResult = {
  url: string;
  ok: boolean;
  needsLogin: boolean;
  title: string;
  truncated: boolean;
  text: string;
  error?: string;
};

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
};

function empty(url: string, error: string, needsLogin = false): ReadLarkResult {
  return {
    url,
    ok: false,
    needsLogin,
    title: "",
    truncated: false,
    text: "",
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

async function readPage(socketUrl: string, url: string): Promise<PageRead> {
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
        page = { href, needsLogin: true, title: value?.title ?? "", text: "" };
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
    return value;
  } finally {
    ws.close();
  }
}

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
      const line = el.innerText.replace(/[\\u200b\\u2060\\ufeff]/g, "").trim();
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
    "Đọc một trang Lark hoặc Feishu bằng hồ sơ Chrome riêng trên máy này. Nếu needsLogin là true, cửa sổ Chrome đang mở: người dùng đăng nhập Lark ở đó, rồi gọi lại đúng URL. Không dùng read-link cho các host này.",
  inputSchema: z.object({
    url: z.string(),
  }),
  effect: "read",
  async execute({ url }): Promise<ReadLarkResult> {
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
      const page = await readPage(socketUrl, parsed.toString());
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
      return {
        url: page.href || url,
        ok: true,
        needsLogin: false,
        title: page.title,
        truncated,
        text: truncated ? page.text.slice(0, MAX_CHARS) : page.text,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Không đọc được trang Lark.";
      return empty(url, message);
    }
  },
});
