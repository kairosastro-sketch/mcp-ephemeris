// ============================================================
// houses.ts — Maisons du moteur DE440
// ------------------------------------------------------------
// Les maisons ne dépendent pas des éphémérides mais de l'orientation de
// la Terre : temps sidéral apparent (IAU 2006, ERA + équation des
// équinoxes) et obliquité vraie (IAU 2006 + nutation IAU 2000B). Même
// convention que swe_houses : le JD est du temps universel, traité comme
// UT1 (DUT1 < 0,9 s négligé), les angles sont rapportés à l'équinoxe vrai.
//
// Systèmes : Placidus, Koch, Regiomontanus, Campanus, Porphyre, égales,
// signes entiers, plus le Vertex. Formules classiques de domification
// (Holden, « The Elements of House Division ») :
//   • Regiomontanus et Campanus divisent respectivement l'équateur et le
//     premier vertical ; chaque cuspide est l'« ascendant » d'un horizon
//     oblique de pôle p ;
//   • Koch divise le demi-arc diurne du degré du MC ; Placidus, celui de
//     chaque cuspide (itération).
// Au-delà des cercles polaires, Placidus et Koch sont indéfinis : repli
// sur Porphyre, comme swisseph, signalé par `system`.
// ============================================================

import type { HouseSystem } from "../engine-core.js";
import type { HouseSet } from "../houses.js";
import { nut00b, obl06 } from "./erfa.js";

const R = Math.PI / 180, D = 180 / Math.PI;
const n360 = (x: number) => ((x % 360) + 360) % 360;
const AS2R = Math.PI / (180 * 3600);

/** Temps sidéral apparent de Greenwich (degrés). jdUT = UT1, jdTT = TT. */
export function apparentSiderealTime(jdUT: number, jdTT: number): number {
  const du = jdUT - 2451545;
  const t = (jdTT - 2451545) / 36525;
  // Angle de rotation de la Terre (IAU 2000), partie fractionnaire d'abord
  const era = 2 * Math.PI * (((du % 1) + 0.7790572732640 + 0.00273781191135448 * du) % 1);
  // GMST IAU 2006 (eraGmst06)
  const gmst = era + (0.014506 + (4612.156534 + (1.3915817 + (-0.00000044 + (-0.000029956
    + -0.0000000368 * t) * t) * t) * t) * t) * AS2R;
  // Équation des équinoxes, sans les termes complémentaires (< 3 mas)
  const { dpsi } = nut00b(t);
  return n360((gmst + dpsi * Math.cos(obl06(t))) * D);
}

/** Obliquité vraie (degrés). */
function trueObliquityDeg(jdTT: number): number {
  const t = (jdTT - 2451545) / 36525;
  return (obl06(t) + nut00b(t).deps) * D;
}

// ──────────────────────────────────────────────────────────
// Briques sphériques
// ──────────────────────────────────────────────────────────

/** Milieu du Ciel : point de l'écliptique d'ascension droite RAMC. */
function mcOf(ramc: number, eps: number): number {
  const t = ramc * R, e = eps * R;
  return n360(Math.atan2(Math.sin(t), Math.cos(t) * Math.cos(e)) * D);
}

/**
 * « Ascendant » de l'horizon de pôle `pole` quand le méridien est en
 * `ramc` : point de l'écliptique qui se lève (côté est) sur cet horizon.
 */
function ascOf(ramc: number, pole: number, eps: number): number {
  const t = ramc * R, e = eps * R;
  return n360(Math.atan2(Math.cos(t), -(Math.sin(t) * Math.cos(e) + Math.tan(pole * R) * Math.sin(e))) * D);
}

/**
 * Vertex : intersection ouest du premier vertical et de l'écliptique, soit
 * l'« ascendant » de l'horizon de l'antipode méridien (colatitude).
 */
function vertexOf(ramc: number, lat: number, eps: number): number {
  return ascOf(ramc + 180, lat >= 0 ? 90 - lat : -90 - lat, eps);
}

/** Déclinaison d'un point de l'écliptique (degrés). */
function declOf(lon: number, eps: number): number {
  return Math.asin(Math.sin(eps * R) * Math.sin(lon * R)) * D;
}

/** Point de l'écliptique d'ascension droite `ra`. */
function lonOfRa(ra: number, eps: number): number {
  return mcOf(ra, eps);
}

class CircumpolarError extends Error {}

/** Différence ascensionnelle asin(tan φ · tan δ), en degrés. */
function ascensionalDiff(lat: number, decl: number): number {
  const x = Math.tan(lat * R) * Math.tan(decl * R);
  if (Math.abs(x) >= 1) throw new CircumpolarError();
  return Math.asin(x) * D;
}

// ──────────────────────────────────────────────────────────
// Systèmes (cuspides 11, 12, 2, 3 ; 1, 4, 7, 10 = angles)
// ──────────────────────────────────────────────────────────

/** Regiomontanus : division de l'équateur, pôle tan p = tan φ · sin H. */
function regiomontanus(ramc: number, lat: number, eps: number): [number, number, number, number] {
  const cusp = (h: number) => {
    const pole = Math.atan(Math.tan(lat * R) * Math.sin(h * R)) * D;
    return ascOf(ramc + h - 90, pole, eps);
  };
  return [cusp(30), cusp(60), cusp(120), cusp(150)];
}

/**
 * Campanus : division du premier vertical. Un arc h du premier vertical
 * correspond sur l'équateur à H = atan(cos φ · tan h) depuis le méridien,
 * avec un pôle sin p = sin φ · sin h.
 */
function campanus(ramc: number, lat: number, eps: number): [number, number, number, number] {
  const cusp = (h: number) => {
    const H = Math.atan2(Math.sin(h * R) * Math.cos(lat * R), Math.cos(h * R)) * D;
    const pole = Math.asin(Math.sin(lat * R) * Math.sin(h * R)) * D;
    return ascOf(ramc + H - 90, pole, eps);
  };
  return [cusp(30), cusp(60), cusp(120), cusp(150)];
}

/**
 * Koch : les cuspides sont les ascendants du lieu de naissance aux instants
 * qui divisent en trois le demi-arc diurne du degré du MC (du lever à la
 * culmination) et le demi-arc nocturne du degré du FC (de la culmination
 * inférieure au lever). Le FC ayant la déclinaison opposée, son demi-arc
 * nocturne est égal au demi-arc diurne du MC.
 */
function koch(ramc: number, lat: number, eps: number, mc: number): [number, number, number, number] {
  const sda = 90 + ascensionalDiff(lat, declOf(mc, eps)); // demi-arc diurne du MC
  return [
    ascOf(ramc - (2 * sda) / 3, lat, eps), // 11
    ascOf(ramc - sda / 3, lat, eps),       // 12
    ascOf(ramc + sda / 3, lat, eps),       // 2
    ascOf(ramc + (2 * sda) / 3, lat, eps), // 3
  ];
}

/**
 * Placidus : la cuspide est le point dont la distance au méridien vaut
 * k fois son propre demi-arc (k = 1/3, 2/3). Point fixe sur l'ascension
 * droite, convergence au 1e-10°.
 */
function placidus(ramc: number, lat: number, eps: number): [number, number, number, number] {
  const cusp = (offset: number, k: number) => {
    let ra = ramc + offset;
    for (let it = 0; it < 100; it++) {
      const ad = ascensionalDiff(lat, declOf(lonOfRa(ra, eps), eps));
      const next = ramc + offset + k * ad;
      const step = Math.abs(n360(next - ra + 180) - 180);
      ra = next;
      if (step < 1e-10) break;
    }
    return lonOfRa(ra, eps);
  };
  return [cusp(30, 1 / 3), cusp(60, 2 / 3), cusp(120, 2 / 3), cusp(150, 1 / 3)];
}

function porphyry(asc: number, mc: number): [number, number, number, number] {
  const a = n360(asc - mc) / 3, b = n360(mc + 180 - asc) / 3;
  return [n360(mc + a), n360(mc + 2 * a), n360(asc + b), n360(asc + 2 * b)];
}

/** Douze cuspides à partir des angles et des cuspides 11, 12, 2, 3. */
function quadrantCusps(asc: number, mc: number, [c11, c12, c2, c3]: number[]): number[] {
  const c = [asc, c2!, c3!, mc + 180, c11! + 180, c12! + 180, asc + 180, c2! + 180, c3! + 180, mc, c11!, c12!];
  return c.map(n360);
}

// ──────────────────────────────────────────────────────────
// Entrée publique
// ──────────────────────────────────────────────────────────

/**
 * Maisons pour un instant UT (JD) et un lieu ; jdTT sert à la précession-
 * nutation. Longitudes tropicales, équinoxe vrai de date.
 */
export function housesDe440(system: HouseSystem, JD: number, jdTT: number, lat: number, lng: number): HouseSet {
  const eps = trueObliquityDeg(jdTT);
  const ramc = n360(apparentSiderealTime(JD, jdTT) + lng);
  const mc = mcOf(ramc, eps);
  // DE440-ACCURACY-V1 : au-delà du cercle polaire, le point qui se lève passe
  // par moments du côté ouest du méridien ; l'ordre des maisons s'inverserait
  // (somme des arcs ≠ 360°). Comme swisseph, on garde l'Ascendant dans les
  // 180° qui suivent le MC.
  const rising = ascOf(ramc, lat, eps);
  const flipped = n360(rising - mc) > 180;
  const asc = flipped ? n360(rising + 180) : rising;
  // Systèmes sans découpage utilisable → Porphyre, signalé par `system` :
  //  - Placidus et Koch au-delà du cercle polaire (règle de swisseph) ;
  //  - Regiomontanus et Campanus quand l'Ascendant a été retourné : leurs
  //    maisons tournent alors à rebours du zodiaque (swisseph les rend telles
  //    quelles en échangeant MC et FC), ce que houseOfLongitude ne sait pas lire.
  const polar = Math.abs(lat) >= 90 - eps;
  if (((system === "placidus" || system === "koch") && polar)
    || ((system === "regiomontanus" || system === "campanus") && flipped)) {
    return { cusps: quadrantCusps(asc, mc, porphyry(asc, mc)), asc, mc, vertex: vertexOf(ramc, lat, eps), system: "porphyry" };
  }
  const vertex = vertexOf(ramc, lat, eps);

  let effective: HouseSystem = system;
  let cusps: number[];
  switch (system) {
    case "equal":      cusps = Array.from({ length: 12 }, (_, i) => n360(asc + i * 30)); break;
    case "whole_sign": cusps = Array.from({ length: 12 }, (_, i) => n360(Math.floor(asc / 30) * 30 + i * 30)); break;
    case "porphyry":   cusps = quadrantCusps(asc, mc, porphyry(asc, mc)); break;
    case "regiomontanus": cusps = quadrantCusps(asc, mc, regiomontanus(ramc, lat, eps)); break;
    case "campanus":   cusps = quadrantCusps(asc, mc, campanus(ramc, lat, eps)); break;
    case "koch":
    case "placidus":
    default:
      try {
        cusps = quadrantCusps(asc, mc, system === "koch" ? koch(ramc, lat, eps, mc) : placidus(ramc, lat, eps));
      } catch (e) {
        if (!(e instanceof CircumpolarError)) throw e;
        cusps = quadrantCusps(asc, mc, porphyry(asc, mc));
        effective = "porphyry";
      }
  }
  return { cusps, asc, mc, vertex, system: effective };
}

// DE440-ENGINE-V1 applied
