export const config = {
  token: process.env.BOT_TOKEN ?? "",
  api: (process.env.API_BASE_URL ?? "http://localhost:8000").replace(/\/$/, ""),
  telegramRoot: process.env.TELEGRAM_API_ROOT || undefined, // set to the local stand-in to run without Telegram
  dataDir: process.env.DATA_DIR ?? "./data",
  reminderSeconds: Number(process.env.REMINDER_SECONDS ?? 60),
};
if (!config.token) {
  console.error("BOT_TOKEN is required. Use any text with the local stand-in (pnpm mock).");
  process.exit(1);
}
