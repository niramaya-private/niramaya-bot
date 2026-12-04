#!/usr/bin/env tsx
// A fake Telegram for running the bot on a laptop with no Telegram account and no token. Product tooling, not a test suite.
//
//   pnpm sim                                   start the fake Bot API on :8081 and print every message the bot sends
//   TELEGRAM_API_ROOT=http://localhost:8081 TELEGRAM_BOT_TOKEN=sim pnpm dev      point the bot at it (polling), or set
//   TELEGRAM_WEBHOOK_URL=http://localhost:8080/bot/webhook TELEGRAM_WEBHOOK_SECRET=<16+ chars> to run webhook mode
//
// In another terminal you play the patient (chat 1 is "you"):
//   pnpm sim say 1 "/start"                    send a text message
//   pnpm sim press 1 "Taken"                   press the inline button whose label contains this text (or its raw callback data)
//   pnpm sim voice 1 "what medicines do I take"   a voice note (offline speech stand-in; the API turns it back into text)
//   pnpm sim voice 1 --file note.ogg           a real audio file
//   pnpm sim outbox [chat]                     everything the bot sent, with buttons
//   pnpm sim block 1                           from now on Telegram answers 403 "bot was blocked" for this chat
//   pnpm sim probe <secret>                    post an update to the registered webhook with that secret token and print the status
//   pnpm sim clear
import http from "node:http";
import { readFileSync } from "node:fs";

const PORT = Number(process.env.SIM_PORT ?? 8081);
const BASE = `http://localhost:${PORT}`;

type Button = { text: string; callback_data?: string };
interface Msg { id: number; chat: number; from: "bot" | "you"; kind: string; text: string; buttons: Button[][]; reply_keyboard?: string[]; file?: { name: string; bytes: number }; at: string }

async function client(argv: string[]) {
  const [cmd, ...rest] = argv;
  const post = async (path: string, body: object) => (await fetch(BASE + path, { method: "POST", body: JSON.stringify(body) })).text();
  if (cmd === "say") console.log(await post("/_say", { chat: Number(rest[0]), text: rest.slice(1).join(" ") }));
  else if (cmd === "press") console.log(await post("/_press", { chat: Number(rest[0]), label: rest.slice(1).join(" ") }));
  else if (cmd === "voice") {
    const file = rest.indexOf("--file");
    if (file >= 0) console.log(await post("/_voice", { chat: Number(rest[0]), b64: readFileSync(rest[file + 1]).toString("base64") }));
    else console.log(await post("/_voice", { chat: Number(rest[0]), text: rest.slice(1).join(" ") }));
  } else if (cmd === "block") console.log(await post("/_block", { chat: Number(rest[0]) }));
  else if (cmd === "probe") console.log(await post("/_probe", { secret: rest[0] ?? "" }));
  else if (cmd === "clear") console.log(await post("/_clear", {}));
  else if (cmd === "outbox") {
    const all = (await (await fetch(BASE + "/_outbox")).json()) as Msg[];
    for (const m of all.filter((x) => !rest[0] || x.chat === Number(rest[0]))) console.log(show(m));
  } else { console.error("usage: pnpm sim [say|press|voice|outbox|block|probe|clear] ..., or pnpm sim with no arguments to start the fake Telegram"); process.exit(2); }
}

const show = (m: Msg) => `${m.from === "bot" ? "bot -> " : "you -> "}${m.chat} #${m.id} [${m.kind}] ${m.text.replace(/\n/g, "\n      ")}`
  + (m.file ? `\n      (file ${m.file.name}, ${m.file.bytes} bytes)` : "")
  + m.buttons.filter((r) => r.length).map((r) => `\n      [ ${r.map((b) => b.text).join(" | ")} ]`).join("");

function server() {
  let updateId = Math.floor(Date.now() / 1000), nextMsg = 100;  // update ids keep rising across restarts, like Telegram
  const queue: object[] = [];
  const waiters: (() => void)[] = [];
  const log: Msg[] = [];
  const files = new Map<string, Buffer>();
  const blocked = new Set<number>();
  let webhook: { url: string; secret: string } | null = null;
  const commands: unknown[] = [];

  const readBody = (req: http.IncomingMessage) => new Promise<Buffer>((res) => { const c: Buffer[] = []; req.on("data", (d) => c.push(d)); req.on("end", () => res(Buffer.concat(c))); });
  const json = (res: http.ServerResponse, obj: unknown, status = 200) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
  const ok = (res: http.ServerResponse, result: unknown = true) => json(res, { ok: true, result });
  const user = (chat: number) => ({ id: chat, is_bot: false, first_name: "Patient", language_code: process.env.SIM_LANG ?? "en" });
  const chatObj = (chat: number) => ({ id: chat, type: process.env.SIM_CHAT_TYPE ?? "private", first_name: "Patient" });
  const now = () => Math.floor(Date.now() / 1000);

  async function push(update: object) {
    const u = { update_id: updateId++, ...update };
    if (webhook) {  // webhook mode: Telegram posts to the bot with the secret token header
      const r = await fetch(webhook.url, { method: "POST", headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": webhook.secret }, body: JSON.stringify(u) }).catch(() => null);
      if (!r || !r.ok) console.log(`!! webhook delivery failed: ${r ? r.status : "no connection"}`);
      return;
    }
    queue.push(u);
    while (waiters.length) waiters.shift()!();
  }
  const record = (m: Omit<Msg, "at" | "buttons"> & { buttons?: Button[][] }) => { const full = { buttons: [], ...m, at: new Date().toISOString() } as Msg; log.push(full); console.log(show(full)); return full; };
  const wav = (text: string) => {
    const pcm = Buffer.alloc(48000); Buffer.from("NIRAMAYA-SPEECH:" + text + "\0").copy(pcm);  // the API's offline speech stand-in reads this marker
    const h = Buffer.alloc(44); h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
    return Buffer.concat([h, pcm]);
  };
  const markup = (v: unknown): { buttons: Button[][]; reply_keyboard?: string[] } => {
    const o = (typeof v === "string" ? JSON.parse(v) : v) as { inline_keyboard?: Button[][]; keyboard?: { text: string }[][] } | undefined;
    return { buttons: o?.inline_keyboard ?? [], reply_keyboard: o?.keyboard?.flat().map((b) => b.text) };
  };
  const multipart = (raw: Buffer, type: string) => {  // enough of multipart/form-data to read fields and file names
    const boundary = type.split("boundary=")[1]; const fields: Record<string, string> = {}; let file: { name: string; bytes: number } | undefined;
    for (const part of raw.toString("latin1").split("--" + boundary).slice(1, -1)) {
      const [head, ...body] = part.split("\r\n\r\n"); const data = body.join("\r\n\r\n").replace(/\r\n$/, "");
      const name = /name="([^"]+)"/.exec(head)?.[1]; const fn = /filename="([^"]*)"/.exec(head)?.[1];
      if (fn !== undefined) file = { name: fn, bytes: data.length }; else if (name) fields[name] = data;
    }
    return { fields, file };
  };

  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const raw = await readBody(req);
    const type = req.headers["content-type"] ?? "";
    const j = () => (raw.length ? JSON.parse(raw.toString()) : {});
    // ---- you, the patient ----
    if (url.pathname === "/_say") { const b = j(); const cmdLen = b.text.startsWith("/") ? b.text.split(/\s/)[0].length : 0;
      const id = nextMsg++; record({ id, chat: b.chat, from: "you", kind: "text", text: b.text });
      await push({ message: { message_id: id, from: user(b.chat), chat: chatObj(b.chat), date: now(), text: b.text, ...(cmdLen ? { entities: [{ type: "bot_command", offset: 0, length: cmdLen }] } : {}) } }); return ok(res); }
    if (url.pathname === "/_press") { const b = j();
      const target = [...log].reverse().find((m) => m.chat === b.chat && m.from === "bot" && m.buttons.flat().some((x) => (x.callback_data ?? "").includes(b.label) || x.text.toLowerCase().includes(String(b.label).toLowerCase())));
      const btn = target?.buttons.flat().find((x) => (x.callback_data ?? "").includes(b.label) || x.text.toLowerCase().includes(String(b.label).toLowerCase()));
      if (!target || !btn) return json(res, { ok: false, error: `no button matching "${b.label}"` }, 404);
      console.log(`you -> ${b.chat} presses "${btn.text}"`);
      await push({ callback_query: { id: String(updateId), from: user(b.chat), chat_instance: "sim", data: btn.callback_data, message: { message_id: target.id, chat: chatObj(b.chat), date: now(), text: target.text } } }); return ok(res); }
    if (url.pathname === "/_voice") { const b = j(); const id = "voice" + updateId; files.set(id, b.b64 ? Buffer.from(b.b64, "base64") : wav(b.text));
      const mid = nextMsg++; record({ id: mid, chat: b.chat, from: "you", kind: "voice", text: b.text ?? "(audio file)" });
      await push({ message: { message_id: mid, from: user(b.chat), chat: chatObj(b.chat), date: now(), voice: { file_id: id, file_unique_id: id, duration: 2 } } }); return ok(res); }
    if (url.pathname === "/_outbox") return json(res, log);
    if (url.pathname === "/_clear") { log.length = 0; return ok(res); }
    if (url.pathname === "/_block") { blocked.add(j().chat); console.log(`(chat ${j().chat} now blocks the bot)`); return ok(res); }
    if (url.pathname === "/_probe") { if (!webhook) return json(res, { ok: false, error: "no webhook registered" }, 404);
      const r = await fetch(webhook.url, { method: "POST", headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": j().secret }, body: JSON.stringify({ update_id: 1 }) });
      return json(res, { webhook_status: r.status }); }
    if (url.pathname.startsWith("/file/")) { const b = files.get(url.pathname.split("/").pop()!); if (!b) return json(res, { ok: false }, 404); res.writeHead(200); return res.end(b); }

    // ---- the Bot API ----
    const m = url.pathname.match(/^\/bot[^/]*\/(\w+)$/);
    if (!m) return json(res, { ok: false, description: "not found" }, 404);
    let p: Record<string, any> = {}; let file: { name: string; bytes: number } | undefined;
    if (type.includes("application/json")) p = j(); else if (type.includes("multipart")) { const mp = multipart(raw, type); p = mp.fields; file = mp.file; } else p = Object.fromEntries(new URLSearchParams(raw.toString()));
    const chat = Number(p.chat_id);
    const refuse = () => json(res, { ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" }, 403);
    switch (m[1]) {
      case "getMe": return ok(res, { id: 4242, is_bot: true, first_name: "Niramaya (simulator)", username: "niramaya_sim_bot", can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false });
      case "getUpdates": {
        const off = Number(p.offset ?? 0); while (queue.length && (queue[0] as { update_id: number }).update_id < off) queue.shift();
        if (!queue.length) await new Promise<void>((r) => { const t = setTimeout(r, Math.min(Number(p.timeout ?? 0), 25) * 1000); waiters.push(() => { clearTimeout(t); r(); }); });
        return ok(res, queue.slice(0, 20)); }
      case "setWebhook": webhook = { url: p.url, secret: p.secret_token ?? "" }; console.log(`(webhook set: ${p.url}, secret token ${p.secret_token ? "present" : "absent"})`); return ok(res);
      case "deleteWebhook": webhook = null; return ok(res);
      case "getWebhookInfo": return ok(res, { url: webhook?.url ?? "", pending_update_count: queue.length });
      case "sendMessage": case "sendDocument": case "sendVoice": case "sendAudio": {
        if (blocked.has(chat)) return refuse();
        const id = nextMsg++; const kind = m[1].replace("send", "").toLowerCase();
        const text = m[1] === "sendMessage" ? String(p.text) : String(p.caption ?? "");
        record({ id, chat, from: "bot", kind, text, file, ...markup(p.reply_markup) });
        return ok(res, { message_id: id, chat: chatObj(chat), date: now(), text }); }
      case "editMessageText": { const id = Number(p.message_id); const t = log.find((x) => x.id === id && x.chat === chat);
        if (t) { t.text = String(p.text); t.buttons = markup(p.reply_markup).buttons; }
        console.log(`bot edits #${id}: ${String(p.text).replace(/\n/g, " | ")}` + markup(p.reply_markup).buttons.map((r) => ` [${r.map((b) => b.text).join(" | ")}]`).join(""));
        return ok(res, { message_id: id, chat: chatObj(chat), date: now(), text: p.text }); }
      case "editMessageReplyMarkup": { const t = log.find((x) => x.id === Number(p.message_id) && x.chat === chat); if (t) t.buttons = markup(p.reply_markup).buttons; return ok(res); }
      case "deleteMessage": return ok(res);
      case "answerCallbackQuery": if (p.text) console.log(`   (toast: ${p.text})`); return ok(res);
      case "sendChatAction": return ok(res);
      case "getFile": return ok(res, { file_id: p.file_id, file_path: p.file_id });
      case "setMyCommands": commands.push(p); console.log(`(commands set: ${typeof p.commands === "string" ? p.commands : JSON.stringify(p.commands)})`); return ok(res);
      default: console.log(`(${m[1]} ${JSON.stringify(p).slice(0, 160)})`); return ok(res);
    }
  });
  srv.listen(PORT, () => console.log(`fake Telegram on ${BASE}. Point the bot at it with TELEGRAM_API_ROOT=${BASE}`));
}

if (process.argv.length > 2) await client(process.argv.slice(2)); else server();
