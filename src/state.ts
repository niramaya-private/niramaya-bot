/** Memory only, and everything here can be rebuilt from the API. A restart loses nothing that matters: the binding, the language,
 *  the settings and every reminder marker live in the API database. */
export interface LinkSettings { reminders_on: boolean; voice_reply: boolean; quiet_start: string; quiet_end: string }
export interface Sess { linked: boolean; lang: string; token?: string; name?: string | null; link?: LinkSettings; until: number }
export interface Pending { identifier?: string; step: "code"; at: number }

export const sessions = new Map<number, Sess>();   // short lived: the patient token and the linked check (60 s)
export const pendings = new Map<number, Pending>(); // an email or phone code that was asked for, 10 minutes
export const unlinkedLang = new Map<number, string>(); // language chosen before linking
export const openFlags = new Map<number, number>();    // how many safety questions are open, for the menu button
export const PENDING_MS = 10 * 60_000;
