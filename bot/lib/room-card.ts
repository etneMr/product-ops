import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { OUTSIDE_NODES, ROOM_GATES, ROOM_NODES, type RoomGate, type RoomKind, type RoomNode } from "./department";
import { labelKey, readLabel } from "./room-mark";

export type RoomCard = {
  id: string;
  label: string;
  defaultLabel: string;
  inRoom: boolean;
  kind: RoomKind;
  description: string;
  prompt: string;
  shape: string;
  tools: string[];
  skills: string[];
  mcp: string[];
  larkCli: string;
  gates: { tool: string; open: boolean; detail: string }[];
  hints: string[];
};

type Kv = { get(key: string): Promise<unknown> };

const ACTION_TOOL: Record<string, string> = {
  status: "lark",
  document: "lark",
  chats: "lark",
  messages: "lark",
  reply: "lark",
  send: "lark",
  map: "room",
  mark: "room",
};

const ACTION_ORDER = ["status", "document", "chats", "messages", "reply", "send", "map", "mark"];

type Stage = "classify" | "judge";

type Mention = {
  tool: string;
  actions: Set<string>;
  stage?: Stage;
};

export async function loadRoomCards(kv: Kv, ids: { id: string; label: string }[]): Promise<RoomCard[]> {
  const catalog = readCatalog();
  const called = calledSubagents(catalog.evalText);
  const cards: RoomCard[] = [];
  for (const bot of ids) {
    const node = nodeFor(bot.id);
    const override = readLabel(await kv.get(labelKey(bot.id)));
    const prompt = readPrompt(bot.id);
    const shape = readShape(prompt);
    const mentions = callsIn(prompt, catalog.tools);
    const skills = skillsIn(prompt);
    const mcp = mcpIn(prompt, catalog.connections);
    cards.push({
      id: bot.id,
      label: override ?? node.label,
      defaultLabel: node.label,
      inRoom: node.kind !== "outside",
      kind: node.kind,
      description: readDescription(bot.id),
      prompt,
      shape,
      tools: [...mentions.values()].map(mentionLabel),
      skills,
      mcp,
      larkCli: larkCliSentence(prompt, mentions, catalog.larkTools),
      gates: gatesFor(bot.id, mentions),
      hints: hintsFor({
        id: bot.id,
        empty: node.empty === true,
        prompt,
        shape,
        mentions,
        skills,
        called: called.has(bot.id),
        skillsOnDisk: catalog.skills,
        connections: catalog.connections,
        grafana: catalog.grafana,
      }),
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
    }
  );
}

function hintsFor(input: {
  id: string;
  empty: boolean;
  prompt: string;
  shape: string;
  mentions: Map<string, Mention>;
  skills: string[];
  called: boolean;
  skillsOnDisk: Set<string>;
  connections: Set<string>;
  grafana: boolean;
}): string[] {
  const hints: string[] = [];
  for (const mention of input.mentions.values()) {
    if (callDenied(mention, input.id)) hints.push(`Prompt gọi ${mentionLabel(mention)} nhưng cổng từ chối.`);
  }
  for (const skill of input.skills) {
    if (!input.skillsOnDisk.has(skill)) hints.push(`Prompt nhắc skill ${skill} nhưng không có file.`);
  }
  for (const name of missingMcp(input.prompt, input.connections)) {
    hints.push(`Prompt nhắc MCP ${name} nhưng không có connection.`);
  }
  if (!input.called) hints.push("Chưa có eval gọi agent này.");
  if (input.shape === "") hints.push("Chưa có khuôn kết quả.");
  if (input.id === "find-bug" && !input.grafana) hints.push("Nhãn log chưa có nguồn Grafana.");
  if (input.empty) hints.push("Agent coding còn trống. Chưa sửa code.");
  return hints;
}

function gatesFor(id: string, mentions: Map<string, Mention>): { tool: string; open: boolean; detail: string }[] {
  const rows: { tool: string; open: boolean; detail: string }[] = [];
  for (const gate of ROOM_GATES) {
    if (!gate.agents.includes(id)) continue;
    rows.push({ tool: gateLabel(gate), open: true, detail: gate.note });
  }
  for (const mention of mentions.values()) {
    if (!callDenied(mention, id)) continue;
    rows.push({ tool: mentionLabel(mention), open: false, detail: "Prompt gọi nhưng cổng từ chối." });
  }
  return rows;
}

function callDenied(mention: Mention, id: string): boolean {
  const applicable = ROOM_GATES.filter((gate) => gateApplies(gate, mention));
  if (applicable.length === 0) return false;
  return applicable.every((gate) => !gate.agents.includes(id));
}

function gateApplies(gate: RoomGate, mention: Mention): boolean {
  if (gate.tool !== mention.tool) return false;
  if (gate.actions !== undefined && gate.actions.length > 0 && mention.actions.size > 0) {
    const hit = [...mention.actions].some((action) => gate.actions?.includes(action));
    if (!hit) return false;
  }
  if (gate.stage !== undefined && mention.stage !== undefined && gate.stage !== mention.stage) return false;
  return true;
}

function callsIn(prompt: string, tools: Set<string>): Map<string, Mention> {
  const mentions = new Map<string, Mention>();
  for (const sentence of sentencesOf(prompt)) {
    const stage = stageOf(sentence);
    const allow = [...sentence.matchAll(/ngoài\s+`([^`]+)`/gi)].map((match) => match[1] ?? "");
    if (allow.length > 0) {
      for (const token of allow) addMention(mentions, token, stage, tools);
      continue;
    }
    if (/không gọi/i.test(sentence)) {
      if (/trừ khi/i.test(sentence)) {
        for (const token of backticks(sentence)) addMention(mentions, token, stage, tools);
      }
      continue;
    }
    if (/gọi/i.test(sentence)) {
      for (const token of backticks(sentence)) addMention(mentions, token, stage, tools);
    }
  }
  return mentions;
}

function addMention(mentions: Map<string, Mention>, token: string, stage: Stage | undefined, tools: Set<string>): void {
  const actionTool = ACTION_TOOL[token];
  const tool = actionTool ?? (tools.has(token) ? token : undefined);
  if (tool === undefined) return;
  const mention = mentions.get(tool) ?? { tool, actions: new Set<string>() };
  if (actionTool !== undefined) mention.actions.add(token);
  if (tool === "room" && stage !== undefined) mention.stage = stage;
  mentions.set(tool, mention);
}

function sentencesOf(prompt: string): string[] {
  const plain = prompt.replace(/```[\s\S]*?```/g, "\n");
  const sentences: string[] = [];
  for (const line of plain.split("\n")) {
    for (const bit of line.split(/(?<=\.)\s+/)) {
      const trimmed = bit.trim();
      if (trimmed !== "") sentences.push(trimmed);
    }
  }
  return sentences;
}

function backticks(text: string): string[] {
  return [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? "").filter((token) => token !== "");
}

function stageOf(sentence: string): Stage | undefined {
  const matched = sentence.match(/`stage`\s+`(classify|judge)`/i);
  return matched?.[1] === "judge" ? "judge" : matched?.[1] === "classify" ? "classify" : undefined;
}

function skillsIn(prompt: string): string[] {
  const names = new Set<string>();
  for (const match of prompt.matchAll(/skill\s+`([^`]+)`/gi)) {
    const name = match[1]?.trim() ?? "";
    if (name !== "") names.add(name);
  }
  return [...names];
}

function mcpIn(prompt: string, connections: Set<string>): string[] {
  const names = new Set<string>();
  for (const token of backticks(prompt.replace(/```[\s\S]*?```/g, "\n"))) {
    if (connections.has(token)) names.add(token);
  }
  return [...names];
}

function missingMcp(prompt: string, connections: Set<string>): string[] {
  const names = new Set<string>();
  for (const match of prompt.matchAll(/\b(?:MCP|mcp|connection)\s+`([^`]+)`/g)) {
    const name = match[1]?.trim() ?? "";
    if (name !== "" && !connections.has(name)) names.add(name);
  }
  return [...names];
}

function larkCliSentence(prompt: string, mentions: Map<string, Mention>, larkTools: Set<string>): string {
  const bits: string[] = [];
  if (prompt.includes("lark-cli")) bits.push("Prompt nhắc lark-cli.");
  const via = [...mentions.keys()].filter((name) => larkTools.has(name));
  if (via.length > 0) bits.push(`Tool ${via.join(", ")} chạy qua lark-cli.`);
  return bits.length === 0 ? "Không nhắc lark-cli." : bits.join(" ");
}

function readShape(prompt: string): string {
  const lines = prompt.split("\n");
  const used = new Set<number>();
  const chunks: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (used.has(index) || !/trả đúng\s+\S+\s+(?:phần|dòng)/i.test(lines[index] ?? "")) continue;
    const block = takeShape(lines, index, used);
    if (block !== "") chunks.push(block);
  }
  for (let index = 0; index < lines.length; index += 1) {
    if (used.has(index) || !(lines[index] ?? "").startsWith("```")) continue;
    const block = takeFence(lines, index, used);
    if (block !== "") chunks.push(block);
  }
  return chunks.join("\n\n");
}

function takeShape(lines: string[], start: number, used: Set<number>): string {
  const block = [lines[start] ?? ""];
  used.add(start);
  let cursor = start + 1;
  while (cursor < lines.length && (lines[cursor] ?? "").trim() === "") {
    block.push(lines[cursor] ?? "");
    used.add(cursor);
    cursor += 1;
  }
  if ((lines[cursor] ?? "").startsWith("```")) {
    block.push(takeFence(lines, cursor, used));
    return block.join("\n").trim();
  }
  while (cursor < lines.length && /^\d+\.\s/.test((lines[cursor] ?? "").trim())) {
    block.push(lines[cursor] ?? "");
    used.add(cursor);
    cursor += 1;
  }
  return block.join("\n").trim();
}

function takeFence(lines: string[], start: number, used: Set<number>): string {
  const block = [lines[start] ?? ""];
  used.add(start);
  for (let cursor = start + 1; cursor < lines.length; cursor += 1) {
    block.push(lines[cursor] ?? "");
    used.add(cursor);
    if ((lines[cursor] ?? "").startsWith("```")) break;
  }
  return block.join("\n").trim();
}

function mentionLabel(mention: Mention): string {
  const actions = ACTION_ORDER.filter((action) => mention.actions.has(action));
  const stage = mention.stage === undefined ? "" : `, stage ${mention.stage}`;
  if (actions.length === 0) return mention.tool;
  return `${mention.tool} (${actions.join(", ")}${stage})`;
}

function gateLabel(gate: RoomGate): string {
  const actions = gate.actions?.join(", ") ?? "";
  const stage = gate.stage === undefined ? "" : `, stage ${gate.stage}`;
  if (actions === "") return gate.tool;
  return `${gate.tool} (${actions}${stage})`;
}

type Catalog = {
  tools: Set<string>;
  skills: Set<string>;
  connections: Set<string>;
  larkTools: Set<string>;
  grafana: boolean;
  evalText: string;
};

function readCatalog(): Catalog {
  const tools = fileStems(botDir("tools"), ".ts");
  const skills = fileStems(botDir("skills"), ".md");
  const connections = new Set<string>([...fileStems(botDir("mcp-connections"), ".ts"), ...fileStems(botDir("host-connections"), ".ts")]);
  const larkTools = new Set<string>();
  for (const name of tools) {
    const file = path.join(botDir("tools"), `${name}.ts`);
    if (readFileSync(file, "utf8").includes("lark-bin")) larkTools.add(name);
  }
  return {
    tools,
    skills,
    connections,
    larkTools,
    grafana: tools.has("grafana") || connections.has("grafana"),
    evalText: readEvalText(),
  };
}

function calledSubagents(evalText: string): Set<string> {
  const ids = new Set<string>();
  for (const match of evalText.matchAll(/calledSubagent\(\s*["']([^"']+)["']/g)) {
    const id = match[1]?.trim() ?? "";
    if (id !== "") ids.add(id);
  }
  return ids;
}

function fileStems(dir: string, suffix: string): Set<string> {
  if (!existsSync(dir)) return new Set();
  const names = new Set<string>();
  for (const file of readdirSync(dir)) {
    if (file.endsWith(suffix)) names.add(file.slice(0, -suffix.length));
  }
  return names;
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

function botDir(folder: string): string {
  return path.join(fileURLToPath(new URL("..", import.meta.url)), folder);
}

function subagentDir(id: string): string {
  return path.join(fileURLToPath(new URL("../subagents", import.meta.url)), id);
}
