import { config } from "./config.js";
import { metrics } from "./log.js";
import { sessions, type LinkSettings, type Sess } from "./state.js";
import { unlinkedLang } from "./state.js";

export class ApiError extends Error {
  constructor(public code: string, message: string, public status: number, public details?: Record<string, unknown>) { super(message); }
}

async function call<T>(method: string, path: string, init: { headers?: Record<string, string>; body?: BodyInit; raw?: boolean }): Promise<T> {
  let res: Response;
  try { res = await fetch(`${config.api}${path}`, { method, headers: init.headers, body: init.body, signal: AbortSignal.timeout(30_000) }); }
  catch { metrics.apiErrors++; throw new ApiError("NETWORK_ERROR", "Cannot reach the server.", 0); }
  if (res.ok) {
    metrics.lastApiOkAt = Date.now();
    if (init.raw) return Buffer.from(await res.arrayBuffer()) as unknown as T;
    return ((await res.json()) as { data: T }).data;
  }
  let e: { code?: string; message?: string; details?: Record<string, unknown> } = {};
  try { e = ((await res.json()) as { error: typeof e }).error ?? {}; } catch { /* not json */ }
  if (res.status >= 500) metrics.apiErrors++;
  throw new ApiError(e.code ?? (res.status >= 500 ? "SERVER_UNREACHABLE" : "UNKNOWN"), e.message ?? "", res.status, e.details);
}

/** The bot's own routes, signed with the service key. */
export const botApi = <T = unknown>(path: string, body: unknown = {}) =>
  call<T>("POST", `/api/bot${path}`, { headers: { "Content-Type": "application/json", "X-Bot-Key": config.botKey }, body: JSON.stringify(body) });

/** Public sign in routes (no token). */
export const publicApi = <T = unknown>(path: string, body: unknown, lang: string) =>
  call<T>("POST", path, { headers: { "Content-Type": "application/json", "Accept-Language": lang }, body: JSON.stringify(body) });

interface SessionReply { access_token: string; expires_in: number; name: string | null; language: string; link: LinkSettings }

/** Who is in this chat. Asks the API at most every 15 seconds: a revoked link is noticed within that time, and there is no token without a link. */
export async function getSession(chat: number, force = false, tgLang?: string): Promise<Sess> {
  const cached = sessions.get(chat);
  if (!force && cached && cached.until > Date.now()) return cached;
  let s: Sess;
  try {
    const r = await botApi<SessionReply>("/session", { chat_id: chat });
    s = { linked: true, lang: r.language, token: r.access_token, name: r.name, link: r.link, until: Date.now() + Math.min(15_000, (r.expires_in - 30) * 1000) };
  } catch (e) {
    if (!(e instanceof ApiError && e.code === "TELEGRAM_NOT_LINKED")) throw e;
    s = { linked: false, lang: unlinkedLang.get(chat) ?? tgLang ?? "en", until: Date.now() + 5_000 };
  }
  sessions.set(chat, s);
  return s;
}
export const forget = (chat: number) => sessions.delete(chat);

interface Opts { body?: unknown; form?: FormData; raw?: boolean }
/** A patient endpoint, as the linked patient. Consent checks and audit rows happen in the API like for every other client. */
export async function api<T = unknown>(chat: number, method: string, path: string, opts: Opts = {}, retry = true): Promise<T> {
  const s = await getSession(chat);
  if (!s.linked || !s.token) throw new ApiError("NOT_LINKED", "Not linked.", 401);
  const headers: Record<string, string> = { "Accept-Language": s.lang, Authorization: `Bearer ${s.token}` };
  let body: BodyInit | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(opts.body); }
  try { return await call<T>(method, path, { headers, body, raw: opts.raw }); }
  catch (e) {
    if (e instanceof ApiError && e.status === 401 && retry) { forget(chat); return api<T>(chat, method, path, opts, false); }
    throw e;
  }
}
