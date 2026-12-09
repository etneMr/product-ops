import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { OUTSIDE_NODES, ROOM_GATES, ROOM_NODES, type RoomKind, type RoomNode } from "./department";
import { labelKey, readLabel } from "./room-mark";

export type RoomCard = {
  id: string;
  label: string;
  defaultLabel: string;
  inRoom: boolean;
  kind: RoomKind;
  description: string;
  prompt: string;
  tools: string[];
  skills: string[];
  mcp: string[];
  larkCli: boolean;
  connections: string[];
  gates: { tool: string; open: boolean; detail: string }[];
  hints: string[];
};

type Kv = { get(key: string): Promise<unknown> };

export async function loadRoomCards(kv: Kv, ids: { id: string; label: string }[]): Promise<RoomCard[]> {
  const connections = connectionNames();
  const evalText = readEvalText();
  const cards: RoomCard[] = [];
  for (const bot of ids) {
    const node = nodeFor(bot.id);
    const override = readLabel(await kv.get(labelKey(bot.id)));
    const prompt = readPrompt(bot.id);
    cards.push({
      id: bot.id,
      label: override ?? node.label,
      defaultLabel: node.label,
      inRoom: node.kind !== "outside",
      kind: node.kind,
      description: readDescription(bot.id),
      prompt,
      tools: node.tools,
      skills: node.skills,
      mcp: node.mcp,
      larkCli: node.larkCli,
      connections,
      gates: ROOM_GATES.map((gate) => ({
        tool: gate.actions === undefined ? gate.tool : `${gate.tool} (${gate.actions.join(", ")})`,
        open: gate.agents.includes(bot.id),
        detail: gate.note,
      })),
      hints: hintsFor(node, prompt, evalText, connections),
    });
  }
  return cards;
}

function nodeFor(id: string): RoomNode {
  return (
    ROOM_NODES.find((node) => node.id === id) ??
    OUTSIDE_NODES.find((node) => node.id === id) ?? {
      id,
      label: id,
      kind: "outside",
      tools: [],
      skills: [],
      mcp: [],
      larkCli: false,
    }
  );
}

function hintsFor(node: RoomNode, prompt: string, evalText: string, connections: string[]): string[] {
  const hints: string[] = [];
  if (node.empty) hints.push("Agent coding còn trống. Chưa sửa code.");
  if (node.id === "find-bug") hints.push("Nhãn log chưa có nguồn Grafana.");
  if (!mentionsId(evalText, node.id)) hints.push("Chưa có eval cho agent này.");
  if (callsTool(prompt, "relay-forward") && !gateOpen("relay-forward", node.id)) {
    hints.push("Prompt nhắc relay-forward nhưng cổng từ chối.");
  }
  if (callsLarkSend(prompt) && !gateOpen("lark", node.id)) {
    hints.push("Prompt nhắc reply hoặc send của lark nhưng cổng từ chối.");
  }
  for (const tool of node.tools) {
    const gate = ROOM_GATES.find((item) => item.tool === tool);
    if (gate !== undefined && !gate.agents.includes(node.id)) hints.push(`Khai báo ${tool} nhưng cổng từ chối.`);
  }
  for (const name of node.mcp) {
    if (!connections.includes(name)) hints.push(`MCP ${name} không có connection.`);
  }
  return hints;
}

function gateOpen(tool: string, id: string): boolean {
  const gate = ROOM_GATES.find((item) => item.tool === tool);
  return gate !== undefined && gate.agents.includes(id);
}

function callsTool(prompt: string, tool: string): boolean {
  return prompt.split("\n").some((line) => line.includes(tool) && /gọi/i.test(line) && !/không gọi/i.test(line));
}

function callsLarkSend(prompt: string): boolean {
  return prompt.split("\n").some((line) => /gọi/i.test(line) && !/không gọi/i.test(line) && /`(reply|send)`/.test(line));
}

function mentionsId(blob: string, id: string): boolean {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}\\b`).test(blob);
}

function readDescription(id: string): string {
  const file = path.join(subagentDir(id), "agent.ts");
  if (!existsSync(file)) return "";
  const matched = readFileSync(file, "utf8").match(/description:\s*\n?\s*"([^"]*)"/);
  return matched?.[1] ?? "";
}

function readPrompt(id: string): string {
  const file = path.join(subagentDir(id), "instructions.md");
  if (!existsSync(file)) return "";
  return readFileSync(file, "utf8");
}

function readEvalText(): string {
  const dir = fileURLToPath(new URL("../../evals", import.meta.url));
  if (!existsSync(dir)) return "";
  return readdirSync(dir)
    .filter((name) => name.endsWith(".eval.ts"))
    .map((name) => readFileSync(path.join(dir, name), "utf8"))
    .join("\n");
}

function connectionNames(): string[] {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const names: string[] = [];
  for (const folder of ["mcp-connections", "host-connections"]) {
    const dir = path.join(root, folder);
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir)) {
      if (file.endsWith(".ts")) names.push(file.slice(0, -3));
    }
  }
  return names;
}

function subagentDir(id: string): string {
  return path.join(fileURLToPath(new URL("../subagents", import.meta.url)), id);
}
