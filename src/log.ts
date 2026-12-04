import { createHash } from "node:crypto";
import { config } from "./config.js";

/** One JSON line per event. Never message text, names, codes or tokens: only an event name, a short chat hash and counters. */
const order = { debug: 10, info: 20, warn: 30, error: 40 } as const;
type Level = keyof typeof order;
const min = order[(config.logLevel as Level) in order ? (config.logLevel as Level) : "info"];

export const chatHash = (chat: number) => createHash("sha256").update(String(chat)).digest("hex").slice(0, 8);

export function log(level: Level, event: string, fields: Record<string, string | number | boolean | undefined> = {}) {
  if (order[level] < min) return;
  process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), level, event, ...fields }) + "\n");
}

export const metrics = {
  updates: 0, errors: 0, rateLimited: 0, sent: 0, sendFailed: 0, apiErrors: 0, linked: 0, unlinked: 0, loopRuns: 0, lastLoopAt: 0, lastApiOkAt: 0,
  text() {
    const m = (name: string, help: string, v: number, type = "counter") => `# HELP ${name} ${help}\n# TYPE ${name} ${type}\n${name} ${v}\n`;
    return m("niramaya_bot_updates_total", "Telegram updates handled", this.updates) + m("niramaya_bot_errors_total", "Handler errors", this.errors)
      + m("niramaya_bot_rate_limited_total", "Updates dropped by the per chat limit", this.rateLimited) + m("niramaya_bot_sent_total", "Outbox items sent", this.sent)
      + m("niramaya_bot_send_failed_total", "Outbox items that failed", this.sendFailed) + m("niramaya_bot_api_errors_total", "API calls that failed", this.apiErrors)
      + m("niramaya_bot_links_total", "Chats linked", this.linked) + m("niramaya_bot_unlinks_total", "Chats unlinked", this.unlinked)
      + m("niramaya_bot_outbox_runs_total", "Outbox polls", this.loopRuns) + m("niramaya_bot_last_outbox_run_seconds", "Unix time of the last outbox poll", Math.floor(this.lastLoopAt / 1000), "gauge")
      + m("niramaya_bot_last_api_ok_seconds", "Unix time of the last good API call", Math.floor(this.lastApiOkAt / 1000), "gauge");
  },
};
