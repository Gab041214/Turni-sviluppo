// Calendario in abbonamento "Turni lavoro": archivio e indirizzo pubblico del file .ics.
// L'app invia il file completo a ogni modifica (PUT); il Calendario del telefono lo rilegge dall'indirizzo (GET).
// Scrivere (attivare, aggiornare, cancellare) richiede il CODICE PERSONALE, che sta solo nel segreto
// CALENDARIO_CODICE del Worker (Cloudflare, Variabili e segreti) e nell'app di chi lo ha inserito.
// Leggere richiede solo il codice lungo e casuale contenuto nell'indirizzo.

type Kv = {
  get: (key: string) => Promise<string | null>;
  put: (key: string, value: string) => Promise<void>;
  delete: (key: string) => Promise<void>;
};

const TOKEN_RE = /^[A-Za-z0-9_-]{32,64}$/;
const MAX_BYTES = 600_000;

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Un'associazione del Worker (l'archivio KV o il segreto): a seconda di come gira si trova in punti diversi. */
async function findBinding<T>(request: Request, env: unknown, name: string): Promise<T | null> {
  const pick = (e: unknown) => (e as Record<string, T | undefined> | undefined)?.[name];
  const candidates = [
    pick(env),
    pick((request as unknown as { cloudflare?: { env?: unknown } }).cloudflare?.env),
    pick((globalThis as unknown as { __env__?: unknown }).__env__),
  ];
  for (const c of candidates) if (c) return c;
  try {
    const spec = "cloudflare:workers";
    const mod = (await import(/* @vite-ignore */ spec)) as { env?: unknown };
    return pick(mod.env) ?? null;
  } catch {
    return null;
  }
}

const text = (body: string, status: number) =>
  new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });

/** Gestisce /cal/<codice>.ics e /api/cal/<codice>; restituisce null se la richiesta non riguarda il calendario. */
export async function handleCalendarRequest(request: Request, env: unknown): Promise<Response | null> {
  const url = new URL(request.url);
  const feed = url.pathname.match(/^\/cal\/([^/]+)\.ics$/);
  const api = url.pathname.match(/^\/api\/cal\/([^/]+)$/);
  if (!feed && !api) return null;

  const token = (feed ?? api)![1]!;
  if (!TOKEN_RE.test(token)) return text("Non trovato", 404);
  const kv = await findBinding<Kv>(request, env, "CALENDARIO");
  if (!kv) return text("Archivio del calendario non configurato", 503);

  if (feed) {
    if (request.method !== "GET" && request.method !== "HEAD") return text("Metodo non consentito", 405);
    const ics = await kv.get(`ics:${token}`);
    if (!ics) return text("Calendario non trovato", 404);
    return new Response(request.method === "HEAD" ? null : ics, {
      headers: { "content-type": "text/calendar; charset=utf-8", "cache-control": "no-cache" },
    });
  }

  if (request.method !== "PUT" && request.method !== "DELETE") return text("Metodo non consentito", 405);
  // Senza il segreto CALENDARIO_CODICE sul Worker la funzione è spenta per tutti.
  const secret = (await findBinding<string>(request, env, "CALENDARIO_CODICE"))?.trim();
  if (!secret || secret.length < 8) return text("Funzione non attiva", 503);
  const code = (request.headers.get("x-access-code") ?? "").trim();
  if (!code || (await sha256(code)) !== (await sha256(secret))) return text("Codice non valido", 403);

  if (request.method === "DELETE") {
    await kv.delete(`ics:${token}`);
    return text("Eliminato", 200);
  }

  const body = await request.text();
  if (body.length > MAX_BYTES || !body.startsWith("BEGIN:VCALENDAR")) return text("File non valido", 400);
  await kv.put(`ics:${token}`, body);
  return text("Salvato", 200);
}
