import { Bot, Context, InlineKeyboard, InputFile, Keyboard } from "grammy";
import { spawn } from "node:child_process";
import { api, ApiError } from "./api.js";
import { config } from "./config.js";
import { errorText, esc, LANGUAGES, t } from "./i18n.js";
import { store, type Dose } from "./store.js";

const IST = "Asia/Kolkata";
const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { timeZone: IST, hour: "2-digit", minute: "2-digit" });
const istDate = (offsetDays: number) => new Intl.DateTimeFormat("en-CA", { timeZone: IST }).format(new Date(Date.now() + offsetDays * 86400000));

interface AskResult {
  outcome: string; sentences: { text: string; cites: string[] }[]; citations: Record<string, { text: string }>; message?: string; disclaimer?: string; trimmed?: boolean;
}

export function createBot(): Bot {
  const bot = new Bot(config.token, config.telegramRoot ? { client: { apiRoot: config.telegramRoot } } : undefined);
  const lang = (ctx: Context) => store.get(ctx.chat!.id).lang;
  const say = (ctx: Context, key: string, vars?: Record<string, string | number>, extra: object = {}) =>
    ctx.reply(t(lang(ctx), key, vars), { parse_mode: "HTML", ...extra });
  // Buttons, not slash commands. The keyboard stays on screen, so a patient never has to remember a word.
  const readyKb = (l: string) => new Keyboard().text(t(l, "menu_today")).text(t(l, "menu_plan")).row().text(t(l, "menu_meds")).text(t(l, "menu_rx")).row()
    .text(t(l, "menu_appts")).text(t(l, "menu_allergies")).row().text(t(l, "menu_visit")).text(t(l, "menu_privacy")).row().text(t(l, "menu_ask")).text(t(l, "menu_language")).row().text(t(l, "menu_logout")).resized().persistent();
  const signinKb = (l: string) => new Keyboard().text(t(l, "menu_signin")).text(t(l, "menu_language")).resized().persistent();
  const cancelKb = (l: string) => new Keyboard().text(t(l, "menu_cancel")).resized().persistent();
  const requireLogin = (ctx: Context): boolean => {
    if (store.get(ctx.chat!.id).state === "ready") return true;
    void say(ctx, "need_login", undefined, { reply_markup: signinKb(lang(ctx)) });
    return false;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Handler = (ctx: any) => unknown;
  const actions = new Map<string, Handler>();
  const cmd = (name: string, h: Handler) => { actions.set(name, h); bot.command(name, h); };
  // every label in every language maps to one action, so changing language never breaks the buttons
  const labels = new Map<string, string>();
  for (const [code] of LANGUAGES) for (const key of ["today", "meds", "plan", "rx", "appts", "allergies", "language", "logout", "ask", "signin", "cancel", "visit", "privacy"]) labels.set(t(code, `menu_${key}`), key);

  // Every failure ends up here, as one friendly message in the chat's language.
  bot.catch(async (err) => {
    const ctx = err.ctx;
    const e = err.error;
    const l = ctx.chat ? store.get(ctx.chat.id).lang : "en";
    const code = e instanceof ApiError ? e.code : "UNKNOWN";
    if (!(e instanceof ApiError)) console.error("bot error", e);
    try { await ctx.reply(errorText(l, code, e instanceof ApiError ? e.message : "")); } catch { /* chat unreachable */ }
  });

  const start = async (ctx: Context) => {
    const s = store.get(ctx.chat!.id);
    if (s.state === "ready") return say(ctx, "signed_in", { name: esc(s.name ?? "") }, { reply_markup: readyKb(s.lang) });
    s.state = "new"; store.save();
    await say(ctx, "welcome", undefined, { reply_markup: cancelKb(s.lang) });
    s.state = "await_identifier" as never; store.save();
  };
  bot.command("start", start);
  bot.command("help", (ctx) => ctx.reply(t(lang(ctx), "help_intro"), { reply_markup: store.get(ctx.chat.id).state === "ready" ? readyKb(lang(ctx)) : signinKb(lang(ctx)) }));
  const cancel = async (ctx: Context) => { store.reset(ctx.chat!.id); return say(ctx, "cancelled", undefined, { reply_markup: signinKb(lang(ctx)) }); };
  bot.command("cancel", cancel);
  cmd("logout", async (ctx: Context) => {
    const s = store.get(ctx.chat!.id);
    if (s.refresh) await api(ctx.chat!.id, "POST", "/api/auth/logout", { body: { refresh_token: s.refresh }, auth: false }).catch(() => undefined);
    store.reset(ctx.chat!.id);
    return say(ctx, "signed_out", undefined, { reply_markup: signinKb(lang(ctx)) });
  });

  async function showDoses(ctx: Context, edit = false) {
    const chat = ctx.chat!.id, s = store.get(chat), l = s.lang;
    const doses = await api<Dose[]>(chat, "GET", "/api/patients/me/doses");
    s.doses = doses; store.save();
    const kb = new InlineKeyboard();
    const lines = doses.map((d, i) => {
      const done = d.status === "taken" || d.status === "skipped";
      if (!done) kb.text(`✅ ${d.name} ${fmtTime(d.scheduled_at)}`, `dose:take:${i}`).text(`⏭ ${t(l, "btn_skip")}`, `dose:skip:${i}`).row();
      return `${fmtTime(d.scheduled_at)} <b>${esc(d.name)}</b> ${esc(d.dose_text)}: ${t(l, `dose_${d.status}`)}`;
    });
    const text = `${t(l, "today_title")}\n${lines.join("\n") || t(l, "today_none")}`;
    if (edit) await ctx.editMessageText(text, { parse_mode: "HTML", reply_markup: kb });
    else await ctx.reply(text, { parse_mode: "HTML", reply_markup: kb });
  }
  cmd("today", async (ctx) => { if (requireLogin(ctx)) await showDoses(ctx); });

  bot.callbackQuery(/^dose:(take|skip):(\d+)$/, async (ctx) => {
    const chat = ctx.chat!.id, s = store.get(chat);
    const d = s.doses?.[Number(ctx.match[2])];
    if (!d) return ctx.answerCallbackQuery({ text: t(s.lang, "error.generic") });
    await api(chat, "POST", "/api/patients/me/doses", { body: { medication_id: d.medication_id, scheduled_at: d.scheduled_at, status: ctx.match[1] === "take" ? "taken" : "skipped" } });
    await ctx.answerCallbackQuery({ text: t(s.lang, "dose_done") });
    await showDoses(ctx, true);
  });

  type PlanItem = { id: string; kind: "advice" | "test" | "follow_up"; text: string; status: string; due_on: string | null };
  async function showPlan(ctx: Context, edit = false) {
    const chat = ctx.chat!.id, s = store.get(chat), l = s.lang;
    const plan = await api<{ items: PlanItem[] }>(chat, "GET", "/api/patients/me/care-plan");
    const open = plan.items.filter((i) => i.status !== "dismissed");
    s.plan = open.map((i) => i.id); store.save();
    const kb = new InlineKeyboard();
    const lines = open.map((it, i) => {
      const can = it.kind !== "test" && it.status === "pending";
      if (can) kb.text(`✅ ${t(l, "plan_btn_done")}: ${it.text}`.slice(0, 60), `plan:done:${i}`).row();
      const due = it.due_on && it.status === "pending" ? `, ${t(l, "plan_due", { date: new Date(it.due_on).toLocaleDateString("en-GB", { timeZone: IST, day: "2-digit", month: "short" }) })}` : "";
      const what = it.kind === "follow_up" ? "" : `: <b>${esc(it.text)}</b>`;  // the follow up wording is ours, so it is localised here
      return `• ${t(l, `plan_kind_${it.kind}`)}${what} (${t(l, `plan_status_${it.status}`)}${due})`;
    });
    const text = `${t(l, "plan_title")}\n${lines.join("\n") || t(l, "plan_none")}\n\n${t(l, "plan_note")}`;
    if (edit) await ctx.editMessageText(text, { parse_mode: "HTML", reply_markup: kb });
    else await ctx.reply(text, { parse_mode: "HTML", reply_markup: kb });
  }
  cmd("plan", async (ctx) => { if (requireLogin(ctx)) await showPlan(ctx); });
  bot.callbackQuery(/^plan:done:(\d+)$/, async (ctx) => {
    const chat = ctx.chat!.id, s = store.get(chat);
    const id = s.plan?.[Number(ctx.match[1])];
    if (!id) return ctx.answerCallbackQuery({ text: t(s.lang, "error.generic") });
    await api(chat, "PATCH", `/api/care-items/${id}`, { body: { status: "done" } });
    await ctx.answerCallbackQuery({ text: t(s.lang, "plan_saved") });
    await showPlan(ctx, true);
  });

  const fmtWhen = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: IST, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  cmd("visit", async (ctx: Context) => {
    if (!requireLogin(ctx)) return;
    const l = lang(ctx);
    const rows = await api<{ lines: string[]; machine_translated: boolean; number: string | null; created_at: string }[]>(ctx.chat!.id, "GET", "/api/patients/me/visit-summaries");
    if (!rows.length) return say(ctx, "visit_none");
    const v = rows[0];
    await ctx.reply(`<b>${t(l, "visit_title")}</b> (${esc(v.number ?? "")}, ${fmtWhen(v.created_at)})\n${v.lines.map((x) => `• ${esc(x)}`).join("\n")}${v.machine_translated ? `\n\n<i>${t(l, "visit_machine")}</i>` : ""}`, { parse_mode: "HTML" });
  });
  cmd("privacy", async (ctx: Context) => {
    if (!requireLogin(ctx)) return;
    const l = lang(ctx);
    const a = await api<{ grants: { who: string | null; scopes: string[]; until: string; ended: string | null; active: boolean; emergency: boolean }[]; events: { when: string; who: string; verb: string }[] }>(ctx.chat!.id, "GET", "/api/patients/me/access-log");
    const g = a.grants.filter((x) => x.active || x.emergency).slice(0, 6).map((x) => `• <b>${esc(x.who ?? "")}</b> (${x.scopes.join(", ")}) ${x.emergency ? "🚨 " + t(l, "access_emergency") + " " : ""}${x.active ? t(l, "access_until", { when: fmtWhen(x.until) }) : t(l, "access_ended")}`);
    const e = a.events.slice(0, 6).map((x) => `• ${fmtWhen(x.when)} ${esc(x.who)} ${t(l, x.verb === "changed" ? "access_changed" : "access_viewed")}`);
    await ctx.reply(`<b>${t(l, "access_title")}</b>\n${g.join("\n") || t(l, "access_none")}\n\n<b>${t(l, "access_events")}</b>\n${e.join("\n") || "-"}\n\n<i>${t(l, "access_note")}</i>`, { parse_mode: "HTML" });
  });

  cmd("meds", async (ctx) => {
    if (!requireLogin(ctx)) return;
    const l = lang(ctx);
    const meds = await api<{ name: string; dose_text: string; times: string[]; status: string }[]>(ctx.chat.id, "GET", "/api/patients/me/medications?status=active");
    await ctx.reply(`${t(l, "meds_title")}\n${meds.map((m) => `• <b>${esc(m.name)}</b> ${esc(m.dose_text)} (${m.times.join(", ")})`).join("\n") || t(l, "meds_none")}`, { parse_mode: "HTML" });
  });
  cmd("allergies", async (ctx) => {
    if (!requireLogin(ctx)) return;
    const l = lang(ctx);
    const a = await api<{ substance: string; reaction: string | null; severity: string | null }[]>(ctx.chat.id, "GET", "/api/patients/me/allergies");
    await ctx.reply(`${t(l, "allergies_title")}\n${a.map((x) => `• <b>${esc(x.substance)}</b>${x.reaction ? ", " + esc(x.reaction) : ""}${x.severity ? " (" + x.severity + ")" : ""}`).join("\n") || t(l, "allergies_none")}`, { parse_mode: "HTML" });
  });

  cmd("prescriptions", async (ctx) => {
    if (!requireLogin(ctx)) return;
    const s = store.get(ctx.chat.id), l = s.lang;
    const list = await api<{ id: string; number: string | null; status: string; items: { name: string; action: string }[] }[]>(ctx.chat.id, "GET", "/api/patients/me/prescriptions");
    s.rx = list.map((r) => ({ id: r.id, number: r.number })); store.save();
    if (!list.length) return say(ctx, "rx_none");
    const kb = new InlineKeyboard();
    list.forEach((r, i) => kb.text(`${r.number ?? "-"} ${r.items.filter((x) => x.action === "start").map((x) => x.name).slice(0, 3).join(", ")}`.slice(0, 60), `rx:${i}`).row());
    await ctx.reply(t(l, "rx_title"), { parse_mode: "HTML", reply_markup: kb });
  });
  bot.callbackQuery(/^rx:(\d+)$/, async (ctx) => {
    const chat = ctx.chat!.id, s = store.get(chat);
    const rx = s.rx?.[Number(ctx.match[1])];
    if (!rx) return ctx.answerCallbackQuery({ text: t(s.lang, "error.generic") });
    await ctx.answerCallbackQuery({ text: t(s.lang, "rx_sending") });
    const pdf = await api<Buffer>(chat, "GET", `/api/prescriptions/${rx.id}/pdf`, { raw: true });
    await ctx.replyWithDocument(new InputFile(pdf, `${rx.number ?? "prescription"}.pdf`));
  });

  // ---- the cited assistant ----
  async function ask(ctx: Context, question: string, prefix = "", answerLang?: string) {
    const chat = ctx.chat!.id, l = answerLang ?? store.get(chat).lang;
    await ctx.replyWithChatAction("typing").catch(() => undefined);
    const r = await api<AskResult>(chat, "POST", "/api/patients/me/ask/sync", { body: { question, language: answerLang ?? "auto" } });
    if (r.outcome === "emergency") return ctx.reply(`${prefix}🚨 <b>${t(l, "emergency")}</b>\n${esc(r.message ?? "")}`, { parse_mode: "HTML" });
    if (r.outcome === "refusal") return ctx.reply(`${prefix}<b>${t(l, "refusal")}</b>\n${esc(r.message ?? "")}`, { parse_mode: "HTML" });
    if (r.outcome !== "done") return ctx.reply(`${prefix}${esc(r.message ?? t(l, "error.generic"))}`, { parse_mode: "HTML" });
    const order: string[] = [];
    r.sentences.forEach((s) => s.cites.forEach((c) => { if (!order.includes(c)) order.push(c); }));
    const body = r.sentences.map((s) => `${esc(s.text)} ${s.cites.map((c) => `[${order.indexOf(c) + 1}]`).join("")}`).join("\n");
    const src = order.map((c, i) => `${i + 1}. ${esc(r.citations[c]?.text ?? "")}`).join("\n");
    await ctx.reply(`${prefix}${body}\n\n<b>${t(l, "answer_sources")}</b>\n${src}\n\n<i>${esc(r.disclaimer ?? "")}</i>`, { parse_mode: "HTML" });
  }
  bot.command("ask", async (ctx) => { if (requireLogin(ctx)) { const q = ctx.match.trim(); if (q.length >= 2) await ask(ctx, q); else await say(ctx, "ask_identifier"); } });

  // ---- voice notes ----
  const ffmpeg = (input: Buffer) => new Promise<Buffer>((resolve, reject) => {
    const p = spawn("ffmpeg", ["-loglevel", "error", "-i", "pipe:0", "-ac", "1", "-ar", "16000", "-f", "wav", "pipe:1"]);
    const out: Buffer[] = [];
    p.stdout.on("data", (d: Buffer) => out.push(d));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error("ffmpeg failed"))));
    p.stdin.on("error", () => undefined);
    p.stdin.end(input);
  });
  bot.on("message:voice", async (ctx) => {
    if (!requireLogin(ctx)) return;
    const chat = ctx.chat.id, l = store.get(chat).lang;
    const file = await ctx.getFile();
    const url = `${config.telegramRoot ?? "https://api.telegram.org"}/file/bot${config.token}/${file.file_path}`;
    let audio: Buffer = Buffer.from(await (await fetch(url)).arrayBuffer());
    if (audio.subarray(0, 4).toString() !== "RIFF") {
      try { audio = await ffmpeg(audio); }
      catch (e) { return say(ctx, (e as NodeJS.ErrnoException).code === "ENOENT" ? "voice_needs_ffmpeg" : "voice_failed"); }
    }
    const form = new FormData();
    form.set("language", "auto");  // the language is detected from the voice
    form.set("audio", new Blob([new Uint8Array(audio)], { type: "audio/wav" }), "voice.wav");
    const r = await api<{ transcript: string; answer_language: string; answer: AskResult }>(chat, "POST", "/api/voice/turn", { form });
    await ctx.reply(t(l, "voice_heard", { text: esc(r.transcript) }), { parse_mode: "HTML" });
    await ask(ctx, r.transcript, "", r.answer_language);
  });

  // ---- appointments ----
  cmd("appointments", async (ctx) => {
    if (!requireLogin(ctx)) return;
    const l = lang(ctx);
    const mine = await api<{ id: string; starts_at: string; status: string; doctor: string }[]>(ctx.chat.id, "GET", "/api/appointments/mine");
    const up = mine.filter((a) => a.status === "booked" && new Date(a.starts_at) > new Date());
    const kb = new InlineKeyboard();
    up.forEach((a, i) => kb.text(`✖ ${new Date(a.starts_at).toLocaleString("en-GB", { timeZone: IST, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}`, `apc:${a.id}`).row());
    kb.text(t(l, "appt_book"), "bk:start");
    const lines = up.map((a) => `• ${new Date(a.starts_at).toLocaleString("en-GB", { timeZone: IST, weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })} ${esc(a.doctor ?? "")}`);
    await ctx.reply(`${t(l, "appt_title")}\n${lines.join("\n") || t(l, "appt_none")}`, { parse_mode: "HTML", reply_markup: kb });
  });
  bot.callbackQuery(/^apc:([0-9a-f-]{36})$/, async (ctx) => {
    await api(ctx.chat!.id, "DELETE", `/api/appointments/${ctx.match[1]}`);
    await ctx.answerCallbackQuery({ text: t(store.get(ctx.chat!.id).lang, "appt_cancelled") });
    await ctx.editMessageText(t(store.get(ctx.chat!.id).lang, "appt_cancelled"));
  });
  bot.callbackQuery("bk:start", async (ctx) => {
    const chat = ctx.chat!.id, s = store.get(chat);
    const doctors = await api<{ id: string; name: string | null }[]>(chat, "GET", "/api/doctors");
    s.book = { doctors }; store.save();
    const kb = new InlineKeyboard();
    doctors.forEach((d, i) => kb.text(d.name ?? "Doctor", `bk:d:${i}`).row());
    await ctx.answerCallbackQuery();
    await ctx.reply(t(s.lang, "appt_pick_doctor"), { reply_markup: kb });
  });
  bot.callbackQuery(/^bk:d:(\d+)$/, async (ctx) => {
    const s = store.get(ctx.chat!.id);
    s.book = { ...s.book, doctor: s.book?.doctors?.[Number(ctx.match[1])]?.id }; store.save();
    const kb = new InlineKeyboard();
    for (let n = 0; n < 7; n++) { kb.text(new Date(Date.now() + n * 86400000).toLocaleDateString("en-GB", { timeZone: IST, weekday: "short", day: "2-digit" }), `bk:y:${n}`); if (n % 4 === 3) kb.row(); }
    await ctx.answerCallbackQuery();
    await ctx.reply(t(s.lang, "appt_pick_day"), { reply_markup: kb });
  });
  bot.callbackQuery(/^bk:y:(\d+)$/, async (ctx) => {
    const chat = ctx.chat!.id, s = store.get(chat);
    if (!s.book?.doctor) return ctx.answerCallbackQuery();
    const slots = (await api<{ starts_at: string; available: boolean }[]>(chat, "GET", `/api/doctors/${s.book.doctor}/slots?date=${istDate(Number(ctx.match[1]))}`)).filter((x) => x.available).slice(0, 24);
    s.book.slots = slots.map((x) => x.starts_at); store.save();
    await ctx.answerCallbackQuery();
    if (!slots.length) return ctx.reply(t(s.lang, "appt_no_slots"));
    const kb = new InlineKeyboard();
    slots.forEach((x, i) => { kb.text(fmtTime(x.starts_at), `bk:s:${i}`); if (i % 4 === 3) kb.row(); });
    await ctx.reply(t(s.lang, "appt_pick_slot"), { reply_markup: kb });
  });
  bot.callbackQuery(/^bk:s:(\d+)$/, async (ctx) => {
    const chat = ctx.chat!.id, s = store.get(chat);
    const when = s.book?.slots?.[Number(ctx.match[1])];
    if (!s.book?.doctor || !when) return ctx.answerCallbackQuery();
    await api(chat, "POST", "/api/appointments", { body: { doctor_id: s.book.doctor, starts_at: when, reason: "Booked on Telegram" } });
    const doctor = s.book.doctors?.find((d) => d.id === s.book?.doctor)?.name ?? "";
    s.book = undefined; store.save();
    await ctx.answerCallbackQuery();
    await ctx.reply(t(s.lang, "appt_booked", { when: new Date(when).toLocaleString("en-GB", { timeZone: IST, weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }), doctor }));
  });

  // ---- language ----
  cmd("language", async (ctx) => {
    const kb = new InlineKeyboard();
    LANGUAGES.forEach(([code, name], i) => { kb.text(name, `lang:${code}`); if (i % 2 === 1) kb.row(); });
    await ctx.reply(t(lang(ctx), "language_pick"), { reply_markup: kb });
  });
  bot.callbackQuery(/^lang:([a-z]{2})$/, async (ctx) => {
    const chat = ctx.chat!.id, s = store.get(chat);
    const found = LANGUAGES.find(([c]) => c === ctx.match[1]);
    if (!found) return ctx.answerCallbackQuery();
    s.lang = found[0]; store.save();
    if (s.state === "ready") await api(chat, "PATCH", "/api/me", { body: { preferred_language: found[0] } }).catch(() => undefined);
    await ctx.answerCallbackQuery();
    await ctx.reply(t(s.lang, "language_set", { name: found[1] }), { reply_markup: s.state === "ready" ? readyKb(s.lang) : signinKb(s.lang) });
  });

  // ---- menu buttons ----
  bot.hears(/.+/, async (ctx, next) => {
    const key = labels.get((ctx.message?.text ?? "").trim());
    if (!key) return next();
    if (key === "signin") return start(ctx);
    if (key === "cancel") return cancel(ctx);
    if (key === "language") return (actions.get("language") as (c: Context) => unknown)(ctx);
    if (!requireLogin(ctx)) return;
    if (key === "ask") return say(ctx, "ask_prompt");
    const name = ({ today: "today", meds: "meds", plan: "plan", rx: "prescriptions", appts: "appointments", allergies: "allergies", logout: "logout", visit: "visit", privacy: "privacy" } as Record<string, string>)[key];
    return (actions.get(name) as (c: Context) => unknown)(ctx);
  });

  // ---- plain text: sign in steps, otherwise a question ----
  bot.on("message:text", async (ctx) => {
    const chat = ctx.chat.id, s = store.get(chat), text = ctx.message.text.trim();
    if (text.startsWith("/")) return say(ctx, "unknown_command");
    if (s.state === "new") { await say(ctx, "welcome"); s.state = "await_identifier" as never; store.save(); return; }
    if ((s.state as string) === "await_identifier") {
      const r = await api<{ dev_code?: string }>(chat, "POST", "/api/auth/otp/request", { body: { identifier: text }, auth: false });
      s.identifier = text; s.state = "await_code"; store.save();
      await say(ctx, "code_sent", { who: esc(text) });
      if (r.dev_code) await say(ctx, "demo_code", { code: r.dev_code }); // only when the server runs in demo mode
      return;
    }
    if (s.state === "await_code") {
      if (!/^\d{6}$/.test(text)) return say(ctx, "bad_code_format");
      const r = await api<{ access_token: string; refresh_token: string; user: { role: string; name: string | null; preferred_language: string } }>(chat, "POST", "/api/auth/otp/verify", { body: { identifier: s.identifier, code: text }, auth: false });
      await ctx.deleteMessage().catch(() => undefined); // do not leave the code in the chat
      if (r.user.role !== "patient") { store.reset(chat); return say(ctx, "not_patient"); }
      Object.assign(s, { state: "ready", access: r.access_token, refresh: r.refresh_token, name: r.user.name, lang: s.lang !== "en" ? s.lang : r.user.preferred_language });
      store.save();
      return say(ctx, "signed_in", { name: esc(r.user.name ?? "") }, { reply_markup: readyKb(s.lang) });
    }
    if (text.length < 2) return;
    await ask(ctx, text);
  });

  return bot;
}

/** Sends a reminder for each dose that is due now. Runs for every signed in chat. */
export async function remindOnce(bot: Bot): Promise<number> {
  let sent = 0;
  for (const chat of store.chats()) {
    const s = store.get(chat);
    try {
      const doses = await api<Dose[]>(chat, "GET", "/api/patients/me/doses");
      s.doses = doses;
      for (const [i, d] of doses.entries()) {
        const key = `${d.medication_id}@${d.scheduled_at}`;
        const dueIn = new Date(d.scheduled_at).getTime() - Date.now();
        if (d.status !== "pending" || dueIn > 60_000 || dueIn < -5 * 60_000 || s.reminded?.includes(key)) continue;
        s.reminded = [...(s.reminded ?? []).slice(-200), key];
        await bot.api.sendMessage(chat, t(s.lang, "reminder", { name: esc(d.name), dose: esc(d.dose_text) }), {
          parse_mode: "HTML", reply_markup: new InlineKeyboard().text(`✅ ${t(s.lang, "btn_taken")}`, `dose:take:${i}`).text(`⏭ ${t(s.lang, "btn_skip")}`, `dose:skip:${i}`) });
        sent++;
      }
      store.save();
    } catch (e) { if (!(e instanceof ApiError)) console.error("reminder failed", e); }
  }
  return sent;
}
