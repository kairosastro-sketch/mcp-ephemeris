// ============================================================
// MCP-HORIZONS-GUARD-V1 — accès à JPL Horizons (NASA)
// ------------------------------------------------------------
// Service public gratuit, interrogé à la demande de n'importe quel client :
// on garde les réponses en mémoire (elles ne changent pas), on limite les
// requêtes simultanées et leur nombre par minute, tous clients confondus.
// Pas de limite par IP ici : les clients d'un même assistant IA partagent
// les mêmes adresses.
// ============================================================

const HORIZONS_API = "https://ssd.jpl.nasa.gov/api/horizons.api";
/** MCP-BOUNDS-V1 : un Horizons muet ne doit pas retenir la connexion. */
const TIMEOUT_MS = 10_000;
/** Requêtes simultanées : au-delà, Horizons répond 503. */
const MAX_CONCURRENT = 3;
/** Requêtes par minute vers Horizons (une comparaison complète en fait 10). */
export const MAX_PER_MINUTE = 120;
/** Corps en attente ou en cours ; au-delà, on refuse au lieu de faire patienter. */
const MAX_PENDING = 40;
const MAX_CACHED = 1000;

const cache = new Map<string, number>();
const sent: number[] = [];
const waiting: Array<() => void> = [];
let running = 0;

async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (running + waiting.length >= MAX_PENDING) throw new Error("Trop de comparaisons en cours. Réessaie dans une minute.");
  if (running >= MAX_CONCURRENT) await new Promise<void>((r) => waiting.push(r)); // la place est transmise
  else running++;
  try {
    return await fn();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

function spendBudget(): void {
  const now = Date.now();
  while (sent.length && now - sent[0]! >= 60_000) sent.shift();
  if (sent.length >= MAX_PER_MINUTE) {
    throw new Error("Limite de requêtes vers JPL Horizons atteinte. Réessaie dans une minute.");
  }
  sent.push(now);
}

/** Longitude écliptique apparente (deg) d'un corps à un JD UT, depuis JPL Horizons. */
export async function horizonsLongitude(command: string, jd: number): Promise<number> {
  const key = `${command}|${jd}`;
  const known = cache.get(key);
  if (known !== undefined) return known;
  const lon = await withSlot(() => fetchLongitude(command, jd));
  if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value!);
  cache.set(key, lon);
  return lon;
}

async function fetchLongitude(command: string, jd: number): Promise<number> {
  const params = new URLSearchParams({
    format: "text", COMMAND: `'${command}'`, OBJ_DATA: "'NO'",
    MAKE_EPHEM: "'YES'", EPHEM_TYPE: "'OBSERVER'", CENTER: "'500@399'",
    TLIST: `'${jd}'`, TLIST_TYPE: "'JD'", QUANTITIES: "'31'",
    CSV_FORMAT: "'YES'", ANG_FORMAT: "'DEG'",
  });
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 400 * attempt));
    spendBudget();
    const res = await fetch(`${HORIZONS_API}?${params}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status === 503 || res.status === 429) { lastErr = new Error(`HTTP ${res.status}`); continue; }
    if (!res.ok) throw new Error(`Horizons HTTP ${res.status} (COMMAND=${command})`);
    const text = await res.text();
    const block = text.split("$$SOE")[1]?.split("$$EOE")[0];
    if (!block) throw new Error(`Bloc SOE/EOE absent (COMMAND=${command})`);
    const cols = block.trim().split("\n")[0]!.split(",").map((s) => s.trim());
    const lon = Number(cols[3]);
    if (!Number.isFinite(lon)) throw new Error(`Longitude illisible (COMMAND=${command})`);
    return lon;
  }
  throw new Error(`Horizons indisponible après 3 tentatives (COMMAND=${command}) : ${String(lastErr)}`);
}

/** Tests uniquement. */
export function _resetHorizonsForTests(): void {
  cache.clear();
  sent.length = 0;
}
