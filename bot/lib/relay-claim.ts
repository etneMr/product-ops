// Giữ chỗ trước khi gửi: hai lượt cùng lúc, hoặc server chết giữa chừng, không gửi một tin hai lần.
import type { HostKvApi } from "@grok/agent-sdk/kv";
import { updateKey } from "./incident-store";

const key = (messageId: string) => `relay/sent/${messageId}`;

/** `mine`: được gửi. `sent`: đã gửi trước đó. `unknown`: lần trước đã bắt đầu gửi mà không có kết quả, nên không gửi lại. */
export async function claimSend(kv: HostKvApi, messageId: string): Promise<"mine" | "sent" | "unknown"> {
  return updateKey(kv, key(messageId), (cur) => {
    const status = (cur as { status?: string } | undefined)?.status;
    // Bản ghi cũ chỉ có `at`, được ghi sau khi gửi xong.
    if (cur !== undefined && status !== "failed") return { result: status === "claimed" ? ("unknown" as const) : ("sent" as const) };
    return { write: { status: "claimed", at: Date.now() }, result: "mine" as const };
  });
}

/** Gửi lỗi thì nhả chỗ để lần sau gửi lại được. */
export async function finishSend(kv: HostKvApi, messageId: string, ok: boolean): Promise<void> {
  await kv.put(key(messageId), { status: ok ? "sent" : "failed", at: Date.now() });
}
