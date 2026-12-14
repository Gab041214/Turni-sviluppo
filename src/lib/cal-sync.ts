// Calendario in abbonamento "Turni lavoro", lato app: codici salvati nel dispositivo e invio del file .ics.
// Il lato server (archivio e indirizzo pubblico) è in cal-server.ts.

const CAL_KEY = "turni.cal";

/** token = codice nell'indirizzo pubblico (lettura); code = codice personale per scrivere, resta solo nell'app;
 *  person = nominativo a cui è legato il calendario (l'invio parte solo quando in app è selezionato lui). */
export type CalKeys = { token: string; code: string; person?: string };

function random(bytes: number): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function newCalKeys(code: string, person?: string): CalKeys {
  return { token: random(24), code, person };
}

export function loadCalKeys(): CalKeys | null {
  try {
    const raw = localStorage.getItem(CAL_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<CalKeys>;
    return typeof v.token === "string" && typeof v.code === "string"
      ? { token: v.token, code: v.code, person: typeof v.person === "string" ? v.person : undefined }
      : null;
  } catch {
    return null;
  }
}

export function saveCalKeys(keys: CalKeys | null): void {
  try {
    if (keys) localStorage.setItem(CAL_KEY, JSON.stringify(keys));
    else localStorage.removeItem(CAL_KEY);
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
