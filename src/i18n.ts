import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const dir = join(fileURLToPath(new URL(".", import.meta.url)), "i18n");
const catalogues: Record<string, Record<string, string>> = {};
for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) catalogues[f.slice(0, -5)] = JSON.parse(readFileSync(join(dir, f), "utf8"));

export const LANGUAGES: [string, string][] = [["en", "English"], ["hi", "हिन्दी"], ["ml", "മലയാളം"], ["ta", "தமிழ்"], ["te", "తెలుగు"], ["kn", "ಕನ್ನಡ"], ["bn", "বাংলা"], ["mr", "मराठी"]];
export const isLang = (c: string | undefined): c is string => !!c && LANGUAGES.some(([x]) => x === c);
/** "hi-IN" and "hi" both give "hi". */
export const fromTelegram = (code?: string): string | undefined => { const c = code?.slice(0, 2).toLowerCase(); return isLang(c) ? c : undefined; };

/** Looks up in the chat's language, falls back to English, then to the key. {name} placeholders are filled from vars. */
export function t(lang: string, key: string, vars: Record<string, string | number> = {}): string {
  const raw = catalogues[lang]?.[key] ?? catalogues.en?.[key] ?? key;
  return raw.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? `{${k}}`));
}

export function errorText(lang: string, code: string, fallback: string): string {
  const k = `error.${code}`;
  const s = t(lang, k);
  return s === k ? fallback || t(lang, "error.generic") : s;
}

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
