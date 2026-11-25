import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.js";

export interface Dose { medication_id: string; name: string; dose_text: string; scheduled_at: string; status: string }
export interface Session {
  state: "new" | "await_code" | "ready";
  lang: string;
  identifier?: string;
  access?: string;
  refresh?: string;
  name?: string | null;
  doses?: Dose[];          // what the buttons on the last doses message refer to
  rx?: { id: string; number: string | null }[];
  plan?: string[];
  book?: { doctors?: { id: string; name: string | null }[]; doctor?: string; day?: number; slots?: string[] };
  reminded?: string[];     // dose keys already reminded
}

/** One JSON file, written atomically. Fine for one bot process. */
const file = join(config.dataDir, "sessions.json");
mkdirSync(config.dataDir, { recursive: true });
let all: Record<string, Session> = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};

function flush() {
  const tmp = file + ".tmp";
  writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 });
  renameSync(tmp, file);
}

export const store = {
  get(chat: number): Session {
    return (all[chat] ??= { state: "new", lang: "en" });
  },
  save() { flush(); },
  reset(chat: number) { const lang = all[chat]?.lang ?? "en"; all[chat] = { state: "new", lang }; flush(); },
  chats(): number[] { return Object.keys(all).map(Number).filter((c) => all[c]?.state === "ready"); },
};
