// ============================================================
// astro-tools — calculs dérivés + solveurs (Tier B)
// ------------------------------------------------------------
// Fonctions PURES construites au-dessus des primitives du moteur
// @astro-platform/ephemeris (allPositions, computeChartFromJD,
// isRetrograde, calculateAspects, ASPECT_TYPES). Le LLM ne calcule
// jamais : ces solveurs échantillonnent le moteur et bisectent.
//
// Aucune dépendance réseau, aucun état. Chaque fonction prend des
// JD UT et retourne des données structurées ; le formatage (noms de
// signes FR, dates ISO) reste dans index.ts.
// ============================================================

import {
  longitudeOf,
  isRetrograde,
  ASPECT_TYPES,
} from "@astro-platform/ephemeris";

export const SIGNS_FR = [
  "Bélier", "Taureau", "Gémeaux", "Cancer", "Lion", "Vierge",
  "Balance", "Scorpion", "Sagittaire", "Capricorne", "Verseau", "Poissons",
] as const;

// ── Constantes de conversion temps ────────────────────────
const JD_UNIX_EPOCH = 2440587.5;
const MS_PER_DAY = 86400000;
/** Année julienne moyenne (jours) — pour approcher un anniversaire. */
export const JULIAN_YEAR = 365.25;

/** JD UT → Date JS (UTC). */
export function jdToDate(jd: number): Date {
  return new Date((jd - JD_UNIX_EPOCH) * MS_PER_DAY);
}
/** Date JS (UTC) → JD UT. */
export function dateToJd(d: Date): number {
  return d.getTime() / MS_PER_DAY + JD_UNIX_EPOCH;
}

// ── Helpers angulaires ─────────────────────────────────────
/** Normalise dans [0, 360). */
export function n360(x: number): number {
  return ((x % 360) + 360) % 360;
}
/** Ramène un écart d'angle dans (-180, 180]. */
export function wrap180(x: number): number {
  return ((x + 180) % 360 + 360) % 360 - 180;
}
/** Séparation angulaire absolue (0-180) entre deux longitudes. */
export function angularSep(a: number, b: number): number {
  return Math.abs(wrap180(a - b));
}
/** Index de signe (0-11) d'une longitude. */
export function signIdxOf(lon: number): number {
  return Math.floor(n360(lon) / 30) % 12;
}
/**
 * Point milieu circulaire de deux longitudes, le long du plus court arc
 * (convention thème composite par mi-points). Retourne [0, 360).
 */
export function circularMidpoint(a: number, b: number): number {
  return n360(a + wrap180(b - a) / 2);
}

/** Longitude écliptique d'un corps à un JD (depuis le moteur actif). */
export function bodyLongitude(key: string, jd: number): number | undefined {
  return longitudeOf(key, jd);
}

// ── Aspects croisés entre deux jeux de positions ───────────
// Réutilise ASPECT_TYPES (table canonique des 6 majeurs) + bonus d'orbe
// +2° si un luminaire est impliqué, exactement comme le moteur natal /
// les transits. Utilisé par transits ET synastrie (C1-FIX du moteur).
const NOISE_KEYS = new Set([
  "fortune", "southNode", "ceres", "pallas", "juno", "vesta", "lilithTrue",
]);

export interface CrossAspect {
  a: string;
  b: string;
  type: string;
  typeFr: string;
  symbol: string;
  tone: "h" | "t" | "n";
  orb: number;
  exact: boolean;
}

/**
 * Aspects majeurs entre chaque corps de `left` et chaque corps de `right`.
 * `left`/`right` sont des Record<key, {longitude}>. Pour les transits, left =
 * transit et right = natal ; pour la synastrie, left = personne A, right = B.
 */
export function crossAspects(
  left: Record<string, { longitude: number }>,
  right: Record<string, { longitude: number }>,
): CrossAspect[] {
  const out: CrossAspect[] = [];
  for (const [lk, lp] of Object.entries(left)) {
    if (NOISE_KEYS.has(lk)) continue;
    for (const [rk, rp] of Object.entries(right)) {
      if (NOISE_KEYS.has(rk)) continue;
      const sep = angularSep(lp.longitude, rp.longitude);
      for (const a of ASPECT_TYPES) {
        const isLum = lk === "sun" || lk === "moon" || rk === "sun" || rk === "moon";
        const maxOrb = a.orb + (isLum ? 2 : 0);
        const o = Math.abs(sep - a.angle);
        if (o <= maxOrb) {
          out.push({
            a: lk, b: rk,
            type: a.type, typeFr: a.nameFr, symbol: a.symbol, tone: a.tone,
            orb: Number(o.toFixed(2)), exact: o < 1,
          });
        }
      }
    }
  }
  return out.sort((x, y) => x.orb - y.orb);
}

/** Résumé harmonie/tension d'une liste d'aspects croisés. */
export function toneSummary(aspects: CrossAspect[]) {
  let harmoniques = 0, tensions = 0, neutres = 0;
  for (const a of aspects) {
    if (a.tone === "h") harmoniques++;
    else if (a.tone === "t") tensions++;
    else neutres++;
  }
  return { total: aspects.length, harmoniques, tensions, neutres };
}

/**
 * Angles du composite : mi-points des deux Milieux du Ciel et des deux
 * Ascendants. Un mi-point d'Ascendants peut tomber du mauvais côté : on le
 * retourne pour que l'Ascendant reste à l'est du Milieu du Ciel.
 */
export function compositeAngles(a: { asc: number; mc: number }, b: { asc: number; mc: number }) {
  const mc = circularMidpoint(a.mc, b.mc);
  const asc = circularMidpoint(a.asc, b.asc);
  return { mc, asc: n360(asc - mc) < 180 ? asc : n360(asc + 180) };
}

/** Aspects entre les points d'un même thème, chaque paire une fois. */
export function innerAspects(points: Record<string, { longitude: number }>): CrossAspect[] {
  const keys = Object.keys(points);
  return keys.flatMap((k, i) => crossAspects({ [k]: points[k]! }, Object.fromEntries(keys.slice(i + 1).map((o) => [o, points[o]!]))))
    .sort((x, y) => x.orb - y.orb);
}

// ── Thème composite (mi-points) ────────────────────────────
export interface CompositeBody {
  corps: string;
  longitude: number;
  signIdx: number;
}
/**
 * Positions composite = mi-point circulaire de chaque corps commun aux
 * deux thèmes. Convention « composite par mi-points » (Robert Hand).
 */
export function compositePositions(
  a: Record<string, { longitude: number }>,
  b: Record<string, { longitude: number }>,
): CompositeBody[] {
  const out: CompositeBody[] = [];
  for (const key of Object.keys(a)) {
    if (NOISE_KEYS.has(key)) continue;
    const bp = b[key];
    if (!bp) continue;
    const lon = circularMidpoint(a[key]!.longitude, bp.longitude);
    out.push({ corps: key, longitude: Number(lon.toFixed(4)), signIdx: signIdxOf(lon) });
  }
  return out;
}

// ── Solveurs (bisection) ───────────────────────────────────
// Pas initial ≤ 2 j : 2 / 2^28 j < 1 ms. Au-delà on paie des calculs de
// positions pour rien (les bissections dominent le coût d'un scan lunaire).
const MAX_ITERS = 28;

// ── MCP-BOUNDS-V1 : plafonds de plage ──────────────────────
// Les scans sont SYNCHRONES dans l'unique process Node de l'API : sans
// plafond, une plage de 300 ans sur l'endpoint public (sans compte) gelait
// tout le site pendant plusieurs minutes.
/** Pas de scan (jours). Un signe lunaire dure ≥ 1,9 j ; deux stations sont
 * séparées d'au moins 19 j (Mercure) : aucun événement n'est sauté. */
export const INGRESS_STEP_DAYS = 1;
export const STATION_STEP_DAYS = 2;
/** Plage maximale (années) par requête. */
export const MAX_INGRESS_YEARS = 30;
export const MAX_MOON_INGRESS_YEARS = 3;
export const MAX_STATION_YEARS = 30;

/** Refuse une plage inversée, vide ou trop longue, avec un message actionnable. */
export function assertScanRange(j0: number, j1: number, maxYears: number, what: string): void {
  if (!(j1 > j0)) throw new Error("`end` doit être postérieur à `start`.");
  // + 1 j : « N années » civiles peuvent dépasser N × 365,25 j d'une fraction de jour.
  if (j1 - j0 > maxYears * JULIAN_YEAR + 1) {
    throw new Error(
      `Plage trop longue pour ${what} : ${maxYears} ans maximum par requête. ` +
      "Découpe la période en plusieurs appels.",
    );
  }
}

/**
 * Bisection sur une fonction CONTINUE f, entre j0 (f<=0) et j1 (f>0).
 * Retourne le JD où f≈0. Suppose un unique changement de signe montant.
 */
function bisectZero(f: (jd: number) => number, j0: number, j1: number): number {
  let lo = j0, hi = j1;
  for (let i = 0; i < MAX_ITERS; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) <= 0) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * Bisection sur une fonction en ESCALIER (valeur discrète) : trouve le JD de
 * la transition entre j0 et j1, sachant que value(j0) !== value(j1).
 */
function bisectFlip<T>(value: (jd: number) => T, j0: number, j1: number): number {
  const v0 = value(j0);
  let lo = j0, hi = j1;
  for (let i = 0; i < MAX_ITERS; i++) {
    const mid = (lo + hi) / 2;
    if (value(mid) === v0) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * Retour d'un corps à une longitude cible : premier instant dans
 * [jdStart, jdEnd] où la longitude (croissante) franchit `target`.
 * Convient au Soleil (retour solaire) et à la Lune (retour lunaire),
 * dont la longitude croît de façon monotone à l'échelle du pas.
 */
export function findLongitudeReturn(
  key: string,
  target: number,
  jdStart: number,
  jdEnd: number,
  step: number,
): number | null {
  const f = (jd: number) => wrap180((bodyLongitude(key, jd) ?? NaN) - target);
  let prev = jdStart;
  let fprev = f(prev);
  for (let jd = jdStart + step; jd <= jdEnd + 1e-9; jd += step) {
    const fcur = f(jd);
    // Croisement montant de 0 (le corps rattrape puis dépasse la cible).
    if (fprev <= 0 && fcur > 0 && (fcur - fprev) < 180) {
      return bisectZero(f, prev, jd);
    }
    prev = jd;
    fprev = fcur;
  }
  return null;
}

export interface IngressEvent {
  jd: number;
  deSigneIdx: number;
  versSigneIdx: number;
}
/**
 * Changements de signe d'un corps sur [jdStart, jdEnd]. Robuste au sens de
 * déplacement (direct ou rétrograde) : on bisecte la transition d'index de
 * signe, sans supposer la direction.
 */
export function findIngresses(
  key: string,
  jdStart: number,
  jdEnd: number,
  step: number,
): IngressEvent[] {
  const sIdx = (jd: number) => signIdxOf(bodyLongitude(key, jd) ?? NaN);
  const out: IngressEvent[] = [];
  let prev = jdStart;
  let sPrev = sIdx(prev);
  for (let jd = jdStart + step; jd <= jdEnd + 1e-9; jd += step) {
    const sCur = sIdx(jd);
    if (sCur !== sPrev) {
      const tJd = bisectFlip(sIdx, prev, jd);
      out.push({ jd: tJd, deSigneIdx: sPrev, versSigneIdx: sIdx(tJd + 1e-6) });
    }
    prev = jd;
    sPrev = sCur;
  }
  return out;
}

export interface StationEvent {
  jd: number;
  /** "retrograde" = passage direct→rétrograde ; "direct" = rétro→direct. */
  station: "retrograde" | "direct";
}
/**
 * Stations (changements de direction) d'un corps sur [jdStart, jdEnd].
 * Bisecte le basculement du statut rétrograde routé par le moteur.
 */
export function findRetrogradeStations(
  key: string,
  jdStart: number,
  jdEnd: number,
  step: number,
): StationEvent[] {
  const retro = (jd: number) => isRetrograde(key, jd);
  const out: StationEvent[] = [];
  let prev = jdStart;
  let rPrev = retro(prev);
  for (let jd = jdStart + step; jd <= jdEnd + 1e-9; jd += step) {
    const rCur = retro(jd);
    if (rCur !== rPrev) {
      const tJd = bisectFlip(retro, prev, jd);
      // MCP-STATION-LABEL-V1 : le sens se lit sur l'état en fin de pas
      // (rCur), pas sur retro(tJd + 1e-6). Près d'une station de Mars ou
      // Jupiter la vitesse vaut ~1e-8 °/j : le point bissecté tombe à
      // quelques microjours du vrai basculement et tJd + 1e-6 relisait
      // l'ancien état, d'où des libellés inversés (Jupiter 13/12/2026,
      // Mars 10/01/2027). Même règle que detectStationsForPlanet.
      out.push({ jd: tJd, station: rCur ? "retrograde" : "direct" });
    }
    prev = jd;
    rPrev = rCur;
  }
  return out;
}

// ── MCP-TRANSIT-DATES-V1 : passages exacts des transits ────
/** Demi-largeur de la fenêtre d'un passage (degrés). */
export const CONTACT_ORB = 1;
/** Plage maximale par requête : années, et jours pour la Lune (~100 passages par mois). */
export const MAX_CONTACT_YEARS = 3;
export const MAX_MOON_CONTACT_DAYS = 62;
const CONTACT_STEP_DAYS = 1;
const MAJOR_ANGLES = new Set([0, 60, 90, 120, 180]);

export interface TransitContact {
  /** Clé du point natal visé. */
  point: string;
  typeFr: string;
  symbol: string;
  /** Entrée et sortie de la fenêtre de 1° ; null = hors de la plage demandée. */
  from: number | null;
  to: number | null;
  /** Instants exacts (plusieurs si le corps rétrograde sur le point). */
  exact: number[];
  /** Sans contact exact : station au plus près du point. */
  closest: { jd: number; orb: number } | null;
  /** Sans contact exact : le passage au plus près tombe hors de la plage, de ce côté. */
  outside: "avant" | "apres" | null;
}

/**
 * Passages d'un corps à moins de 1° d'un aspect majeur à chaque point natal.
 * La plage est découpée en tronçons MONOTONES (bornes : pas d'un jour et
 * stations) : sur chacun, un degré donné est franchi une fois au plus, donc
 * aucun aller-retour près d'une station n'est manqué.
 */
export function findTransitContacts(
  key: string,
  points: Record<string, number>,
  jdStart: number,
  jdEnd: number,
): TransitContact[] {
  const lon = (jd: number) => bodyLongitude(key, jd) ?? NaN;

  const ts: number[] = [];
  for (let t = jdStart; t < jdEnd; t += CONTACT_STEP_DAYS) ts.push(t);
  ts.push(jdEnd);

  // Stations insérées comme bornes de tronçon.
  const stations = new Set<number>();
  if (key !== "sun" && key !== "moon") {
    const knots: number[] = [];
    let rPrev = isRetrograde(key, ts[0]!);
    for (let i = 0; i < ts.length; i++) {
      const r = isRetrograde(key, ts[i]!);
      if (r !== rPrev) {
        const s = bisectFlip((jd) => isRetrograde(key, jd), ts[i - 1]!, ts[i]!);
        knots.push(s);
        stations.add(s);
      }
      knots.push(ts[i]!);
      rPrev = r;
    }
    ts.splice(0, ts.length, ...knots);
  }

  // Longitudes déroulées (sans saut à 360°).
  const us: number[] = [lon(ts[0]!)];
  for (let i = 1; i < ts.length; i++) us.push(us[i - 1]! + wrap180(lon(ts[i]!) - us[i - 1]!));
  if (us.some((u) => !Number.isFinite(u))) throw new Error(`Longitude indisponible pour ${key}.`);

  /** Instants où la longitude déroulée franchit `target` (modulo 360). */
  const crossings = (target: number): number[] => {
    const out: number[] = [];
    for (let i = 1; i < ts.length; i++) {
      const u0 = us[i - 1]!, u1 = us[i]!;
      const lo = Math.min(u0, u1), hi = Math.max(u0, u1);
      const c = target + 360 * Math.ceil((lo - target) / 360);
      // Tronçon semi-ouvert [u0, u1[ : un franchissement sur une borne compte une fois.
      if (c > hi || c === u1) continue;
      const up = u1 > u0;
      out.push(bisectFlip((jd) => (u0 + wrap180(lon(jd) - u0) > c) === up, ts[i - 1]!, ts[i]!));
    }
    return out;
  };

  const out: TransitContact[] = [];
  for (const [point, natal] of Object.entries(points)) {
    for (const a of ASPECT_TYPES) {
      if (!MAJOR_ANGLES.has(a.angle)) continue;
      const targets = a.angle === 0 || a.angle === 180 ? [natal + a.angle] : [natal + a.angle, natal - a.angle];
      for (const target of targets) {
        const orbAt = (i: number) => Math.abs(wrap180(us[i]! - target));
        const edges = [...crossings(target - CONTACT_ORB), ...crossings(target + CONTACT_ORB)].sort((x, y) => x - y);
        const inside = orbAt(0) < CONTACT_ORB;
        if (!edges.length && !inside) continue;
        const exacts = crossings(target);
        const bounds: (number | null)[] = inside ? [null, ...edges] : edges;
        for (let i = 0; i < bounds.length; i += 2) {
          const from = bounds[i]!, to = bounds[i + 1] ?? null;
          const within = (jd: number) => jd >= (from ?? jdStart) && jd <= (to ?? jdEnd);
          const exact = exacts.filter(within);
          let closest: TransitContact["closest"] = null;
          if (!exact.length) {
            ts.forEach((t, k) => {
              if (stations.has(t) && within(t) && (!closest || orbAt(k) < closest.orb)) closest = { jd: t, orb: orbAt(k) };
            });
          }
          // Fenêtre coupée par la plage : si l'orbe est plus serré au bord que
          // partout ailleurs, le vrai passage au plus près est au-delà.
          let outside: TransitContact["outside"] = null;
          if (!exact.length) {
            const near = closest as TransitContact["closest"];
            const before = from === null ? orbAt(0) : Infinity;
            const after = to === null ? orbAt(ts.length - 1) : Infinity;
            if (Math.min(before, after) < (near?.orb ?? Infinity)) {
              outside = before <= after ? "avant" : "apres";
              closest = null;
            }
          }
          out.push({ point, typeFr: a.nameFr, symbol: a.symbol, from, to, exact, closest, outside });
        }
      }
    }
  }
  const when = (c: TransitContact) => c.exact[0] ?? c.closest?.jd ?? c.from ?? jdStart;
  return out.sort((x, y) => when(x) - when(y));
}

// ── MCP-WHEEL-PARITY-V1 : termes égyptiens ─────────────────
// Même table que la roue 3D (apps/web/src/lib/astro/sky3d-chrome.ts) :
// Ptolémée / Vettius Valens, pour chaque signe (Bélier → Poissons) les 5
// segments [planète maîtresse, degré de fin dans le signe].
export const EGYPTIAN_TERMS: ReadonlyArray<ReadonlyArray<readonly [string, number]>> = [
  [["jupiter", 6], ["venus", 12], ["mercury", 20], ["mars", 25], ["saturn", 30]],
  [["venus", 8], ["mercury", 14], ["jupiter", 22], ["saturn", 27], ["mars", 30]],
  [["mercury", 6], ["jupiter", 12], ["venus", 17], ["mars", 24], ["saturn", 30]],
  [["mars", 7], ["venus", 13], ["mercury", 19], ["jupiter", 26], ["saturn", 30]],
  [["jupiter", 6], ["venus", 11], ["saturn", 18], ["mercury", 24], ["mars", 30]],
  [["mercury", 7], ["venus", 17], ["jupiter", 21], ["mars", 28], ["saturn", 30]],
  [["saturn", 6], ["mercury", 14], ["jupiter", 21], ["venus", 28], ["mars", 30]],
  [["mars", 7], ["venus", 11], ["mercury", 19], ["jupiter", 24], ["saturn", 30]],
  [["jupiter", 12], ["venus", 17], ["mercury", 21], ["saturn", 26], ["mars", 30]],
  [["mercury", 7], ["jupiter", 14], ["venus", 22], ["saturn", 26], ["mars", 30]],
  [["mercury", 7], ["venus", 13], ["jupiter", 20], ["mars", 25], ["saturn", 30]],
  [["venus", 12], ["jupiter", 16], ["mercury", 19], ["mars", 28], ["saturn", 30]],
];

/** Terme égyptien d'une longitude : planète maîtresse + bornes (degrés dans le signe). */
export function egyptianTermOf(lon: number): { maitre: string; debut: number; fin: number } {
  const l = n360(lon);
  const si = Math.min(11, Math.floor(l / 30));
  const deg = l - si * 30;
  let from = 0;
  for (const [ruler, to] of EGYPTIAN_TERMS[si]) {
    if (deg < to) return { maitre: ruler, debut: from, fin: to };
    from = to;
  }
  const last = EGYPTIAN_TERMS[si][4];
  return { maitre: last[0], debut: EGYPTIAN_TERMS[si][3][1], fin: 30 };
}

// ── MCP-WHEEL-PARITY-V1 : arc solaire ──────────────────────
/**
 * Arc solaire à l'instant `targetJd` : Soleil progressé (un jour = un an,
 * même pas que get_secondary_progressions) − Soleil natal, cumulé sans saut
 * à 0°. Même définition que la roue 3D (route GET /natal/:id/solar-arc).
 */
export function solarArcAt(natalJd: number, targetJd: number): { ageYears: number; arc: number } | undefined {
  const ageYears = (targetJd - natalJd) / JULIAN_YEAR;
  const natalSun = bodyLongitude("sun", natalJd);
  const progSun = bodyLongitude("sun", natalJd + ageYears);
  if (natalSun === undefined || progSun === undefined) return undefined;
  // Le Soleil avance d'environ 1°/an : on ramène l'écart à l'arc cumulé attendu.
  const approx = ageYears * 0.9856;
  const arc = approx + wrap180(progSun - natalSun - approx);
  return { ageYears, arc };
}
// MCP-WHEEL-PARITY-V1 applied
