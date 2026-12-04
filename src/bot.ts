import { Bot, InlineKeyboard } from "grammy";
import { api, ApiError, botApi, forget, getSession, publicApi } from "./api.js";
import { config } from "./config.js";
import { ask, registerAsk } from "./ask.js";
import { loadFlags, registerFeatures } from "./features.js";
import { esc, fromTelegram, LANGUAGES, t } from "./i18n.js";
import { actions, cmd, C, Handler, installErrorHandler, kbFor, languageKb, lang, MENU_KEYS, readyKb, requireLinked, say, signinKb } from "./kit.js";
import { chatHash, log, metrics } from "./log.js";
import { openFlags, pendings, PENDING_MS, sessions, unlinkedLang, type LinkSettings } from "./state.js";

const windows = new Map<number, number[]>();
/** At most RATE_LIMIT_PER_MIN updates per chat per minute. The first one over the limit gets one polite message, the rest are dropped. */
function limited(chat: number): "ok" | "first" | "drop" {
  const now = Date.now(), q = (windows.get(chat) ?? []).filter((x) => now - x < 60_000);
  q.push(now); windows.set(chat, q);
  if (q.length <= config.rateLimitPerMin) return "ok";
  return q.length === config.rateLimitPerMin + 1 ? "first" : "drop";
}
setInterval(() => { const now = Date.now(); for (const [k, v] of windows) if (!v.some((x) => now - x < 60_000)) windows.delete(k); for (const [k, v] of pendings) if (now - v.at > PENDING_MS) pendings.delete(k); }, 60_000).unref();

const CODE8 = /^\d{8}$/, CODE6 = /^\d{6}$/, IDENT = /^(\S+@\S+\.\S+|\+?[\d\s-]{8,16})$/;

export function createBot(): Bot<C> {
  const bot = new Bot<C>(config.token, config.telegramRoot ? { client: { apiRoot: config.telegramRoot } } : undefined);
  installErrorHandler(bot);

  // Only private chats: a group would show a patient's record to everyone in it.
  bot.use(async (ctx, next) => {
    metrics.updates++;
    if (!ctx.chat || ctx.chat.type !== "private") return;
    const chat = ctx.chat.id;
    ctx.sess = { linked: false, lang: unlinkedLang.get(chat) ?? fromTelegram(ctx.from?.language_code) ?? "en", until: 0 };  // so the error handler can answer in a language
    const gate = limited(chat);
    if (gate !== "ok") {
      metrics.rateLimited++;
      if (gate === "first") await (ctx.reply(t(ctx.sess.lang, "rate_limited")).catch(() => undefined));
      return;
    }
    ctx.sess = await getSession(chat, false, fromTelegram(ctx.from?.language_code));
    await next();
  });

  // ---- linking ----
  async function finishLink(ctx: C, r: { name: string | null; language: string; link: LinkSettings }) {
    const chat = ctx.chat!.id;
    pendings.delete(chat); forget(chat);
    ctx.sess = await getSession(chat, true);
    metrics.linked++; log("info", "linked", { chat: chatHash(chat) });
    openFlags.delete(chat);
    await loadFlags(chat);
    return say(ctx, "signed_in", { name: esc(r.name || "Niramaya") }, { reply_markup: readyKb(ctx.sess.lang, chat) });
  }
  const linkByCode = async (ctx: C, code: string) => {
    await ctx.deleteMessage().catch(() => undefined);  // do not leave the code in the chat
    const r = await botApi<{ name: string | null; language: string; link: LinkSettings }>("/link/code", { chat_id: ctx.chat!.id, code });
    return finishLink(ctx, r);
  };
  const welcome = (ctx: C) => say(ctx, "welcome", undefined, { reply_markup: signinKb(lang(ctx)) });

  bot.command("start", async (ctx) => {
    const payload = ctx.match.trim();
    if (!ctx.sess.linked && CODE8.test(payload)) return linkByCode(ctx, payload);  // t.me/<bot>?start=<code> from the app
    if (ctx.sess.linked) { await loadFlags(ctx.chat.id); return say(ctx, "signed_in", { name: esc(ctx.sess.name || "Niramaya") }, { reply_markup: readyKb(lang(ctx), ctx.chat.id) }); }
    return welcome(ctx);
  });
  bot.command("help", async (ctx) => { await ctx.reply(t(lang(ctx), "help_intro"), { reply_markup: kbFor(ctx) }); });
  bot.command("link", async (ctx) => {
    const code = ctx.match.trim();
    if (ctx.sess.linked) return say(ctx, "signed_in", { name: esc(ctx.sess.name || "Niramaya") });
    return CODE8.test(code) ? linkByCode(ctx, code) : welcome(ctx);
  });
  bot.command("cancel", async (ctx) => { pendings.delete(ctx.chat.id); await say(ctx, "cancelled", undefined, { reply_markup: kbFor(ctx) }); });

  // ---- unlink: asks first, then the API revokes the binding. The patient token stops working within a minute. ----
  const unlinkAsk: Handler = async (ctx) => {
    if (!requireLinked(ctx)) return;
    const l = lang(ctx);
    await ctx.reply(t(l, "unlink_confirm"), { reply_markup: new InlineKeyboard().text(t(l, "btn_unlink_yes"), "unlink:yes").text(t(l, "menu_cancel"), "unlink:no") });
  };
  bot.command(["unlink", "logout"], unlinkAsk);
  bot.callbackQuery("unlink:no", async (ctx) => { await ctx.answerCallbackQuery(); await ctx.editMessageText(t(lang(ctx), "cancelled")).catch(() => undefined); });
  bot.callbackQuery("unlink:yes", async (ctx) => {
    const chat = ctx.chat!.id, l = lang(ctx);
    await botApi("/unlink", { chat_id: chat });
    forget(chat); sessions.delete(chat); openFlags.delete(chat); unlinkedLang.set(chat, l); metrics.unlinked++; log("info", "unlinked", { chat: chatHash(chat) });
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(t(l, "signed_out")).catch(() => undefined);
    await ctx.reply(t(l, "need_login"), { reply_markup: signinKb(l) });
  });

  // ---- language: kept in the account when linked, in memory otherwise ----
  bot.command("language", (ctx) => ctx.reply(t(lang(ctx), "language_pick"), { reply_markup: languageKb() }));
  bot.callbackQuery(/^lang:([a-z]{2})$/, async (ctx) => {
    const chat = ctx.chat!.id, found = LANGUAGES.find(([c]) => c === ctx.match[1]);
    if (!found) return ctx.answerCallbackQuery();
    if (ctx.sess.linked) await api(chat, "PATCH", "/api/me", { body: { preferred_language: found[0] } });
    else unlinkedLang.set(chat, found[0]);
    ctx.sess.lang = found[0];
    const cached = sessions.get(chat); if (cached) cached.lang = found[0];
    await ctx.answerCallbackQuery();
    await ctx.reply(t(found[0], "language_set", { name: found[1] }), { reply_markup: kbFor(ctx) });
  });

  // ---- settings: reminders, quiet hours, voice reply ----
  async function showSettings(ctx: C, edit = false) {
    const l = lang(ctx), s = (await getSession(ctx.chat!.id, true)).link as LinkSettings;
    const quiet = s.quiet_start === s.quiet_end ? t(l, "set_quiet_off") : t(l, "set_quiet", { start: s.quiet_start, end: s.quiet_end });
    const kb = new InlineKeyboard().text(s.reminders_on ? t(l, "set_reminders_on") : t(l, "set_reminders_off"), "st:rem").row()
      .text(s.voice_reply ? t(l, "set_voice_on") : t(l, "set_voice_off"), "st:voice").row()
      .text("22:00-07:00", "st:q:22:00:07:00").text("23:00-06:00", "st:q:23:00:06:00").row().text(t(l, "set_quiet_off"), "st:q:00:00:00:00");
    const text = `<b>${t(l, "settings_title")}</b>\n${quiet}\n\n${t(l, "quiet_usage")}`;
    if (edit) await ctx.editMessageText(text, { parse_mode: "HTML", reply_markup: kb }).catch(() => undefined);
    else await ctx.reply(text, { parse_mode: "HTML", reply_markup: kb });
  }
  const settings = async (ctx: C, patch: Partial<LinkSettings>) => { await botApi("/settings", { chat_id: ctx.chat!.id, ...patch }); forget(ctx.chat!.id); };
  cmd(bot, "settings", async (ctx) => { if (requireLinked(ctx)) await showSettings(ctx); });
  bot.command("quiet", async (ctx) => {
    if (!requireLinked(ctx)) return;
    const a = ctx.match.trim().split(/\s+/);
    if (a[0] === "off") await settings(ctx, { quiet_start: "00:00", quiet_end: "00:00" });
    else if (a.length === 2) await settings(ctx, { quiet_start: a[0], quiet_end: a[1] });
    else return say(ctx, "quiet_usage");
    await showSettings(ctx);
  });
  bot.callbackQuery("st:rem", async (ctx) => { const s = ctx.sess.link!; await settings(ctx, { reminders_on: !s.reminders_on }); await ctx.answerCallbackQuery({ text: t(lang(ctx), "plan_saved") }); await showSettings(ctx, true); });
  bot.callbackQuery("st:voice", async (ctx) => { const s = ctx.sess.link!; await settings(ctx, { voice_reply: !s.voice_reply }); await ctx.answerCallbackQuery({ text: t(lang(ctx), "plan_saved") }); await showSettings(ctx, true); });
  bot.callbackQuery(/^st:q:(\d\d:\d\d):(\d\d:\d\d)$/, async (ctx) => { await settings(ctx, { quiet_start: ctx.match[1], quiet_end: ctx.match[2] }); await ctx.answerCallbackQuery({ text: t(lang(ctx), "plan_saved") }); await showSettings(ctx, true); });

  registerFeatures(bot);
  registerAsk(bot);

  // ---- menu buttons: every label in every language maps to one action, so changing language never breaks them ----
  const labels = new Map<string, string>();
  for (const [code] of LANGUAGES) for (const key of MENU_KEYS) labels.set(t(code, `menu_${key}`), key);
  const route: Record<string, string> = { today: "today", plan: "plan", meds: "meds", rx: "prescriptions", appts: "appointments", allergies: "allergies", visit: "visit", labs: "labs", messages: "messages", privacy: "privacy", flags: "questions", settings: "settings" };
  bot.hears(/.+/, async (ctx, next) => {
    const key = labels.get((ctx.message?.text ?? "").trim());
    if (!key) return next();
    if (key === "signin" || key === "cancel") { pendings.delete(ctx.chat.id); return ctx.sess.linked ? say(ctx, "signed_in", { name: esc(ctx.sess.name || "Niramaya") }) : welcome(ctx); }
    if (key === "language") return ctx.reply(t(lang(ctx), "language_pick"), { reply_markup: languageKb() });
    if (!requireLinked(ctx)) return;
    if (key === "ask") return say(ctx, "ask_prompt");
    if (key === "logout") return unlinkAsk(ctx);
    return actions.get(route[key])!(ctx);
  });

  // ---- plain text ----
  bot.on("message:text", async (ctx) => {
    const chat = ctx.chat.id, text = ctx.message.text.trim();
    if (text.startsWith("/")) return say(ctx, "unknown_command");
    if (ctx.sess.linked) return text.length >= 2 ? ask(ctx, text) : undefined;
    // not linked: a link code, an email or phone for a sign in code, the code that came back, otherwise only the emergency rules run
    if (CODE8.test(text)) return linkByCode(ctx, text);
    const p = pendings.get(chat);
    if (p && CODE6.test(text)) {
      await ctx.deleteMessage().catch(() => undefined);
      const r = await botApi<{ name: string | null; language: string; link: LinkSettings }>("/link/otp", { chat_id: chat, identifier: p.identifier, code: text });
      return finishLink(ctx, r);
    }
    if (IDENT.test(text)) {
      const r = await publicApi<{ dev_code?: string }>("/api/auth/otp/request", { identifier: text }, lang(ctx));
      pendings.set(chat, { identifier: text, step: "code", at: Date.now() });
      await say(ctx, "code_sent", { who: esc(text) });
      if (r.dev_code) await say(ctx, "demo_code", { code: r.dev_code });  // only when the server runs in demo mode
      return;
    }
    const tr = await botApi<{ emergency: boolean; message: string | null }>("/triage", { text, language: lang(ctx) });
    if (tr.emergency) return ctx.reply(`🚨 <b>${t(lang(ctx), "emergency")}</b>\n${esc(tr.message ?? "")}`, { parse_mode: "HTML" });
    return say(ctx, "need_login", undefined, { reply_markup: signinKb(lang(ctx)) });
  });

  return bot;
}
