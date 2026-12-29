import { createServer, type Server } from "node:net";

/**
 * One process on this machine may listen to Lark: two listeners would both answer the owner. The lock is a
 * loopback port, so the OS frees it even after a crash. Held until the process exits.
 */
export const LISTEN_LOCK_PORT = 43_110;

// The bundler may load this module once per channel; the lock belongs to the process.
const KEY = Symbol.for("product-ops.listen-lock");
const holder = globalThis as unknown as Record<symbol, Promise<Server | undefined> | undefined>;

export async function claimLarkListener(port = LISTEN_LOCK_PORT): Promise<{ ok: true } | { ok: false; error: string }> {
  const claim = (holder[KEY] ??= new Promise((resolve) => {
    const server = createServer((socket) => socket.destroy());
    server.once("error", () => resolve(undefined));
    server.listen(port, "127.0.0.1", () => {
      server.unref();
      resolve(server);
    });
  }));
  if (await claim) return { ok: true };
  holder[KEY] = undefined; // Thử lại được sau khi bot kia tắt.
  return { ok: false, error: "Bot khác trên máy này đang nghe Lark. Tắt nó trước." };
}

/** For tests. */
export async function releaseLarkListener(): Promise<void> {
  const server = await holder[KEY];
  holder[KEY] = undefined;
  if (server) await new Promise((done) => server.close(done));
}
