// ============================================================
// eclipses.ts — Éclipses de Soleil et de Lune (moteur DE440)
// ------------------------------------------------------------
// Géométrie classique, à partir des positions apparentes géocentriques
// DE440 du Soleil et de la Lune (équateur vrai de date) :
//
//   • Lune : distance angulaire d de la Lune au centre de l'ombre (point
//     antisolaire). Rayons de l'ombre et de la pénombre selon Danjon
//     (parallaxe lunaire augmentée de 1/85 pour l'atmosphère) :
//       ρ_u = 1,01·π_L − s_S + π_S ,   ρ_p = 1,01·π_L + s_S + π_S
//     magnitude = (ρ + s_L − d) / (2 s_L). Maximum = minimum de d.
//   • Soleil : axe du cône d'ombre (Soleil → Lune) et plan fondamental
//     (perpendiculaire à l'axe, passant par le centre de la Terre), Terre
//     ellipsoïdale ramenée à une sphère par dilatation de l'axe polaire.
//     Maximum (« plus grande éclipse ») = axe au plus près du centre de la
//     Terre ; début/fin = premier/dernier contact de la pénombre avec la
//     Terre ; magnitude et obscuration au point de plus grande éclipse.
//   • Saros : par le nombre de lunaisons depuis une éclipse de référence
//     (223 lunaisons = un saros, 358 = un inex = série suivante).
//
// Temps : calculs en TT, entrées et sorties en JD UT (ΔT de deltat.ts).
// ============================================================

import { apparentEquatorial, type Ephemeris } from "./apparent.js";
import { deltaT } from "./deltat.js";

export type SolarEclipseKind = "total" | "annular" | "partial" | "hybrid";
export type LunarEclipseKind = "total" | "partial" | "penumbral";

export interface SolarEclipseDetails {
  magnitude: number; obscuration: number; kind: SolarEclipseKind; saros: number; sarosMember: number;
  /** JD UT du maximum : peut tomber jusqu'à un jour de l'instant demandé. */
  jdMaximum?: number;
}
export interface LunarEclipseDetails {
  magnitude: number; penumbralMagnitude: number; kind: LunarEclipseKind; saros: number; sarosMember: number;
  /** JD UT du maximum : peut tomber jusqu'à un jour de l'instant demandé. */
  jdMaximum?: number;
}
export interface NextSolarEclipse { jdMaximum: number; kind: SolarEclipseKind; begin: number | null; end: number | null; }
export interface NextLunarEclipse {
  jdMaximum: number; kind: LunarEclipseKind;
  partialBegin: number | null; partialEnd: number | null;
  penumbralBegin: number | null; penumbralEnd: number | null;
}

type V3 = [number, number, number];

const AU_KM = 149597870.7;
export const ECLIPSE_CONSTANTS = {
  earthRadius: 6378.137,             // km, équatorial (WGS84)
  earthFlattening: 1 / 298.257223563,
  sunRadius: 696000,                 // km
  moonRadius: 1737.4,                // km (rayon moyen) : pénombre, magnitudes
  // Ombre et antombre : rayon réduit aux vallées du limbe (k = 0,272281,
  // convention du canon NASA) — départage total / annulaire / hybride.
  moonRadiusUmbral: 0.2722810 * 6378.137,
  danjon: 1.01,                      // élargissement de la parallaxe lunaire
};
const SYNODIC = 29.530588861;

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const scale = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const angle = (a: V3, b: V3) => Math.atan2(norm([a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]), dot(a, b));

const toTT = (jdUT: number) => jdUT + deltaT(jdUT) / 86400;
const toUT = (jdTT: number) => jdTT - deltaT(jdTT) / 86400;

/** Vecteur géocentrique apparent (km, équateur vrai de date). */
function geoVector(eph: Ephemeris, body: number, jdTT: number): V3 {
  const { ra, dec, distAu } = apparentEquatorial(eph, body, jdTT);
  const r = Math.PI / 180, d = distAu * AU_KM;
  return [d * Math.cos(dec * r) * Math.cos(ra * r), d * Math.cos(dec * r) * Math.sin(ra * r), d * Math.sin(dec * r)];
}

/** Minimum d'une fonction unimodale sur [a, b] (section dorée). */
function goldenMin(f: (t: number) => number, a: number, b: number, tol = 1e-8): number {
  const g = (Math.sqrt(5) - 1) / 2;
  let c = b - g * (b - a), d = a + g * (b - a), fc = f(c), fd = f(d);
  while (b - a > tol) {
    if (fc < fd) { b = d; d = c; fd = fc; c = b - g * (b - a); fc = f(c); }
    else { a = c; c = d; fc = fd; d = a + g * (b - a); fd = f(d); }
  }
  return (a + b) / 2;
}

/** Racine de f entre a et b (signes opposés), par bissection. */
function bisect(f: (t: number) => number, a: number, b: number, tol = 1e-8): number | null {
  let fa = f(a);
  if (fa * f(b) > 0) return null;
  while (b - a > tol) {
    const m = (a + b) / 2, fm = f(m);
    if (fa * fm <= 0) b = m; else { a = m; fa = fm; }
  }
  return (a + b) / 2;
}

// ──────────────────────────────────────────────────────────
// Saros
// ──────────────────────────────────────────────────────────

/**
 * Lunaison (numérotation de Meeus : 0 = nouvelle lune du 6 janvier 2000)
 * de la première éclipse de chaque série de Saros, d'après le Five
 * Millennium Canon de la NASA (Espenak & Meeus). Pour une éclipse de Lune,
 * lunaison de la nouvelle lune qui précède la pleine lune.
 */
const SAROS_FIRST_LUNATION = {
  solar: { first: 100, k: [
    -21467, -20663, -20082, -19947, -18920, -18562, -19096, -17846, -17934, -19583, -19002, -18198,
    -18063, -17482, -16678, -16543, -15739, -14935, -14800, -14219, -13192, -13057, -12476, -11449,
    -11760, -11625, -10152, -12470, -12558, -11085, -11173, -10815, -9788, -9653, -9295, -8268,
    -7910, -7552, -6525, -6167, -6032, -4782, -4647, -4735, -3262, -4465, -5668, -4641,
    -4283, -4148, -3344, -2763, -2405, -1601, -1020, -885, 142, 723, 858, 1662,
    2243, 2155, 3182, 3540, 1222, 1803, 2830, 2519, 3100, 4127, 4262,
  ] },
  lunar: { first: 100, k: [
    -19296, -20276, -19026, -18891, -18756, -17729, -17371, -17236, -16209, -15628, -15493, -14466,
    -14108, -13750, -12723, -12365, -12453, -11203, -11068, -13163, -12359, -11778, -12089, -11285,
    -10481, -10346, -9542, -8961, -8603, -8022, -7218, -7083, -6279, -5475, -5563, -4759,
    -3955, -5381, -5915, -4219, -4976, -4841, -3591, -3456, -3098, -2071, -1936, -1355,
    -328, -193, 165, 1192, 1327, 1685, 2935, 2624, 752, 3786, 1914, 1826,
    3076, 3211, 3569, 4596, 4954, 5089, 6116, 6697, 6832, 7859, 8217,
  ] },
};

/** Éclipses de référence pour le numéro de série : 08/04/2024 (Saros 139), 14/03/2025 (Saros 123). */
const SAROS_REF = {
  solar: { k: 300, series: 139 },
  lunar: { k: 311, series: 123 },
};

/** Série et rang dans la série d'une éclipse, depuis l'instant de son maximum (JD TT). */
function saros(kind: "solar" | "lunar", jdTTMax: number): { saros: number; sarosMember: number } {
  const k = Math.floor((jdTTMax - 2451550.09766) / SYNODIC + (kind === "solar" ? 0.5 : 0));
  // k − k_ref = 223·i + 358·j : j = séries franchies (inex), i = saros.
  // 358 ≡ 135 (mod 223) et 135 × 38 ≡ 1 (mod 223).
  const dk = k - SAROS_REF[kind].k;
  let j = (((dk * 38) % 223) + 223) % 223;
  if (j > 111) j -= 223;
  const series = SAROS_REF[kind].series + j;
  const t = SAROS_FIRST_LUNATION[kind];
  const kFirst = t.k[series - t.first];
  if (kFirst === undefined) throw new Error(`Saros ${series} hors de la table`);
  return { saros: series, sarosMember: (k - kFirst) / 223 + 1 };
}

// ──────────────────────────────────────────────────────────
// Lune
// ──────────────────────────────────────────────────────────

interface LunarGeom { d: number; sm: number; umbra: number; penumbra: number; }

function lunarGeom(eph: Ephemeris, jdTT: number): LunarGeom {
  const C = ECLIPSE_CONSTANTS;
  const S = geoVector(eph, 10, jdTT), M = geoVector(eph, 301, jdTT);
  const rs = norm(S), rm = norm(M);
  const piM = Math.asin(C.earthRadius / rm), piS = Math.asin(C.earthRadius / rs);
  const sS = Math.asin(C.sunRadius / rs), sm = Math.asin(C.moonRadius / rm);
  return {
    d: angle(M, scale(S, -1)), sm,
    umbra: C.danjon * piM - sS + piS,
    penumbra: C.danjon * piM + sS + piS,
  };
}

function lunarAtMax(eph: Ephemeris, jdTTGuess: number, halfWindow: number) {
  const tMax = goldenMin(t => lunarGeom(eph, t).d, jdTTGuess - halfWindow, jdTTGuess + halfWindow);
  const g = lunarGeom(eph, tMax);
  const umbral = (g.umbra + g.sm - g.d) / (2 * g.sm);
  const penumbral = (g.penumbra + g.sm - g.d) / (2 * g.sm);
  return { tMax, umbral, penumbral };
}

const lunarKind = (umbral: number): LunarEclipseKind => umbral >= 1 ? "total" : umbral > 0 ? "partial" : "penumbral";

function lunarContacts(eph: Ephemeris, tMax: number, radius: (g: LunarGeom) => number) {
  const f = (t: number) => { const g = lunarGeom(eph, t); return g.d - radius(g); };
  const b = bisect(f, tMax - 0.3, tMax), e = bisect(f, tMax, tMax + 0.3);
  return b == null || e == null ? null : [toUT(b), toUT(e)] as const;
}

/** Fenêtre (jours) de part et d'autre de l'instant demandé aux fonctions de détail. */
const DETAILS_WINDOW = 1;

/**
 * DE440-ACCURACY-V1 : un « maximum » trouvé au bord de la fenêtre n'en est pas
 * un — la vraie éclipse est ailleurs, et l'on décrirait une éclipse fausse
 * (magnitude réduite, voire négative).
 */
const atWindowEdge = (tMax: number, guess: number) => Math.abs(tMax - guess) > DETAILS_WINDOW - 1e-6;

export function lunarEclipseDetails(eph: Ephemeris, jdUT: number): LunarEclipseDetails | null {
  const { tMax, umbral, penumbral } = lunarAtMax(eph, toTT(jdUT), DETAILS_WINDOW);
  if (penumbral <= 0 || atWindowEdge(tMax, toTT(jdUT))) return null;
  return {
    magnitude: Math.max(0, umbral), penumbralMagnitude: penumbral, kind: lunarKind(umbral),
    ...saros("lunar", tMax), jdMaximum: toUT(tMax),
  };
}

export function findNextLunarEclipse(eph: Ephemeris, jdUT: number, backward = false): NextLunarEclipse | null {
  const ref = 2451550.09766 + SYNODIC / 2; // pleine lune moyenne (Meeus)
  let k = Math.round((toTT(jdUT) - ref) / SYNODIC) + (backward ? 1 : -1);
  for (let n = 0; n < 40; n++, k += backward ? -1 : 1) {
    const { tMax, umbral, penumbral } = lunarAtMax(eph, ref + k * SYNODIC, 1);
    const jdMax = toUT(tMax);
    if (penumbral <= 0 || (backward ? jdMax >= jdUT : jdMax <= jdUT)) continue;
    const pen = lunarContacts(eph, tMax, g => g.penumbra + g.sm);
    const par = umbral > 0 ? lunarContacts(eph, tMax, g => g.umbra + g.sm) : null;
    return {
      jdMaximum: jdMax, kind: lunarKind(umbral),
      partialBegin: par?.[0] ?? null, partialEnd: par?.[1] ?? null,
      penumbralBegin: pen?.[0] ?? null, penumbralEnd: pen?.[1] ?? null,
    };
  }
  return null;
}

// ──────────────────────────────────────────────────────────
// Soleil
// ──────────────────────────────────────────────────────────

interface SolarGeom {
  r0: number;           // distance de l'axe au centre de la Terre (plan fondamental, km)
  l1: number;           // rayon de la pénombre dans le plan fondamental (km)
  zM: number;           // hauteur de la Lune au-dessus du plan fondamental (km)
  tanF2: number; secF2: number;
  P0: V3; w: V3;        // pied de l'axe dans le plan, direction de l'axe (vers le Soleil)
  S: V3; M: V3;         // vecteurs réels (non dilatés)
}

function solarGeom(eph: Ephemeris, jdTT: number, flattened = true): SolarGeom {
  const C = ECLIPSE_CONSTANTS;
  const S = geoVector(eph, 10, jdTT), M = geoVector(eph, 301, jdTT);
  // Ellipsoïde → sphère de rayon équatorial : dilatation de l'axe polaire
  const k = flattened ? 1 / (1 - C.earthFlattening) : 1;
  const Ss: V3 = [S[0], S[1], S[2] * k], Ms: V3 = [M[0], M[1], M[2] * k];
  const sm = sub(Ss, Ms), dsm = norm(sm);
  const w = scale(sm, 1 / dsm);
  const zM = dot(Ms, w);
  const P0 = sub(Ms, scale(w, zM));
  const sinF1 = (C.sunRadius + C.moonRadius) / dsm, sinF2 = (C.sunRadius - C.moonRadiusUmbral) / dsm;
  const cosF1 = Math.sqrt(1 - sinF1 ** 2), cosF2 = Math.sqrt(1 - sinF2 ** 2);
  return {
    r0: norm(P0), l1: zM * sinF1 / cosF1 + C.moonRadius / cosF1, zM,
    tanF2: sinF2 / cosF2, secF2: 1 / cosF2, P0, w, S, M,
  };
}

/** Rayon de l'ombre (< 0) ou de l'antombre (> 0) à la hauteur z sous la Lune. */
const umbraRadius = (g: SolarGeom, h: number) => (g.zM - h) * g.tanF2 - ECLIPSE_CONSTANTS.moonRadiusUmbral * g.secF2;

/** Aire de recouvrement de deux disques (rayons a, b, centres à distance c), rapportée au disque a. */
function overlapFraction(a: number, b: number, c: number): number {
  if (c >= a + b) return 0;
  if (c <= Math.abs(a - b)) return b >= a ? 1 : (b * b) / (a * a);
  const p = Math.acos((c * c + a * a - b * b) / (2 * c * a));
  const q = Math.acos((c * c + b * b - a * a) / (2 * c * b));
  const area = a * a * p + b * b * q - 0.5 * Math.sqrt((-c + a + b) * (c + a - b) * (c - a + b) * (c + a + b));
  return area / (Math.PI * a * a);
}

function solarAtMax(eph: Ephemeris, jdTTGuess: number, halfWindow: number) {
  const C = ECLIPSE_CONSTANTS;
  // Plus grande éclipse : axe au plus près du centre de la Terre, Terre
  // sphérique (définition du canon NASA ; écart ≤ 0,6 s sur 1850-2150).
  const tMax = goldenMin(t => solarGeom(eph, t, false).r0, jdTTGuess - halfWindow, jdTTGuess + halfWindow);
  const g = solarGeom(eph, tMax);
  if (g.r0 >= C.earthRadius + g.l1) {
    // Éclipse rasante : la pénombre peut toucher l'ellipsoïde un peu avant
    // ou après ce maximum ; on teste au plus près.
    const tc = goldenMin(t => { const h = solarGeom(eph, t); return h.r0 - h.l1; }, tMax - 0.1, tMax + 0.1);
    const gc = solarGeom(eph, tc);
    if (gc.r0 >= C.earthRadius + gc.l1) return { tMax, g, eclipse: false as const };
  }

  // Point de plus grande éclipse : sur l'axe s'il touche la Terre, sinon
  // le point du limbe le plus proche de l'axe (coordonnées dilatées).
  const central = g.r0 < C.earthRadius;
  const h = central ? Math.sqrt(C.earthRadius ** 2 - g.r0 ** 2) : 0;
  const Gs = central ? [g.P0[0] + h * g.w[0], g.P0[1] + h * g.w[1], g.P0[2] + h * g.w[2]] as V3
                     : scale(g.P0, C.earthRadius / g.r0);
  const G: V3 = [Gs[0], Gs[1], Gs[2] * (1 - C.earthFlattening)];

  // Type : signe du rayon d'ombre au point de plus grande éclipse ; une
  // éclipse hybride change de signe entre ce point et les extrémités de la
  // ligne de centralité (axe rasant, h = 0).
  const l2 = umbraRadius(g, h);
  let kind: SolarEclipseKind;
  if (!central && g.r0 >= C.earthRadius + Math.abs(l2)) kind = "partial";
  else {
    kind = l2 < 0 ? "total" : "annular";
    if (central && kind === "total") {
      const f = (t: number) => solarGeom(eph, t).r0 - C.earthRadius;
      for (const edge of [bisect(f, tMax - 0.3, tMax), bisect(f, tMax, tMax + 0.3)]) {
        if (edge != null && umbraRadius(solarGeom(eph, edge), 0) > 0) kind = "hybrid";
      }
    }
  }

  // Magnitude et obscuration vues depuis G
  const toS = sub(g.S, G), toM = sub(g.M, G);
  const sS = Math.asin(C.sunRadius / norm(toS)), sM = Math.asin(C.moonRadius / norm(toM));
  const sep = angle(toS, toM);
  const inside = sep <= Math.abs(sS - sM);
  const magnitude = inside ? sM / sS : (sS + sM - sep) / (2 * sS);
  const obscuration = inside ? (sM / sS) ** 2 : overlapFraction(sS, sM, sep);
  return { tMax, g, eclipse: true as const, kind, magnitude, obscuration };
}

export function solarEclipseDetails(eph: Ephemeris, jdUT: number): SolarEclipseDetails | null {
  const r = solarAtMax(eph, toTT(jdUT), DETAILS_WINDOW);
  if (!r.eclipse || atWindowEdge(r.tMax, toTT(jdUT))) return null;
  return { magnitude: r.magnitude, obscuration: r.obscuration, kind: r.kind, ...saros("solar", r.tMax), jdMaximum: toUT(r.tMax) };
}

export function findNextSolarEclipse(eph: Ephemeris, jdUT: number, backward = false): NextSolarEclipse | null {
  const C = ECLIPSE_CONSTANTS;
  const ref = 2451550.09766; // nouvelle lune moyenne (Meeus)
  let k = Math.round((toTT(jdUT) - ref) / SYNODIC) + (backward ? 1 : -1);
  for (let n = 0; n < 40; n++, k += backward ? -1 : 1) {
    const r = solarAtMax(eph, ref + k * SYNODIC, 1);
    const jdMax = toUT(r.tMax);
    if (!r.eclipse || (backward ? jdMax >= jdUT : jdMax <= jdUT)) continue;
    const f = (t: number) => { const g = solarGeom(eph, t); return g.r0 - (C.earthRadius + g.l1); };
    const begin = bisect(f, r.tMax - 0.3, r.tMax), end = bisect(f, r.tMax, r.tMax + 0.3);
    return {
      jdMaximum: jdMax, kind: r.kind,
      begin: begin == null ? null : toUT(begin), end: end == null ? null : toUT(end),
    };
  }
  return null;
}

// DE440-ENGINE-V1 applied
