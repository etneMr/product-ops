import { benchMessage } from "../bot/lib/bench";

export { benchMessage };

const FIELD = ["route", "title", "ask", "known", "missing"] as const;

export function classifyShape(text: unknown, route: string): boolean {
  const value = String(text ?? "");
  if (!new RegExp(`^route:\\s*${route}\\s*$`, "im").test(value)) return false;
  return FIELD.every((key) => new RegExp(`^${key}:\\s*\\S`, "im").test(value));
}

export function judgeShape(text: unknown): boolean {
  const value = String(text ?? "");
  return /^verdict:\s*(pass|retry|ask)\s*$/im.test(value) && /^note:\s*\S/im.test(value);
}

export function hasParts(text: unknown, labels: readonly string[]): boolean {
  const value = String(text ?? "");
  return labels.every((label) => value.includes(label));
}

export function onlyAgent(events: readonly { type: string; data?: unknown }[], name: string): boolean {
  const names: string[] = [];
  for (const event of events) {
    if (event.type !== "subagent.called") continue;
    const data = event.data;
    if (typeof data !== "object" || data === null || !("name" in data)) continue;
    const found = data.name;
    if (typeof found === "string") names.push(found);
  }
  return names.length === 1 && names[0] === name;
}
