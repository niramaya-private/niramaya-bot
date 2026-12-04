import { Bot, Context, InlineKeyboard, Keyboard } from "grammy";
import { errorText, LANGUAGES, t } from "./i18n.js";
import { ApiError } from "./api.js";
import { log, metrics, chatHash } from "./log.js";
import { openFlags, type Sess } from "./state.js";

export type C = Context & { sess: Sess };
export type Handler = (ctx: C) => unknown;

const IST = "Asia/Kolkata";
export const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { timeZone: IST, hour: "2-digit", minute: "2-digit" });
export const fmtWhen = (iso: string, weekday = false) => new Date(iso).toLocaleString("en-GB", { timeZone: IST, ...(weekday ? { weekday: "short" } : {}), day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
export const fmtDay = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { timeZone: IST, day: "2-digit", month: "short" });
export const istDate = (offsetDays: number) => new Intl.DateTimeFormat("en-CA", { timeZone: IST }).format(new Date(Date.now() + offsetDays * 86400000));
export const unix = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);
export const isoFromUnix = (s: string | number) => new Date(Number(s) * 1000).toISOString();

export const MENU_KEYS = ["today", "plan", "meds", "rx", "appts", "allergies", "visit", "labs", "messages", "privacy", "ask", "settings", "language", "logout", "signin", "cancel", "flags"] as const;

export const lang = (ctx: C) => ctx.sess.lang;
export const say = (ctx: C, key: string, vars?: Record<string, string | number>, extra: object = {}) => ctx.reply(t(lang(ctx), key, vars), { parse_mode: "HTML", ...extra });

export function readyKb(l: string, chat?: number): Keyboard {
  const k = new Keyboard();
  if (chat && (openFlags.get(chat) ?? 0) > 0) k.text(t(l, "menu_flags")).row();
  return k.text(t(l, "menu_today")).text(t(l, "menu_plan")).row().text(t(l, "menu_meds")).text(t(l, "menu_rx")).row()
    .text(t(l, "menu_appts")).text(t(l, "menu_messages")).row().text(t(l, "menu_visit")).text(t(l, "menu_labs")).row().text(t(l, "menu_allergies")).text(t(l, "menu_privacy")).row()
    .text(t(l, "menu_ask")).text(t(l, "menu_settings")).row().text(t(l, "menu_language")).text(t(l, "menu_logout")).resized().persistent();
}
export const signinKb = (l: string) => new Keyboard().text(t(l, "menu_language")).resized().persistent();
export const kbFor = (ctx: C) => (ctx.sess.linked ? readyKb(lang(ctx), ctx.chat!.id) : signinKb(lang(ctx)));

export function requireLinked(ctx: C): boolean {
  if (ctx.sess.linked) return true;
  void say(ctx, "need_login", undefined, { reply_markup: signinKb(lang(ctx)) });
  return false;
}

export function languageKb(): InlineKeyboard {
  const kb = new InlineKeyboard();
  LANGUAGES.forEach(([code, name], i) => { kb.text(name, `lang:${code}`); if (i % 2 === 1) kb.row(); });
  return kb;
}

/** Every failure ends up as one friendly message in the chat's language. */
export function installErrorHandler(bot: Bot<C>) {
  bot.catch(async (err) => {
    const ctx = err.ctx as C, e = err.error;
    metrics.errors++;
    const code = e instanceof ApiError ? e.code : "UNKNOWN";
    log(e instanceof ApiError ? "warn" : "error", "handler_error", { code, chat: ctx.chat ? chatHash(ctx.chat.id) : undefined, name: e instanceof Error ? e.name : "?" });
    const l = ctx.sess?.lang ?? "en";
    let text = errorText(l, code, "");
    if (e instanceof ApiError && code === "LINK_LOCKED") text = t(l, "error.LINK_LOCKED", { min: Math.ceil(Number(e.details?.retry_after_s ?? 900) / 60) });
    try {
      if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: text.slice(0, 190) }).catch(() => undefined);
      await ctx.reply(text);
    } catch { /* chat unreachable */ }
  });
}

/** A command and a menu action under the same name. */
export const actions = new Map<string, Handler>();
export function cmd(bot: Bot<C>, name: string, h: Handler) { actions.set(name, h); bot.command(name, h); }
