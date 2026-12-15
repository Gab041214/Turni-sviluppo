// Calendario in abbonamento "Turni lavoro": archivio e indirizzo pubblico del file .ics.
// L'app invia il file completo a ogni modifica (PUT); il Calendario del telefono lo rilegge dall'indirizzo (GET).
// Scrivere (attivare, aggiornare, cancellare) richiede il CODICE PERSONALE, che sta solo nel segreto
// CALENDARIO_CODICE del Worker (Cloudflare, Variabili e segreti) e nell'app di chi lo ha inserito.
// Leggere richiede solo il codice lungo e casuale contenuto nell'indirizzo.

type Kv = {
  get: (key: string) => Promise<string | null>;
  put: (key: string, value: string, opts?: { expirationTtl?: number }) => Promise<void>;
  delete: (key: string) => Promise<void>;
};

const TOKEN_RE = /^[A-Za-z0-9_-]{32,64}$/;
const MAX_BYTES = 600_000;

const norm = (s: string) => s.trim().toLocaleLowerCase("it");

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

const toHex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

/** Impronta cifrata di un codice (PBKDF2 con sale casuale): nell'archivio non resta mai il codice in chiaro. */
async function derive(code: string, saltHex: string): Promise<string> {
  const salt = Uint8Array.from((saltHex.match(/../g) ?? []).map((h) => parseInt(h, 16)));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(code), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100_000 }, key, 256);
  return toHex(bits);
}
async function hashCode(code: string): Promise<string> {
  const salt = toHex(crypto.getRandomValues(new Uint8Array(16)));
  return `${salt}:${await derive(code, salt)}`;
}
async function checkCode(code: string, stored: string): Promise<boolean> {
  const [salt, h] = stored.split(":");
  return !!salt && !!h && (await derive(code, salt)) === h;
}

// Tentativi sbagliati per nome: dopo MAX_FAILS errori il nome resta bloccato per LOCK_MS (vale per scrittura e cambio codice).
const MAX_FAILS = 5;
const LOCK_MS = 10 * 60_000;
async function readFails(kv: Kv, person: string): Promise<{ n: number; until: number }> {
  const raw = await kv.get(`fail:${person}`);
  if (!raw) return { n: 0, until: 0 };
  const [n, until] = raw.split(":").map(Number);
  const f = { n: Number.isFinite(n) ? n! : 0, until: Number.isFinite(until) ? until! : 0 };
  return f.until > 0 && f.until <= Date.now() ? { n: 0, until: 0 } : f;
}
async function addFail(kv: Kv, person: string, prev: { n: number }): Promise<void> {
  const n = prev.n + 1;
  const until = n >= MAX_FAILS ? Date.now() + LOCK_MS : 0;
  await kv.put(`fail:${person}`, `${n}:${until}`, { expirationTtl: 3600 });
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

/** Gestione dei codici dei colleghi, riservata al codice principale: elenco, creazione/azzeramento e rimozione. */
async function handleAdmin(request: Request, env: unknown): Promise<Response> {
  if (request.method !== "POST") return text("Metodo non consentito", 405);
  const kv = await findBinding<Kv>(request, env, "CALENDARIO");
  if (!kv) return text("Archivio del calendario non configurato", 503);
  const master = (await findBinding<string>(request, env, "CALENDARIO_CODICE"))?.trim();
  if (!master || master.length < 8) return text("Funzione non attiva", 503);
  const code = (request.headers.get("x-access-code") ?? "").trim();
  if (!code || (await sha256(code)) !== (await sha256(master))) return text("Codice non valido", 403);

  let body: { action?: string; name?: string; code?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return text("Richiesta non valida", 400);
  }
  let names: string[] = [];
  try {
    const raw = await kv.get("codes:index");
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    if (Array.isArray(parsed)) names = parsed.filter((x): x is string => typeof x === "string");
  } catch {
    names = [];
  }
  const name = (body.name ?? "").trim();
  if (body.action === "set") {
    const c = (body.code ?? "").trim();
    if (!name || name.length > 60 || c.length < 8 || c.length > 100) return text("Nome o codice non validi", 400);
    await kv.put(`code:${norm(name)}`, await hashCode(c));
    await kv.delete(`fail:${norm(name)}`);
    if (!names.some((n) => norm(n) === norm(name))) names.push(name);
    await kv.put("codes:index", JSON.stringify(names));
  } else if (body.action === "remove") {
    if (!name) return text("Nome non valido", 400);
    await kv.delete(`code:${norm(name)}`);
    names = names.filter((n) => norm(n) !== norm(name));
    await kv.put("codes:index", JSON.stringify(names));
  } else if (body.action !== "list") {
    return text("Azione non valida", 400);
  }
  return json({ names });
}

/** Cambio del proprio codice da parte del collega: serve il codice attuale (quello del principale si cambia solo su Cloudflare). */
async function handleChangeCode(request: Request, env: unknown): Promise<Response> {
  if (request.method !== "POST") return text("Metodo non consentito", 405);
  const kv = await findBinding<Kv>(request, env, "CALENDARIO");
  if (!kv) return text("Archivio del calendario non configurato", 503);
  const master = (await findBinding<string>(request, env, "CALENDARIO_CODICE"))?.trim();
  const hasMaster = !!master && master.length >= 8;
  const code = (request.headers.get("x-access-code") ?? "").trim();
  let person = "";
  try {
    person = norm(decodeURIComponent(request.headers.get("x-person") ?? ""));
  } catch {
    // intestazione non valida: nome vuoto
  }
  let body: { newCode?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return text("Richiesta non valida", 400);
  }
  if (!code || !person) return text("Codice non valido", 403);
  if (hasMaster && (await sha256(code)) === (await sha256(master!))) return text("Codice principale", 409);
  const stored = await kv.get(`code:${person}`);
  if (!stored) {
    const active = hasMaster || (await kv.get("codes:index")) !== null;
    return active ? text("Codice non valido", 403) : text("Funzione non attiva", 503);
  }
  const fails = await readFails(kv, person);
  if (fails.until > Date.now()) return text("Troppi tentativi", 429);
  if (!(await checkCode(code, stored))) {
    await addFail(kv, person, fails);
    return text("Codice non valido", 403);
  }
  if (fails.n > 0) await kv.delete(`fail:${person}`);
  const next = (body.newCode ?? "").trim();
  if (next.length < 8 || next.length > 100 || next === code) return text("Nuovo codice non valido", 400);
  await kv.put(`code:${person}`, await hashCode(next));
  return text("Codice cambiato", 200);
}

/** Gestisce /cal/<codice>.ics e /api/cal/<codice>; restituisce null se la richiesta non riguarda il calendario. */
export async function handleCalendarRequest(request: Request, env: unknown): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname === "/api/cal-admin") return handleAdmin(request, env);
  if (url.pathname === "/api/cal-code") return handleChangeCode(request, env);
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
  // Codici: CALENDARIO_CODICE = codice principale (può scrivere per qualsiasi nome);
  // i codici dei colleghi si creano dall'app ("Gestisci colleghi") e valgono solo per il proprio nome.
  const master = (await findBinding<string>(request, env, "CALENDARIO_CODICE"))?.trim();
  const hasMaster = !!master && master.length >= 8;
  if (!hasMaster && (await kv.get("codes:index")) === null) return text("Funzione non attiva", 503);
  const code = (request.headers.get("x-access-code") ?? "").trim();
  let person = "";
  try {
    person = norm(decodeURIComponent(request.headers.get("x-person") ?? ""));
  } catch {
    // intestazione non valida: nome vuoto
  }
  const hash = code ? await sha256(code) : "";
  const isAdmin = hasMaster && !!code && hash === (await sha256(master!));
  if (!isAdmin) {
    let ok = false;
    if (code && person) {
      // Codici creati dall'app (Gestisci colleghi): nell'archivio c'è solo l'impronta cifrata.
      const stored = await kv.get(`code:${person}`);
      const fails = await readFails(kv, person);
      if (fails.until > Date.now()) return text("Troppi tentativi", 429);
      ok = !!stored && (await checkCode(code, stored));
      if (ok && fails.n > 0) await kv.delete(`fail:${person}`);
      else if (!ok && stored) await addFail(kv, person, fails);
    }
    if (!ok) return text("Codice non valido", 403);
  }
  // Ogni calendario appartiene a un nome (registrato al primo invio): gli altri non possono toccarlo.
  const ownerKey = `own:${token}`;
  const owner = await kv.get(ownerKey);
  if (!isAdmin) {
    const exists = (await kv.get(`ics:${token}`)) !== null;
    if (owner ? owner !== person : exists) return text("Calendario di un'altra persona", 403);
  }

  if (request.method === "DELETE") {
    await kv.delete(`ics:${token}`);
    await kv.delete(ownerKey);
    return text("Eliminato", 200);
  }

  const body = await request.text();
  if (body.length > MAX_BYTES || !body.startsWith("BEGIN:VCALENDAR")) return text("File non valido", 400);
  await kv.put(`ics:${token}`, body);
  if (person && !owner) await kv.put(ownerKey, person);
  return text("Salvato", 200);
}
