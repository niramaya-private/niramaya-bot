import { config } from "./config.js";
import { store } from "./store.js";

export class ApiError extends Error {
  constructor(public code: string, message: string, public status: number) { super(message); }
}

const refreshing = new Map<number, Promise<boolean>>();

/** One refresh per chat at a time: the server rotates refresh tokens, so two at once would end the session. */
function refresh(chat: number): Promise<boolean> {
  const running = refreshing.get(chat);
  if (running) return running;
  const p = (async () => {
    const s = store.get(chat);
    if (!s.refresh) return false;
    try {
      const r = await fetch(`${config.api}/api/auth/refresh`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refresh_token: s.refresh }) });
      if (!r.ok) throw new Error("refresh refused");
      const j = (await r.json()) as { data: { access_token: string; refresh_token: string } };
      s.access = j.data.access_token; s.refresh = j.data.refresh_token; store.save();
      return true;
    } catch {
      store.reset(chat);
      return false;
    } finally { setTimeout(() => refreshing.delete(chat), 0); }
  })();
  refreshing.set(chat, p);
  return p;
}

interface Opts { body?: unknown; form?: FormData; auth?: boolean; raw?: boolean }

export async function api<T = unknown>(chat: number, method: string, path: string, opts: Opts = {}, retry = true): Promise<T> {
  const s = store.get(chat);
  const headers: Record<string, string> = { "Accept-Language": s.lang };
  if (opts.auth !== false && s.access) headers.Authorization = `Bearer ${s.access}`;
  let body: BodyInit | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(opts.body); }
  let res: Response;
  try { res = await fetch(`${config.api}${path}`, { method, headers, body, signal: AbortSignal.timeout(30_000) }); }
  catch { throw new ApiError("NETWORK_ERROR", "Cannot reach the server.", 0); }
  if (res.ok) {
    if (opts.raw) return Buffer.from(await res.arrayBuffer()) as unknown as T;
    const j = (await res.json()) as { data: T };
    return j.data;
  }
  let e = { code: res.status >= 500 ? "SERVER_UNREACHABLE" : "UNKNOWN", message: "" };
  try { e = ((await res.json()) as { error: typeof e }).error ?? e; } catch { /* not json */ }
  if (res.status === 401 && e.code === "TOKEN_EXPIRED" && retry && opts.auth !== false) {
    if (await refresh(chat)) return api<T>(chat, method, path, opts, false);
    throw new ApiError("SESSION_ENDED", "Signed out.", 401);
  }
  if (res.status === 401 && opts.auth !== false && ["TOKEN_INVALID", "AUTH_REQUIRED"].includes(e.code)) { store.reset(chat); throw new ApiError("SESSION_ENDED", "Signed out.", 401); }
  throw new ApiError(e.code, e.message, res.status);
}
