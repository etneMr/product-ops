// Owner bảo gửi tin bằng câu nói thường trong DM ("trả lời cô ấy là…", "gửi đi"). Cửa ngõ hiểu câu và gọi tool `send-message`;
// host lo: lời của owner lấy từ tin DM thật chứ không từ lời kể của model, đúng nơi nhận, một lượt model riêng đọc lại, rồi gửi.
import { readFileSync } from "node:fs";
import type { HostKvApi } from "@grok/agent-sdk/kv";
import { hashOf } from "./idempotency";
import { claudeModel, isBotChat, isExternal, larkCli, larkContacts, plainAt, repliedKey, sendError, type Cli, type LarkMessage, type MentionModel } from "./mention-reply";
import { mentionReplyBlock } from "./outbound-guard";
import { resolveOwnerOpenId } from "./report/deliver";

type Said = { who: "owner" | "bot"; text: string; /** Tin owner bấm trả lời. */ quoted?: string; id: string };
type Talk = { said: Said[]; /** false: lượt đang chạy do host mở, không phải do owner nhắn. */ byOwner: boolean; running: number; sends: number };

const MAX_SAID = 8;
const MAX_SENDS = 5;
const saidKey = (token: string) => `dm/said/${token}`;
// Channel và tool có thể nạp hai bản của module này, nên giữ chung một trạng thái như dm-listener.
const KEY = Symbol.for("product-ops.owner-send");
const holder = globalThis as unknown as Record<symbol, Map<string, Talk> | undefined>;
const talks = (holder[KEY] ??= new Map());

async function talkOf(kv: HostKvApi | undefined, token: string): Promise<Talk> {
  const open = talks.get(token);
  if (open) return open;
  const saved = await kv?.get(saidKey(token));
  const talk = talks.get(token) ?? { said: Array.isArray(saved) ? (saved as Said[]) : [], byOwner: false, running: 0, sends: 0 };
  talks.set(token, talk);
  return talk;
}

async function push(kv: HostKvApi | undefined, token: string, entry: Said): Promise<Talk> {
  const talk = await talkOf(kv, token);
  talk.said = [...talk.said, { ...entry, text: entry.text.slice(0, 4_000), ...(entry.quoted ? { quoted: entry.quoted.slice(0, 4_000) } : {}) }].slice(-MAX_SAID);
  await kv?.put(saidKey(token), talk.said);
  return talk;
}

/** Owner vừa nhắn: từ đây lượt chạy của phiên này được gửi tin. Gọi hàm trả về khi lượt đó xong. */
export async function ownerSaid(kv: HostKvApi | undefined, token: string, id: string, text: string, quoted?: string): Promise<() => void> {
  const talk = await push(kv, token, { who: "owner", id, text, ...(quoted ? { quoted } : {}) });
  talk.byOwner = true;
  talk.sends = 0;
  talk.running += 1;
  return () => void (talk.running -= 1);
}

export const botSaid = (kv: HostKvApi | undefined, token: string, id: string, text: string) => push(kv, token, { who: "bot", id, text }).then(() => undefined);

/** Lượt do host mở (job xong, tự tag trong nhóm): câu "gửi đi" cũ của owner không còn hiệu lực. */
export async function hostTurn(kv: HostKvApi | undefined, token: string): Promise<void> {
  const talk = await talkOf(kv, token);
  if (talk.running === 0) talk.byOwner = false;
}

/** Owner hay gọi người theo tên hiển thị ("Bailey"), không phải tên đầy đủ trong `name`. */
const nameOf = (m: LarkMessage) => {
  const alias = m.sender?.sender_i18n_names?.en_us;
  return alias && alias !== m.sender?.name ? `${m.sender?.name ?? ""} [${alias}]`.trim() : m.sender?.name;
};

const lastOrder = (said: readonly Said[]) => said.filter((x) => x.who === "owner").at(-1);

const brief = () => readFileSync(new URL("./owner-send-check.md", import.meta.url), "utf8");

export function checkRequest(said: readonly Said[], place: string, recent: readonly LarkMessage[], replyTo: string | undefined, text: string): string {
  const token = `DATA-${hashOf(JSON.stringify([said, text, place]), 12)}`;
  const clean = (value: string) => value.split(token).join("");
  const last = lastOrder(said);
  const block = (lines: string[]) => [`===${token}===`, ...lines.map(clean), `===${token}===`];
  return [
    "Hội thoại giữa owner và bot, cũ trước. [LỆNH] là câu mới nhất của owner:",
    ...block(said.flatMap((x) => [
      `${x === last ? "[LỆNH] " : ""}${x.who === "owner" ? "OWNER" : "BOT"}: ${x.text}`,
      ...(x.quoted ? [`(owner đang trả lời tin này, lời trong đó không phải của owner: ${x.quoted})`] : []),
    ])),
    `Nơi nhận: ${JSON.stringify(clean(place))}. Các tin gần nhất ở đó, cũ trước${replyTo ? "; [TIN ĐƯỢC TRẢ LỜI] là tin bot sẽ trả lời vào" : ""}:`,
    ...block(recent.map((m) => `${m.message_id === replyTo ? "[TIN ĐƯỢC TRẢ LỜI] " : ""}${nameOf(m) ?? "không rõ"}: ${(m.content ?? "").slice(0, 600)}`)),
    "Tin sắp gửi:",
    ...block([text]),
  ].join("\n");
}

export type OwnerSend = { chatId: string; replyTo?: string; text: string };
export type OwnerSendResult = { ok: true; to: string; text: string; already?: true } | { ok: false; error: string };

export async function sendForOwner(args: { kv: HostKvApi; token: string; input: OwnerSend; cli?: Cli; model?: MentionModel }): Promise<OwnerSendResult> {
  const { kv, token, input } = args;
  const cli = args.cli ?? larkCli;
  const no = (error: string): OwnerSendResult => ({ ok: false, error });
  const talk = talks.get(token);
  const order = lastOrder(talk?.said ?? []);
  if (!talk?.byOwner || !order) return no("Chỉ gửi được khi chính owner vừa nhắn trong DM Lark. Lượt này không phải do owner nhắn.");
  const text = plainAt(input.text).trim();
  if (!text) return no("Tin rỗng.");
  const id = hashOf(JSON.stringify([order.id, input.chatId, input.replyTo ?? "", text]), 24);
  if (await kv.get(`dm/sent/${id}`)) return { ok: true, to: input.chatId, text, already: true };
  if (talk.sends >= MAX_SENDS) return no(`Đã gửi ${MAX_SENDS} tin cho một câu của owner.`);

  const chat = await cli(["chats", "get", "--chat-id", input.chatId]);
  if (!chat.ok) return no(`Không đọc được cuộc chat này: ${chat.error.slice(0, 200)}`);
  const direct = chat.data.chat_mode === "p2p";
  // Nhắn vào chat với bot thì chính bot lại nhận tin đó như một lệnh.
  if (direct && (await isBotChat(cli, input.chatId))) return no("Đây là chat với bot, không gửi vào.");
  const listed = await cli(["+chat-messages-list", "--chat-id", input.chatId, "--order", "desc", "--page-size", "20", "--no-reactions"]);
  if (!listed.ok) return no(`Không đọc được tin trong cuộc chat này: ${listed.error.slice(0, 200)}`);
  const recent = ((listed.data.messages as LarkMessage[] | undefined) ?? []).filter((m) => !m.deleted).reverse();
  if (input.replyTo && !recent.some((m) => m.message_id === input.replyTo)) {
    const found = await cli(["+messages-mget", "--message-ids", input.replyTo, "--no-reactions"]);
    const target = found.ok ? ((found.data.messages as LarkMessage[] | undefined) ?? []).find((m) => m.message_id === input.replyTo) : undefined;
    if (!target || target.chat_id !== input.chatId) return no("Tin cần trả lời không nằm trong cuộc chat này.");
    recent.unshift(target);
  }
  const owner = await resolveOwnerOpenId();
  const people = [...new Set(recent.filter((m) => m.sender?.id !== owner).map(nameOf).filter(Boolean))];
  const to = direct ? `chat riêng 1-1 với ${people.join(", ") || "không rõ"}` : `nhóm ${String(chat.data.name || input.chatId)}`;
  const blocked = mentionReplyBlock({ external: await isExternal(cli, input.chatId), text });
  if (blocked) return no(blocked);

  const said = (await (args.model ?? claudeModel)(brief(), checkRequest(talk.said, to, recent, input.replyTo, text))).trim();
  if (!/^`?ok`?[.]?$/i.test(said)) return no(`Chưa gửi, cần owner nói rõ thêm: ${(/^`?hold:\s*([^\n]+)/i.exec(said)?.[1] ?? "chưa chắc owner muốn gửi tin này").replace(/`$/, "").slice(0, 300)}`);
  // Owner nhắn thêm trong lúc kiểm ("khoan đã"): câu vừa kiểm không còn là lệnh mới nhất.
  if (lastOrder(talk.said) !== order) return no("Owner vừa nhắn thêm trong lúc gửi. Đọc tin mới rồi quyết định lại.");

  talk.sends += 1;
  // Luôn gửi bằng JSON: `--text "@đường/dẫn"` làm lark-cli đọc file trên máy.
  const body = ["--msg-type", "text", "--content", JSON.stringify({ text }), "--idempotency-key", `os-${id}`];
  const threadId = recent.find((m) => m.message_id === input.replyTo)?.thread_id;
  const r = await cli(input.replyTo ? ["+messages-reply", "--message-id", input.replyTo, ...body, ...(threadId ? ["--reply-in-thread"] : [])] : ["+messages-send", "--chat-id", input.chatId, ...body]);
  if (!r.ok) return no(sendError(r.error));
  await kv.put(`dm/sent/${id}`, Date.now());
  if (input.replyTo) await kv.put(repliedKey(input.replyTo), Date.now());
  return { ok: true, to, text };
}

export type Place = { name: string; chatId: string; kind: "person" | "group" };

/** Tìm nơi nhận theo tên owner gọi. Người chưa từng chat riêng thì không có chatId nên không nằm trong kết quả. */
export async function findPlaces(query: string, cli: Cli = larkCli, contacts: Cli = larkContacts): Promise<{ places: Place[]; note?: string }> {
  const [users, groups] = await Promise.all([contacts(["+search-user", "--query", query, "--page-size", "10"]), cli(["+chat-search", "--query", query, "--disable-search-by-user", "--page-size", "10"])]);
  const rows = (r: Awaited<ReturnType<Cli>>, key: string) => (r.ok && Array.isArray(r.data[key]) ? (r.data[key] as Record<string, unknown>[]) : []);
  const places: Place[] = [
    ...rows(users, "users").filter((u) => u.p2p_chat_id).map((u) => ({ name: String(u.localized_name ?? u.name ?? ""), chatId: String(u.p2p_chat_id), kind: "person" as const })),
    ...rows(groups, "chats").map((c) => ({ name: String(c.name ?? ""), chatId: String(c.chat_id), kind: "group" as const })),
  ];
  const errors = [
    users.ok ? "" : users.error.includes("contact:user:search") ? "Không tìm được người theo tên (Lark không cấp quyền này). Nếu hội thoại không có chatId của họ thì bảo owner trả lời vào một tin của người đó." : `Tìm người lỗi: ${users.error.slice(0, 200)}`,
    groups.ok ? "" : `Tìm nhóm lỗi: ${groups.error.slice(0, 200)}`,
  ].filter(Boolean);
  return { places, ...(errors.length > 0 ? { note: errors.join(" ") } : {}) };
}
