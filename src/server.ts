import { createServer, type Server } from "node:http";
import { timingSafeEqual } from "node:crypto";
import type { Bot, } from "grammy";
import type { Update } from "grammy/types";
import { config } from "./config.js";
import { C } from "./kit.js";
import { log, metrics } from "./log.js";

/** One small HTTP server: the webhook (webhook mode), health and metrics. Behind the proxy these live under /bot/. */
export function startServer(bot: Bot<C>): Server {
  const started = Date.now();
  const secret = Buffer.from(config.webhookSecret);
  const secretOk = (h: string | string[] | undefined) => { const got = Buffer.from(typeof h === "string" ? h : ""); return got.length === secret.length && timingSafeEqual(got, secret); };
  /** Telegram posts each update here. A wrong secret is refused (401). Handler errors are answered to the patient by the bot's own error handler and
   *  the request still gets 200: a 500 would make Telegram send the same update again. */
  async function webhook(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) {
    if (!secretOk(req.headers["x-telegram-bot-api-secret-token"])) { res.statusCode = 401; return void res.end(); }
    const chunks: Buffer[] = []; let size = 0;
    for await (const c of req) { size += (c as Buffer).length; if (size > 1_000_000) { res.statusCode = 413; return void res.end(); } chunks.push(c as Buffer); }
    let update: Update;
    try { update = JSON.parse(Buffer.concat(chunks).toString()) as Update; } catch { res.statusCode = 400; return void res.end(); }
    await bot.handleUpdate(update).catch((err) => bot.errorHandler(err));
    res.statusCode = 200; res.end("{}");
  }
  const server = createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0].replace(/^\/bot(?=\/)/, "");
    if (path === "/webhook" && req.method === "POST" && config.mode === "webhook") {
      webhook(req, res).catch((e) => { log("error", "webhook_error", { name: (e as Error).name }); if (!res.headersSent) { res.statusCode = 500; res.end(); } });
      return;
    }
    if (path === "/healthz") {
      // unhealthy when the outbox loop has stopped, so the orchestrator restarts a stuck container
      const loopOk = metrics.lastLoopAt === 0 ? Date.now() - started < 60_000 : Date.now() - metrics.lastLoopAt < Math.max(config.pollSeconds * 5, 60) * 1000;
      res.writeHead(loopOk ? 200 : 503, { "Content-Type": "application/json" });
      return void res.end(JSON.stringify({ status: loopOk ? "ok" : "stalled", mode: config.mode, uptime_s: Math.floor((Date.now() - started) / 1000), api_ok_age_s: metrics.lastApiOkAt ? Math.floor((Date.now() - metrics.lastApiOkAt) / 1000) : null }));
    }
    if (path === "/metrics") { res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4" }); return void res.end(metrics.text()); }
    res.writeHead(404); res.end();
  });
  server.listen(config.port, () => log("info", "listening", { port: config.port, mode: config.mode }));
  return server;
}
