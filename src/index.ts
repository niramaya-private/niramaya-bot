import { config } from "./config.js";
import { createBot, remindOnce } from "./bot.js";

const bot = createBot();
const me = await bot.api.getMe();
console.log(`niramaya bot @${me.username} running, API ${config.api}`);
const timer = setInterval(() => remindOnce(bot).catch((e) => console.error("reminder loop", e)), config.reminderSeconds * 1000);
const stop = async () => { clearInterval(timer); await bot.stop(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
await bot.start({ drop_pending_updates: false, allowed_updates: ["message", "callback_query"] });
