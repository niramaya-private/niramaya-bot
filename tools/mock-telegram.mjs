#!/usr/bin/env node
// A stand-in for the Telegram servers so the bot can run on a laptop with no Telegram account.
// Speaks just enough of the Bot API for the bot (getMe, getUpdates, sendMessage, editMessageText, sendDocument,
// answerCallbackQuery, getFile, deleteMessage, sendChatAction). You play the patient with the control calls below.
//
//   node tools/mock-telegram.mjs                       listens on :8081
//   curl -s localhost:8081/_say -d '{"chat":1,"text":"/start"}'
//   curl -s localhost:8081/_press -d '{"chat":1,"data":"dose:take:0"}'     press an inline button
//   curl -s localhost:8081/_voice -d '{"chat":1,"text":"What medicines am I taking?"}'   a voice note with fake speech
//   curl -s localhost:8081/_outbox                      everything the bot sent (and clears nothing)
import http from "node:http";

const PORT = Number(process.env.MOCK_PORT ?? 8081);
let updateId = 1, messageId = 100;
const queue = [];          // updates waiting for the bot
const waiters = [];        // long polls waiting for an update
const outbox = [];         // what the bot said
const files = new Map();   // file_id -> bytes

const body = (req) => new Promise((res) => { const c = []; req.on("data", (d) => c.push(d)); req.on("end", () => res(Buffer.concat(c))); });
const json = (res, obj, status = 200) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
const ok = (res, result) => json(res, { ok: true, result });
const push = (u) => { queue.push({ update_id: updateId++, ...u }); while (waiters.length && queue.length) waiters.shift()(); };
const from = (chat) => ({ id: chat, is_bot: false, first_name: "Patient", language_code: "en" });
const chatObj = (chat) => ({ id: chat, type: "private", first_name: "Patient" });

function fakeSpeechWav(text) { // 16 kHz mono PCM16 WAV whose samples carry the offline speech marker
  const pcm = Buffer.alloc(48000); Buffer.from("NIRAMAYA-SPEECH:" + text + "\0").copy(pcm);
  const h = Buffer.alloc(44); h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const raw = await body(req);
  const type = req.headers["content-type"] ?? "";
  // ---- you, the patient ----
  if (url.pathname === "/_say") { const j = JSON.parse(raw || "{}"); push({ message: { message_id: messageId++, from: from(j.chat), chat: chatObj(j.chat), date: Math.floor(Date.now() / 1000), text: j.text,
      ...(j.text.startsWith("/") ? { entities: [{ type: "bot_command", offset: 0, length: j.text.split(" ")[0].length }] } : {}) } }); return ok(res, true); }
  if (url.pathname === "/_press") { const j = JSON.parse(raw || "{}"); push({ callback_query: { id: String(updateId), from: from(j.chat), chat_instance: "x", data: j.data,
      message: { message_id: messageId - 1, chat: chatObj(j.chat), date: Math.floor(Date.now() / 1000), text: "x" } } }); return ok(res, true); }
  if (url.pathname === "/_voice") { const j = JSON.parse(raw || "{}"); const id = "voice" + updateId; files.set(id, fakeSpeechWav(j.text));
      push({ message: { message_id: messageId++, from: from(j.chat), chat: chatObj(j.chat), date: Math.floor(Date.now() / 1000), voice: { file_id: id, file_unique_id: id, duration: 2 } } }); return ok(res, true); }
  if (url.pathname === "/_outbox") return json(res, outbox);
  if (url.pathname === "/_clear") { outbox.length = 0; return ok(res, true); }
  // ---- files the bot downloads ----
  if (url.pathname.startsWith("/file/")) { const b = files.get(url.pathname.split("/").pop()); if (!b) return json(res, { ok: false }, 404); res.writeHead(200); return res.end(b); }
  // ---- the Bot API ----
  const m = url.pathname.match(/^\/bot[^/]*\/(\w+)$/);
  if (!m) return json(res, { ok: false, description: "not found" }, 404);
  let p = {};
  if (type.includes("application/json")) p = JSON.parse(raw || "{}");
  else if (type.includes("multipart")) { // sendDocument: keep the text fields and the file's name and size
    const s = raw.toString("latin1"); const name = /filename="([^"]+)"/.exec(s)?.[1]; const chat = /name="chat_id"\r\n\r\n(\d+)/.exec(s)?.[1];
    p = { chat_id: Number(chat), document: { filename: name, bytes: raw.length, pdf: s.includes("%PDF-") } };
  }
  switch (m[1]) {
    case "getMe": return ok(res, { id: 1, is_bot: true, first_name: "Niramaya", username: "niramaya_mock_bot" });
    case "getUpdates": {
      if (!queue.length) await new Promise((r) => { waiters.push(r); setTimeout(r, Math.min(Number(p.timeout ?? 1), 2) * 1000); });
      const out = queue.splice(0, queue.length); return ok(res, out);
    }
    case "sendMessage": outbox.push({ to: p.chat_id, text: p.text, keyboard: p.reply_markup?.inline_keyboard?.flat().map((b) => b.callback_data), menu: p.reply_markup?.keyboard?.flat().map((b) => (typeof b === "string" ? b : b.text)) }); return ok(res, { message_id: messageId++, chat: chatObj(p.chat_id), date: 0, text: p.text });
    case "editMessageText": outbox.push({ to: p.chat_id, edited: true, text: p.text, keyboard: p.reply_markup?.inline_keyboard?.flat().map((b) => b.callback_data) }); return ok(res, { message_id: p.message_id, chat: chatObj(p.chat_id), date: 0, text: p.text });
    case "sendDocument": outbox.push({ to: p.chat_id, document: p.document }); return ok(res, { message_id: messageId++, chat: chatObj(p.chat_id), date: 0 });
    case "getFile": return ok(res, { file_id: p.file_id, file_path: p.file_id });
    case "answerCallbackQuery": outbox.push({ toast: p.text ?? "" }); return ok(res, true);
    case "deleteMessage": outbox.push({ deleted: p.message_id }); return ok(res, true);
    case "sendChatAction": return ok(res, true);
    default: return ok(res, true);
  }
}).listen(PORT, () => console.log(`mock telegram on :${PORT}`));
