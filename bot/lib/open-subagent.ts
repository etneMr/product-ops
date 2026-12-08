import { readFile } from "node:fs/promises";
import path from "node:path";

function openSubagents(raw: string): Map<string, string> {
  const open = new Map<string, string>();
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.includes("subagent.")) continue;
    let event: { type?: string; data?: { callId?: string; name?: string } };
    try {
      event = JSON.parse(trimmed) as { type?: string; data?: { callId?: string; name?: string } };
    } catch {
      continue;
    }
    const callId = event.data?.callId;
    if (!callId) continue;
    if (event.type === "subagent.called" && event.data?.name) open.set(callId, event.data.name);
    if (event.type === "subagent.completed") open.delete(callId);
  }
  return open;
}

/** True when every subagent still open in the session is `name`. */
export async function onlySubagentOpen(stateRoot: string, sessionId: string, name: string): Promise<boolean> {
  const file = path.join(stateRoot, "sessions", sessionId, "events.ndjson");
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let raw = "";
    try {
      raw = await readFile(file, "utf8");
    } catch {
      raw = "";
    }
    const open = openSubagents(raw);
    if (open.size > 0 && [...open.values()].every((value) => value === name)) return true;
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return false;
}
