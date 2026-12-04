import { Bot, InputFile } from "grammy";
import { spawn } from "node:child_process";
import { api } from "./api.js";
import { config } from "./config.js";
import { esc, t } from "./i18n.js";
import { C, cmd, lang, requireLinked, say } from "./kit.js";

interface AskResult { outcome: string; sentences: { text: string; cites: string[] }[]; citations: Record<string, { text: string }>; message?: string }

/** The API decides: an answer with sources, a refusal, or an emergency message. The bot only lays it out. */
export async function ask(ctx: C, question: string, prefix = "", answerLang?: string) {
  const chat = ctx.chat!.id, l = answerLang ?? lang(ctx);
  await ctx.replyWithChatAction("typing").catch(() => undefined);
  const r = await api<AskResult>(chat, "POST", "/api/patients/me/ask/sync", { body: { question, language: answerLang ?? "auto" } });
  if (r.outcome === "emergency") return ctx.reply(`${prefix}🚨 <b>${t(l, "emergency")}</b>\n${esc(r.message ?? "")}`, { parse_mode: "HTML" });
  if (r.outcome === "refusal") return ctx.reply(`${prefix}<b>${t(l, "refusal")}</b>\n${esc(r.message ?? "")}`, { parse_mode: "HTML" });
  if (r.outcome !== "done") return ctx.reply(`${prefix}${esc(r.message ?? t(l, "error.generic"))}`, { parse_mode: "HTML" });
  const order: string[] = [];
  r.sentences.forEach((s) => s.cites.forEach((c) => { if (!order.includes(c)) order.push(c); }));
  const body = r.sentences.map((s) => `${esc(s.text)} ${s.cites.map((c) => `[${order.indexOf(c) + 1}]`).join("")}`.trim()).join("\n");
  // a friendly reply with no sources (greeting, thanks) has nothing to cite and nothing to list
  const src = order.length ? `\n\n<b>${t(l, "answer_sources")}</b>\n${order.map((c, i) => `${i + 1}. ${esc(r.citations[c]?.text ?? "")}`).join("\n")}` : "";
  return ctx.reply(`${prefix}${body}${src}`, { parse_mode: "HTML" });
}

const ffmpeg = (input: Buffer, args: string[]) => new Promise<Buffer>((resolve, reject) => {
  const p = spawn("ffmpeg", ["-loglevel", "error", "-i", "pipe:0", ...args, "pipe:1"]);
  const out: Buffer[] = [];
  p.stdout.on("data", (d: Buffer) => out.push(d));
  p.on("error", reject);
  p.on("close", (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error("ffmpeg failed"))));
  p.stdin.on("error", () => undefined);
  p.stdin.end(input);
});

export function registerAsk(bot: Bot<C>) {
  cmd(bot, "ask", async (ctx) => { if (!requireLinked(ctx)) return; const q = String(ctx.match ?? "").trim(); if (q.length >= 2) await ask(ctx, q); else await say(ctx, "ask_prompt"); });

  // Telegram voice notes are Opus: ffmpeg makes the 16 kHz WAV the API wants. The API detects the spoken language.
  bot.on("message:voice", async (ctx) => {
    if (!requireLinked(ctx)) return;
    const chat = ctx.chat.id, l = lang(ctx);
    if ((ctx.message.voice.duration ?? 0) > 60) return say(ctx, "voice_too_long");
    const file = await ctx.getFile();
    const res = await fetch(`${config.telegramRoot ?? "https://api.telegram.org"}/file/bot${config.token}/${file.file_path}`, { signal: AbortSignal.timeout(30_000) });
    let audio: Buffer = Buffer.from(await res.arrayBuffer());
    if (audio.subarray(0, 4).toString() !== "RIFF") {
      try { audio = await ffmpeg(audio, ["-ac", "1", "-ar", "16000", "-f", "wav"]); }
      catch (e) { return say(ctx, (e as NodeJS.ErrnoException).code === "ENOENT" ? "voice_needs_ffmpeg" : "voice_failed"); }
    }
    const form = new FormData();
    form.set("language", "auto");
    form.set("audio", new Blob([new Uint8Array(audio)], { type: "audio/wav" }), "voice.wav");
    const r = await api<{ transcript: string; answer_language: string; answer: AskResult; audio_wav_base64: string | null; audio_engine: string | null }>(chat, "POST", "/api/voice/turn", { form });
    await ctx.reply(t(l, "voice_heard", { text: esc(r.transcript) }), { parse_mode: "HTML" });
    await ask(ctx, r.transcript, "", r.answer_language);
    if (ctx.sess.link?.voice_reply && r.audio_wav_base64 && (r.audio_engine !== "fake" || config.sendFakeVoice)) {  // optional spoken answer, off in Settings
      try {
        const ogg = await ffmpeg(Buffer.from(r.audio_wav_base64, "base64"), ["-c:a", "libopus", "-b:a", "24k", "-f", "ogg"]);
        await ctx.replyWithVoice(new InputFile(ogg, "answer.ogg"));
      } catch { /* the text answer was already sent */ }
    }
  });
}
