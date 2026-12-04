import { Bot, GrammyError, InlineKeyboard } from "grammy";
import { botApi } from "./api.js";
import { esc, t } from "./i18n.js";
import { messageKb, messageText } from "./features.js";
import { C, fmtTime } from "./kit.js";
import { chatHash, log, metrics } from "./log.js";

interface Item { id: string; chat_id: number; kind: "dose" | "message" | "flag"; lang: string; snoozed: boolean; payload: Record<string, string | null> }
let running: Promise<void> | null = null;

/** Asks the API what is due, sends it, and says what happened. The API decides what is due and sends nothing twice,
 *  so a restart, a second bot or a slow tick cannot cause a duplicate. Only chats with an active link are ever returned. */
export async function runOutbox(bot: Bot<C>): Promise<void> {
  if (running) return running;  // one run at a time
  running = (async () => {
    metrics.loopRuns++; metrics.lastLoopAt = Date.now();
    let items: Item[];
    try { items = await botApi<Item[]>("/outbox/claim", { limit: 40 }); }
    catch (e) { log("warn", "outbox_claim_failed", { code: (e as { code?: string }).code }); return; }
    const flagGroups = new Map<number, Item[]>();
    for (const it of items) {
      if (it.kind === "flag") { flagGroups.set(it.chat_id, [...(flagGroups.get(it.chat_id) ?? []), it]); continue; }
      await deliver(bot, it, [it]);
    }
    for (const [, group] of flagGroups) await deliver(bot, group[0], group);
  })().finally(() => { running = null; });
  return running;
}

function render(it: Item, n: number): { text: string; kb?: InlineKeyboard } {
  const l = it.lang, p = it.payload;
  if (it.kind === "dose") {
    const key = `${p.medication_id}:${Math.floor(new Date(p.scheduled_at!).getTime() / 1000)}`;
    return { text: `${t(l, it.snoozed ? "reminder_again" : "reminder", { name: esc(p.name!), dose: esc(p.dose_text!) })}\n${fmtTime(p.scheduled_at!)}`,
      kb: new InlineKeyboard().text(`✅ ${t(l, "btn_taken")}`, `r:t:${key}`).text(`⏭ ${t(l, "btn_skip")}`, `r:s:${key}`).row().text(`⏰ ${t(l, "btn_snooze")}`, `r:z:${key}`) };
  }
  if (it.kind === "message") {
    const m = { id: p.message_id!, title: p.title!, body: p.body!, from: p.from ?? null, prescription_id: p.prescription_id ?? null };
    return { text: `${t(l, "msg_new")}\n${messageText(l, m)}`, kb: messageKb(l, m) };
  }
  return { text: t(l, "flags_nudge", { n }), kb: new InlineKeyboard().text(t(l, "menu_flags"), "fl:open") };
}

async function deliver(bot: Bot<C>, it: Item, group: Item[]) {
  const { text, kb } = render(it, group.length);
  try {
    await bot.api.sendMessage(it.chat_id, text, { parse_mode: "HTML", reply_markup: kb });
    for (const g of group) await botApi(`/outbox/${g.id}/ack`, { result: "sent" });
    metrics.sent += group.length;
    log("info", "sent", { kind: it.kind, chat: chatHash(it.chat_id), n: group.length });
  } catch (e) {
    const blocked = e instanceof GrammyError && (e.error_code === 403 || (e.error_code === 400 && /chat not found/i.test(e.description)));
    metrics.sendFailed += group.length;
    log("warn", blocked ? "chat_blocked" : "send_failed", { kind: it.kind, chat: chatHash(it.chat_id) });
    for (const g of group) await botApi(`/outbox/${g.id}/ack`, { result: blocked ? "blocked" : "failed" }).catch(() => undefined);
  }
}
