/** All configuration comes from environment variables, named like the SSM parameters. Nothing is read from disk. */
const env = process.env;
const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) ? Number(v) : d);

const webhookUrl = (env.TELEGRAM_WEBHOOK_URL ?? "").trim();
export const config = {
  token: (env.TELEGRAM_BOT_TOKEN ?? env.BOT_TOKEN ?? "").trim(),
  api: (env.API_BASE_URL ?? "http://localhost:8000").replace(/\/$/, ""),
  botKey: env.BOT_API_KEY ?? "",
  telegramRoot: env.TELEGRAM_API_ROOT || undefined, // the local simulator (tools/sim_telegram.ts) instead of api.telegram.org
  mode: ((env.BOT_MODE ?? (webhookUrl ? "webhook" : "polling")) as "webhook" | "polling"),
  webhookUrl,                                       // public HTTPS URL Telegram posts to, for example https://nirmaya.omrajpal.in/bot/webhook
  webhookSecret: env.TELEGRAM_WEBHOOK_SECRET ?? "", // Telegram sends it back in X-Telegram-Bot-Api-Secret-Token
  port: num(env.PORT, 8080),
  pollSeconds: num(env.REMINDER_SECONDS, 20),       // how often the outbox is asked for what is due
  rateLimitPerMin: num(env.RATE_LIMIT_PER_MIN, 30),
  sendFakeVoice: env.VOICE_SEND_FAKE === "1",       // the offline stand-in voice is a tone: only the simulator wants it
  logLevel: env.LOG_LEVEL ?? "info",
};

export function checkConfig(): string[] {
  const bad: string[] = [];
  if (!config.token) bad.push("TELEGRAM_BOT_TOKEN is required (any text works with the simulator).");
  if (!config.botKey) bad.push("BOT_API_KEY is required: it must equal BOT_API_KEY of the API.");
  if (config.mode === "webhook") {
    if (!/^https:\/\//.test(config.webhookUrl) && !config.telegramRoot) bad.push("TELEGRAM_WEBHOOK_URL must be an https URL in webhook mode.");
    if (!/^[A-Za-z0-9_-]{16,256}$/.test(config.webhookSecret)) bad.push("TELEGRAM_WEBHOOK_SECRET must be 16 to 256 characters of A-Z a-z 0-9 _ - in webhook mode.");
  }
  return bad;
}
