#!/usr/bin/env tsx
// Sets the bot's menu commands, description and short description through the Bot API. Run it once after creating the bot with BotFather:
//   TELEGRAM_BOT_TOKEN=<token> pnpm setup-bot
// The token is only used as the key for the Bot API call. Nothing about any patient is involved. The profile picture and the name are set in BotFather (see README).
const token = (process.env.TELEGRAM_BOT_TOKEN ?? "").trim();
const root = (process.env.TELEGRAM_API_ROOT ?? "https://api.telegram.org").replace(/\/$/, "");
if (!token) { console.error("Set TELEGRAM_BOT_TOKEN first."); process.exit(1); }

const COMMANDS = [
  { command: "start", description: "Link your Niramaya account" },
  { command: "today", description: "Today's medicines, tick them off" },
  { command: "meds", description: "Your current medicines" },
  { command: "appointments", description: "Your visits, book or cancel" },
  { command: "messages", description: "Messages from your clinic" },
  { command: "ask", description: "Ask a question about your record" },
  { command: "language", description: "Choose your language" },
  { command: "settings", description: "Reminders, quiet hours, voice" },
  { command: "unlink", description: "Disconnect this chat from your account" },
  { command: "help", description: "What this bot can do" },
];
const DESCRIPTION = "Your medicines, dose reminders, appointments and messages from your clinic, and cited answers about your own record. Link this chat to your Niramaya account to begin.";
const SHORT = "Medicine reminders and your Niramaya record.";

async function call(method: string, body: object) {
  const r = await fetch(`${root}/bot${token}/${method}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = (await r.json().catch(() => ({}))) as { ok?: boolean; description?: string };
  console.log(`${method}: ${j.ok ? "ok" : `FAILED ${j.description ?? r.status}`}`);
  return !!j.ok;
}
const results = [
  await call("getMe", {}),
  await call("setMyCommands", { commands: COMMANDS }),
  await call("setMyDescription", { description: DESCRIPTION }),
  await call("setMyShortDescription", { short_description: SHORT }),
];
process.exit(results.every(Boolean) ? 0 : 1);
