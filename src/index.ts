import { checkConfig, config } from "./config.js";
import { log } from "./log.js";

const problems = checkConfig();
if (problems.length) { for (const p of problems) console.error(p); process.exit(1); }

const { createBot } = await import("./bot.js");
const { runOutbox } = await import("./outbox.js");
const { startServer } = await import("./server.js");

const bot = createBot();
await bot.init();
log("info", "starting", { bot: bot.botInfo.username, mode: config.mode, api: config.api });
const server = startServer(bot);
const timer = setInterval(() => void runOutbox(bot), config.pollSeconds * 1000);
void runOutbox(bot);

if (config.mode === "webhook") {
  await bot.api.setWebhook(config.webhookUrl, { secret_token: config.webhookSecret, allowed_updates: ["message", "callback_query"], drop_pending_updates: false });
  log("info", "webhook_set");
}

let stopping = false;
async function stop(signal: string) {
  if (stopping) return;
  stopping = true;
  log("info", "stopping", { signal });
  clearInterval(timer);
  const hard = setTimeout(() => process.exit(1), 15_000); hard.unref();
  if (config.mode === "polling") await bot.stop().catch(() => undefined);  // the webhook stays registered, so a restart loses nothing
  await new Promise<void>((r) => server.close(() => r()));
  await runOutbox(bot).catch(() => undefined);  // let a run in flight finish
  process.exit(0);
}
process.on("SIGINT", () => void stop("SIGINT"));
process.on("SIGTERM", () => void stop("SIGTERM"));
process.on("unhandledRejection", (e) => log("error", "unhandled_rejection", { name: (e as Error)?.name }));

if (config.mode === "polling") {
  // start() clears any webhook first, then long polls. Pending updates are kept.
  await bot.start({ drop_pending_updates: false, allowed_updates: ["message", "callback_query"], onStart: () => log("info", "polling") });
}
