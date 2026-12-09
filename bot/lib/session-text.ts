import { readFile } from "node:fs/promises";
import path from "node:path";
import { relayHeader } from "./relay-targets";

type Received = { type?: string; data?: { text?: string } };

/** True when one user message in this session is a listener event for `messageId`. */
export async function listenerMessageHasId(stateRoot: string, sessionId: string, messageId: string): Promise<boolean> {
  const file = path.join(stateRoot, "sessions", sessionId, "events.ndjson");
  const needle = `message_id: ${messageId}`;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let raw = "";
    try {
      raw = await readFile(file, "utf8");
    } catch {
      raw = "";
    }
    if (texts(raw).some((text) => text.includes(relayHeader) && text.includes(needle))) return true;
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return false;
}

function texts(raw: string): string[] {
  const found: string[] = [];
  for (const line of raw.split("\n")) {
    if (!line.includes("message.received")) continue;
    let event: Received;
    try {
      event = JSON.parse(line) as Received;
    } catch {
      continue;
    }
    if (event.type === "message.received" && typeof event.data?.text === "string") found.push(event.data.text);
  }
  return found;
}
