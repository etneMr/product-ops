import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { HostKvCasApi, KvCasResult } from "@grok/agent-sdk/kv";

/** Refuse a file another live process already owns: two writers would silently overwrite each other. */
function claimFile(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const lock = `${path}.lock`;
  if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, "utf8"));
    let alive = false;
    try {
      process.kill(pid, 0);
      alive = pid !== process.pid;
    } catch (error) {
      alive = (error as NodeJS.ErrnoException).code === "EPERM"; // exists, owned by someone else
    }
    if (alive) throw new Error(`state file ${path} is in use by process ${pid}; pass another --state`);
  }
  writeFileSync(lock, String(process.pid));
  process.once("exit", () => {
    try {
      if (readFileSync(lock, "utf8") === String(process.pid)) unlinkSync(lock);
    } catch {
      // Lock already gone.
    }
  });
}

/**
 * A single-process KV that survives restarts: one JSON file, rewritten
 * atomically after each change. For the terminal gate, which runs outside
 * the agent server and so has no `host.kv`. Implements the CAS superset the
 * incident store needs. Do not point two processes at one file.
 */
export function createFileKv(path: string): HostKvCasApi {
  type Entry = { value: unknown; version: number };
  claimFile(path);
  const data = new Map<string, Entry>();
  let counter = 0;
  if (existsSync(path)) {
    const loaded = JSON.parse(readFileSync(path, "utf8")) as Record<string, Entry>;
    for (const [key, entry] of Object.entries(loaded)) {
      data.set(key, entry);
      counter = Math.max(counter, entry.version);
    }
  }
  const copy = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));
  function flush(): void {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(data)));
    renameSync(tmp, path);
  }
  const write = (key: string, value: unknown): string => {
    counter += 1;
    data.set(key, { value: copy(value), version: counter });
    flush();
    return String(counter);
  };
  const seen = (key: string) => {
    const entry = data.get(key);
    return entry ? { value: copy(entry.value) as never, version: String(entry.version) } : undefined;
  };
  return {
    async get(key) {
      return seen(key)?.value;
    },
    async put(key, value) {
      write(key, value);
    },
    async delete(key) {
      if (data.delete(key)) flush();
    },
    async getWithVersion(key) {
      return seen(key);
    },
    async putIfAbsent(key, value): Promise<KvCasResult> {
      const current = seen(key);
      return current ? { ok: false, current } : { ok: true, version: write(key, value) };
    },
    async putIfVersion(key, value, expectedVersion): Promise<KvCasResult> {
      const current = seen(key);
      return current && current.version === expectedVersion ? { ok: true, version: write(key, value) } : { ok: false, current };
    },
    async listKeys(prefix) {
      return [...data.keys()].filter((key) => key.startsWith(prefix)).sort();
    },
  };
}
