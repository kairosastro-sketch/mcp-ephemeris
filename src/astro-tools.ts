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
  allPositions,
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
  return allPositions(jd)[key]?.longitude;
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
const MAX_ITERS = 42; // ~2^-42 jour ≈ fraction de ms : largement suffisant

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
      out.push({ jd: tJd, station: retro(tJd + 1e-6) ? "retrograde" : "direct" });
    }
    prev = jd;
    rPrev = rCur;
  }
  return out;
}
