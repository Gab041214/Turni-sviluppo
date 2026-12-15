// Calendario in abbonamento "Turni lavoro", lato app: codici salvati nel dispositivo e invio del file .ics.
// Il lato server (archivio e indirizzo pubblico) è in cal-server.ts.

const CAL_KEY = "turni.cal";
const CALS_KEY = "turni.cals";

/** token = codice nell'indirizzo pubblico (lettura); code = codice personale per scrivere, resta solo nell'app;
 *  person = nominativo a cui è legato il calendario (l'invio parte solo quando in app è selezionato lui);
 *  added = l'iscrizione sul telefono è già stata avviata da qui ("Aggiungi al Calendario" non serve più). */
export type CalKeys = { token: string; code: string; person?: string; added?: boolean };

function random(bytes: number): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function newCalKeys(code: string, person?: string): CalKeys {
  return { token: random(24), code, person };
}

/** Calendari attivati su questo dispositivo (più di uno: uno per nominativo). */
export function loadCals(): CalKeys[] {
  try {
    const parse = (v: Partial<CalKeys> | null | undefined): CalKeys | null =>
      v && typeof v.token === "string" && typeof v.code === "string"
        ? { token: v.token, code: v.code, person: typeof v.person === "string" ? v.person : undefined, added: v.added === true ? true : undefined }
        : null;
    const raw = localStorage.getItem(CALS_KEY);
    if (raw) {
      const arr = JSON.parse(raw) as unknown;
      return Array.isArray(arr) ? arr.map((x) => parse(x as Partial<CalKeys>)).filter((x): x is CalKeys => !!x) : [];
    }
    // Versione precedente: un solo calendario.
    const old = localStorage.getItem(CAL_KEY);
    const one = old ? parse(JSON.parse(old) as Partial<CalKeys>) : null;
    return one ? [one] : [];
  } catch {
    return [];
  }
}

export function saveCals(list: CalKeys[]): void {
  try {
    localStorage.removeItem(CAL_KEY);
    if (list.length) localStorage.setItem(CALS_KEY, JSON.stringify(list));
    else localStorage.removeItem(CALS_KEY);
  } catch {
    // archivio del dispositivo non disponibile
  }
}

/** Indirizzo del calendario: https per copiarlo, webcal per far partire l'abbonamento sul telefono. */
export function calUrls(token: string): { https: string; webcal: string } {
  const host = location.host;
  return { https: `https://${host}/cal/${token}.ics`, webcal: `webcal://${host}/cal/${token}.ics` };
}

/** Intestazioni di ogni richiesta: codice personale e nome a cui è legato il calendario. */
function authHeaders(keys: CalKeys): Record<string, string> {
  return { "x-access-code": keys.code, "x-person": encodeURIComponent(keys.person ?? "") };
}

/** Invia il file all'archivio: "ok", "code" (codice personale sbagliato), "name" (codice non valido per questo nome o calendario di un altro), "off" (manca il segreto sul server), "nokv" (manca l'archivio KV) oppure "error" (rete o altro). */
export async function pushCalendar(keys: CalKeys, ics: string): Promise<"ok" | "code" | "name" | "off" | "nokv" | "error"> {
  try {
    const res = await fetch(`/api/cal/${keys.token}`, {
      method: "PUT",
      headers: { ...authHeaders(keys), "content-type": "text/calendar" },
      body: ics,
    });
    if (res.ok) return "ok";
    if (res.status === 403) {
      const t = await res.text();
      return t.includes("nome") || t.includes("altra persona") ? "name" : "code";
    }
    if (res.status === 503) return (await res.text()).includes("Archivio") ? "nokv" : "off";
    return "error";
  } catch {
    return "error";
  }
}

/** Elimina il calendario dall'archivio; true se eliminato (o già assente). */
export async function deleteCalendar(keys: CalKeys): Promise<boolean> {
  try {
    const res = await fetch(`/api/cal/${keys.token}`, { method: "DELETE", headers: authHeaders(keys) });
    return res.ok;
  } catch {
    return false;
  }
}

export type AdminResult = { ok: true; names: string[] } | { ok: false; reason: "code" | "off" | "error" };

/** Gestione dei codici dei colleghi sul server (solo con il codice principale): elenco, creazione/azzeramento, rimozione. */
export async function adminCodes(
  master: string,
  body: { action: "list" } | { action: "set"; name: string; code: string } | { action: "remove"; name: string },
): Promise<AdminResult> {
  try {
    const res = await fetch("/api/cal-admin", {
      method: "POST",
      headers: { "x-access-code": master, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.status === 403) return { ok: false, reason: "code" };
    if (res.status === 503) return { ok: false, reason: "off" };
    if (!res.ok) return { ok: false, reason: "error" };
    const data = (await res.json()) as { names?: unknown };
    return { ok: true, names: Array.isArray(data.names) ? data.names.filter((x): x is string => typeof x === "string") : [] };
  } catch {
    return { ok: false, reason: "error" };
  }
}

export type ChangeCodeResult = "ok" | "wrong" | "master" | "locked" | "short" | "off" | "error";

/** Il collega cambia il proprio codice: keys.code è il codice attuale, newCode quello scelto (8-100 caratteri). L'indirizzo del calendario non cambia. */
export async function changeCode(keys: CalKeys, newCode: string): Promise<ChangeCodeResult> {
  try {
    const res = await fetch("/api/cal-code", {
      method: "POST",
      headers: { ...authHeaders(keys), "content-type": "application/json" },
      body: JSON.stringify({ newCode }),
    });
    if (res.ok) return "ok";
    if (res.status === 403) return "wrong";
    if (res.status === 409) return "master";
    if (res.status === 429) return "locked";
    if (res.status === 400) return "short";
    if (res.status === 503) return "off";
    return "error";
  } catch {
    return "error";
  }
}
