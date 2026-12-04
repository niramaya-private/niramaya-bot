import { Bot, InlineKeyboard, InputFile } from "grammy";
import { api, botApi } from "./api.js";
import { esc, t } from "./i18n.js";
import { actions, C, cmd, fmtDay, fmtTime, fmtWhen, isoFromUnix, istDate, lang, readyKb, requireLinked, say, unix } from "./kit.js";
import { openFlags } from "./state.js";

type Dose = { medication_id: string; name: string; dose_text: string; scheduled_at: string; status: string };
type Edit = (text: string, kb?: InlineKeyboard) => Promise<unknown>;
const send = (ctx: C, edit: boolean): Edit => (text, kb) => edit
  ? ctx.editMessageText(text, { parse_mode: "HTML", reply_markup: kb ?? new InlineKeyboard() }).catch(() => undefined)
  : ctx.reply(text, { parse_mode: "HTML", reply_markup: kb });

export async function loadFlags(chat: number) {
  try { const f = await api<unknown[]>(chat, "GET", "/api/patients/me/pending-flags"); openFlags.set(chat, f.length); return f as { id: string; procedure: string; question: string; question_local: string | null }[]; }
  catch { return []; }  // the menu still works without the button
}

export function registerFeatures(bot: Bot<C>) {
  // ---- today's doses. Buttons carry the medicine and the slot, so they keep working after a restart ----
  async function showDoses(ctx: C, edit = false) {
    const chat = ctx.chat!.id, l = lang(ctx);
    const doses = await api<Dose[]>(chat, "GET", "/api/patients/me/doses");
    const kb = new InlineKeyboard();
    const lines = doses.map((d) => {
      if (d.status === "pending" || d.status === "missed") kb.text(`✅ ${d.name} ${fmtTime(d.scheduled_at)}`, `d:t:${d.medication_id}:${unix(d.scheduled_at)}`).text(`⏭ ${t(l, "btn_skip")}`, `d:s:${d.medication_id}:${unix(d.scheduled_at)}`).row();
      return `${fmtTime(d.scheduled_at)} <b>${esc(d.name)}</b> ${esc(d.dose_text)}: ${t(l, `dose_${d.status}`)}`;
    });
    await send(ctx, edit)(`${t(l, "today_title")}\n${lines.join("\n") || t(l, "today_none")}`, kb);
  }
  cmd(bot, "today", async (ctx) => { if (requireLinked(ctx)) await showDoses(ctx); });
  const logDose = (chat: number, med: string, at: string, status: "taken" | "skipped") => api(chat, "POST", "/api/patients/me/doses", { body: { medication_id: med, scheduled_at: isoFromUnix(at), status } });
  bot.callbackQuery(/^d:(t|s):([0-9a-f-]{36}):(\d+)$/, async (ctx) => {
    await logDose(ctx.chat!.id, ctx.match[2], ctx.match[3], ctx.match[1] === "t" ? "taken" : "skipped");
    await ctx.answerCallbackQuery({ text: t(lang(ctx), "dose_done") });
    await showDoses(ctx, true);
  });
  // the same buttons on a reminder message: the message turns into one line so it cannot be pressed twice
  bot.callbackQuery(/^r:(t|s|z):([0-9a-f-]{36}):(\d+)$/, async (ctx) => {
    const chat = ctx.chat!.id, l = lang(ctx), [, act, med, at] = ctx.match;
    const was = ctx.callbackQuery.message && "text" in ctx.callbackQuery.message ? (ctx.callbackQuery.message.text ?? "") : "";
    if (act === "z") {
      await botApi("/snooze", { chat_id: chat, medication_id: med, scheduled_at: isoFromUnix(at), minutes: 10 });
      await ctx.answerCallbackQuery({ text: t(l, "snoozed", { min: 10 }) });
      return void ctx.editMessageText(`${esc(was.split("\n")[0])}\n${t(l, "snoozed", { min: 10 })}`, { parse_mode: "HTML" }).catch(() => undefined);
    }
    await logDose(chat, med, at, act === "t" ? "taken" : "skipped");
    await ctx.answerCallbackQuery({ text: t(l, "dose_done") });
    await ctx.editMessageText(`${esc(was.split("\n")[0])}\n<b>${t(l, act === "t" ? "dose_taken" : "dose_skipped")}</b>`, { parse_mode: "HTML" }).catch(() => undefined);
  });

  // ---- care plan ----
  type PlanItem = { id: string; kind: "advice" | "test" | "follow_up"; text: string; status: string; due_on: string | null };
  async function showPlan(ctx: C, edit = false) {
    const l = lang(ctx);
    const plan = await api<{ items: PlanItem[] }>(ctx.chat!.id, "GET", "/api/patients/me/care-plan");
    const open = plan.items.filter((i) => i.status !== "dismissed");
    const kb = new InlineKeyboard();
    const lines = open.map((it) => {
      if (it.kind !== "test" && it.status === "pending") kb.text(`✅ ${t(l, "plan_btn_done")}: ${it.text}`.slice(0, 60), `plan:done:${it.id}`).row();
      const due = it.due_on && it.status === "pending" ? `, ${t(l, "plan_due", { date: fmtDay(it.due_on) })}` : "";
      const what = it.kind === "follow_up" ? "" : `: <b>${esc(it.text)}</b>`;
      return `• ${t(l, `plan_kind_${it.kind}`)}${what} (${t(l, `plan_status_${it.status}`)}${due})`;
    });
    await send(ctx, edit)(`${t(l, "plan_title")}\n${lines.join("\n") || t(l, "plan_none")}`, kb);
  }
  cmd(bot, "plan", async (ctx) => { if (requireLinked(ctx)) await showPlan(ctx); });
  bot.callbackQuery(/^plan:done:([0-9a-f-]{36})$/, async (ctx) => {
    await api(ctx.chat!.id, "PATCH", `/api/care-items/${ctx.match[1]}`, { body: { status: "done" } });
    await ctx.answerCallbackQuery({ text: t(lang(ctx), "plan_saved") });
    await showPlan(ctx, true);
  });

  // ---- records ----
  cmd(bot, "meds", async (ctx) => {
    if (!requireLinked(ctx)) return;
    const l = lang(ctx);
    const meds = await api<{ name: string; dose_text: string; times: string[] }[]>(ctx.chat!.id, "GET", "/api/patients/me/medications?status=active");
    await ctx.reply(`${t(l, "meds_title")}\n${meds.map((m) => `• <b>${esc(m.name)}</b> ${esc(m.dose_text)} (${m.times.join(", ")})`).join("\n") || t(l, "meds_none")}`, { parse_mode: "HTML" });
  });
  cmd(bot, "allergies", async (ctx) => {
    if (!requireLinked(ctx)) return;
    const l = lang(ctx);
    const a = await api<{ substance: string; reaction: string | null; severity: string | null }[]>(ctx.chat!.id, "GET", "/api/patients/me/allergies");
    await ctx.reply(`${t(l, "allergies_title")}\n${a.map((x) => `• <b>${esc(x.substance)}</b>${x.reaction ? ", " + esc(x.reaction) : ""}${x.severity ? " (" + x.severity + ")" : ""}`).join("\n") || t(l, "allergies_none")}`, { parse_mode: "HTML" });
  });
  cmd(bot, "labs", async (ctx) => {
    if (!requireLinked(ctx)) return;
    const l = lang(ctx);
    const labs = await api<{ analyte: string; value: number | null; unit: string | null; flag: string | null; status: string; created_at: string }[]>(ctx.chat!.id, "GET", "/api/patients/me/labs");
    // a machine read value is a Draft until the doctor confirms it, and an unknown flag is never shown as normal
    const lines = labs.slice(0, 12).map((x) => `• <b>${esc(x.analyte)}</b> ${x.value ?? t(l, "lab_unknown")} ${esc(x.unit ?? "")} (${t(l, `lab_flag_${x.flag ?? "unknown"}`)}), ${t(l, x.status === "confirmed" ? "lab_confirmed" : "lab_draft")}`);
    await ctx.reply(`${t(l, "labs_title")}\n${lines.join("\n") || t(l, "labs_none")}`, { parse_mode: "HTML" });
  });
  cmd(bot, "visit", async (ctx) => {
    if (!requireLinked(ctx)) return;
    const l = lang(ctx);
    const rows = await api<{ lines: string[]; machine_translated: boolean; number: string | null; created_at: string }[]>(ctx.chat!.id, "GET", "/api/patients/me/visit-summaries");
    if (!rows.length) return say(ctx, "visit_none");
    const v = rows[0];
    await ctx.reply(`<b>${t(l, "visit_title")}</b> (${esc(v.number ?? "")}, ${fmtWhen(v.created_at)})\n${v.lines.map((x) => `• ${esc(x)}`).join("\n")}${v.machine_translated ? `\n\n<i>${t(l, "visit_machine")}</i>` : ""}`, { parse_mode: "HTML" });
  });
  cmd(bot, "privacy", async (ctx) => {
    if (!requireLinked(ctx)) return;
    const l = lang(ctx);
    const a = await api<{ grants: { who: string | null; scopes: string[]; until: string; active: boolean; emergency: boolean }[]; events: { when: string; who: string; verb: string }[] }>(ctx.chat!.id, "GET", "/api/patients/me/access-log");
    const g = a.grants.filter((x) => x.active || x.emergency).slice(0, 6).map((x) => `• <b>${esc(x.who ?? "")}</b> (${x.scopes.join(", ")}) ${x.emergency ? "🚨 " + t(l, "access_emergency") + " " : ""}${x.active ? t(l, "access_until", { when: fmtWhen(x.until) }) : t(l, "access_ended")}`);
    const e = a.events.slice(0, 6).map((x) => `• ${fmtWhen(x.when)} ${esc(x.who)} ${t(l, x.verb === "changed" ? "access_changed" : "access_viewed")}`);
    await ctx.reply(`<b>${t(l, "access_title")}</b>\n${g.join("\n") || t(l, "access_none")}\n\n<b>${t(l, "access_events")}</b>\n${e.join("\n") || "-"}`, { parse_mode: "HTML" });
  });

  // ---- prescriptions as PDF ----
  cmd(bot, "prescriptions", async (ctx) => {
    if (!requireLinked(ctx)) return;
    const list = await api<{ id: string; number: string | null; items: { name: string; action: string }[] }[]>(ctx.chat!.id, "GET", "/api/patients/me/prescriptions");
    if (!list.length) return say(ctx, "rx_none");
    const kb = new InlineKeyboard();
    list.forEach((r) => kb.text(`${r.number ?? "-"} ${r.items.filter((x) => x.action === "start").map((x) => x.name).slice(0, 3).join(", ")}`.slice(0, 60), `rx:${r.id}`).row());
    await ctx.reply(t(lang(ctx), "rx_title"), { parse_mode: "HTML", reply_markup: kb });
  });
  bot.callbackQuery(/^rx:([0-9a-f-]{36})$/, async (ctx) => {
    await ctx.answerCallbackQuery({ text: t(lang(ctx), "rx_sending") });
    const pdf = await api<Buffer>(ctx.chat!.id, "GET", `/api/prescriptions/${ctx.match[1]}/pdf`, { raw: true });
    await ctx.replyWithDocument(new InputFile(pdf, "prescription.pdf"));
  });

  // ---- messages from the clinic (the patient inbox; new ones are also pushed by the outbox) ----
  cmd(bot, "messages", async (ctx) => {
    if (!requireLinked(ctx)) return;
    const l = lang(ctx);
    const rows = await api<{ id: string; title: string; body: string; status: string; sent_at: string; from: string | null; prescription_id: string | null }[]>(ctx.chat!.id, "GET", "/api/patients/me/messages");
    if (!rows.length) return say(ctx, "messages_none");
    await ctx.reply(`<b>${t(l, "messages_title")}</b>`, { parse_mode: "HTML" });
    for (const m of rows.slice(0, 5)) await ctx.reply(messageText(l, m), { parse_mode: "HTML", reply_markup: messageKb(l, m) });
  });
  bot.callbackQuery(/^m:r:([0-9a-f-]{36})$/, async (ctx) => {
    await api(ctx.chat!.id, "POST", `/api/patients/me/messages/${ctx.match[1]}/read`);
    await ctx.answerCallbackQuery({ text: t(lang(ctx), "plan_saved") });
    const kb = ctx.callbackQuery.message?.reply_markup?.inline_keyboard.map((r) => r.filter((b) => !("callback_data" in b && b.callback_data?.startsWith("m:r:")))).filter((r) => r.length);
    await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard(kb ?? []) }).catch(() => undefined);
  });

  // ---- appointments. Every button carries what it needs, nothing is kept between presses ----
  cmd(bot, "appointments", async (ctx) => {
    if (!requireLinked(ctx)) return;
    const l = lang(ctx);
    const mine = await api<{ id: string; starts_at: string; status: string; doctor: string }[]>(ctx.chat!.id, "GET", "/api/appointments/mine");
    const up = mine.filter((a) => a.status === "booked" && new Date(a.starts_at) > new Date());
    const kb = new InlineKeyboard();
    up.forEach((a) => kb.text(`✖ ${fmtWhen(a.starts_at)}`, `apc:${a.id}`).row());
    kb.text(t(l, "appt_book"), "bk:start");
    await ctx.reply(`${t(l, "appt_title")}\n${up.map((a) => `• ${fmtWhen(a.starts_at, true)} ${esc(a.doctor ?? "")}`).join("\n") || t(l, "appt_none")}`, { parse_mode: "HTML", reply_markup: kb });
  });
  bot.callbackQuery(/^apc:([0-9a-f-]{36})$/, async (ctx) => {
    await api(ctx.chat!.id, "DELETE", `/api/appointments/${ctx.match[1]}`);
    await ctx.answerCallbackQuery({ text: t(lang(ctx), "appt_cancelled") });
    await ctx.editMessageText(t(lang(ctx), "appt_cancelled"));
  });
  bot.callbackQuery("bk:start", async (ctx) => {
    const doctors = await api<{ id: string; name: string | null }[]>(ctx.chat!.id, "GET", "/api/doctors");
    const kb = new InlineKeyboard();
    doctors.forEach((d) => kb.text(d.name ?? "Doctor", `bk:d:${d.id}`).row());
    await ctx.answerCallbackQuery();
    await ctx.reply(t(lang(ctx), "appt_pick_doctor"), { reply_markup: kb });
  });
  bot.callbackQuery(/^bk:d:([0-9a-f-]{36})$/, async (ctx) => {
    const kb = new InlineKeyboard();
    for (let n = 0; n < 7; n++) { kb.text(new Date(Date.now() + n * 86400000).toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata", weekday: "short", day: "2-digit" }), `bk:y:${ctx.match[1]}:${n}`); if (n % 4 === 3) kb.row(); }
    await ctx.answerCallbackQuery();
    await ctx.reply(t(lang(ctx), "appt_pick_day"), { reply_markup: kb });
  });
  bot.callbackQuery(/^bk:y:([0-9a-f-]{36}):(\d)$/, async (ctx) => {
    const slots = (await api<{ starts_at: string; available: boolean }[]>(ctx.chat!.id, "GET", `/api/doctors/${ctx.match[1]}/slots?date=${istDate(Number(ctx.match[2]))}`)).filter((x) => x.available).slice(0, 24);
    await ctx.answerCallbackQuery();
    if (!slots.length) return ctx.reply(t(lang(ctx), "appt_no_slots"));
    const kb = new InlineKeyboard();
    slots.forEach((x, i) => { kb.text(fmtTime(x.starts_at), `bk:s:${ctx.match[1]}:${unix(x.starts_at)}`); if (i % 4 === 3) kb.row(); });
    await ctx.reply(t(lang(ctx), "appt_pick_slot"), { reply_markup: kb });
  });
  bot.callbackQuery(/^bk:s:([0-9a-f-]{36}):(\d+)$/, async (ctx) => {
    const chat = ctx.chat!.id, when = isoFromUnix(ctx.match[2]);
    await api(chat, "POST", "/api/appointments", { body: { doctor_id: ctx.match[1], starts_at: when, reason: "Booked on Telegram" } });
    const doctor = (await api<{ id: string; name: string | null }[]>(chat, "GET", "/api/doctors").catch(() => [])).find((d) => d.id === ctx.match[1])?.name ?? "";
    await ctx.answerCallbackQuery();
    await ctx.reply(t(lang(ctx), "appt_booked", { when: fmtWhen(when, true), doctor }));
  });

  // ---- safety questions from the doctor (the API builds the questions and keeps the answers) ----
  const answerLabel = (l: string, a: string) => t(l, a === "yes" ? "flag_yes" : a === "no" ? "flag_no" : "flag_not_sure");
  cmd(bot, "questions", async (ctx) => {
    if (!requireLinked(ctx)) return;
    const chat = ctx.chat!.id, l = lang(ctx);
    const flags = await loadFlags(chat);
    if (!flags.length) return ctx.reply(t(l, "flags_none"), { reply_markup: readyKb(l, chat) });
    await ctx.reply(`<b>${t(l, "flags_title")}</b>`, { parse_mode: "HTML", reply_markup: readyKb(l, chat) });
    for (const f of flags as (typeof flags[number] & { language?: string })[]) {
      const kb = new InlineKeyboard().text(`✅ ${t(l, "flag_yes")}`, `fl:yes:${f.id}`).text(`❌ ${t(l, "flag_no")}`, `fl:no:${f.id}`).text(`❓ ${t(l, "flag_not_sure")}`, `fl:not_sure:${f.id}`);
      const note = f.question_local ? t(l, "visit_machine") : l !== "en" ? t(l, "flags_english") : "";
      await ctx.reply(`${esc(f.question_local ?? f.question)}${note ? `\n<i>${note}</i>` : ""}`, { parse_mode: "HTML", reply_markup: kb });
    }
  });
  bot.callbackQuery("fl:open", async (ctx) => { await ctx.answerCallbackQuery(); await actions.get("questions")!(ctx); });
  bot.callbackQuery(/^fl:(yes|no|not_sure):([0-9a-f-]{36})$/, async (ctx) => {
    const chat = ctx.chat!.id, l = lang(ctx), answer = ctx.match[1];
    await api(chat, "POST", `/api/patients/me/flags/${ctx.match[2]}`, { body: { answer } });
    await ctx.answerCallbackQuery({ text: t(l, "flag_saved") });
    const was = ctx.callbackQuery.message && "text" in ctx.callbackQuery.message ? (ctx.callbackQuery.message.text ?? "") : "";
    await ctx.editMessageText(`${esc(was.split("\n")[0])}\n<b>${answerLabel(l, answer)}</b>`, { parse_mode: "HTML" }).catch(() => undefined);
    if ((await loadFlags(chat)).length === 0) await ctx.reply(t(l, "flag_saved"), { reply_markup: readyKb(l, chat) });  // the button leaves the main menu
  });
}

type Msg = { id: string; title: string; body: string; status?: string; from: string | null; prescription_id: string | null };
export const messageText = (l: string, m: Msg) => `📩 <b>${esc(m.title)}</b>${m.from ? `\n${t(l, "msg_from", { name: esc(m.from) })}` : ""}\n${esc(m.body)}`;
export function messageKb(l: string, m: Msg): InlineKeyboard {
  const kb = new InlineKeyboard();
  if (m.prescription_id) kb.text(`📄 ${t(l, "btn_pdf")}`, `rx:${m.prescription_id}`);
  if (m.status !== "read") kb.text(`✓ ${t(l, "btn_read")}`, `m:r:${m.id}`);
  return kb;
}
