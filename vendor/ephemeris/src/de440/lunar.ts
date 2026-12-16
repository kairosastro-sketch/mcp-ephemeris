// ============================================================
// lunar.ts — Apogée osculateur de la Lune (Lilith vraie)
// ------------------------------------------------------------
// Orbite képlérienne instantanée de la Lune autour de la Terre, tirée de
// son état géocentrique géométrique (position, vitesse) : l'apogée est dans
// la direction opposée au vecteur excentricité
//   e = ((v² − μ/r)·r − (r·v)·v) / μ,   μ = GM Terre + GM Lune.
// Même définition que les éléments osculateurs de JPL Horizons (« Keplerian
// GM » 403 503,2356 km³/s² pour la Lune autour du géocentre).
// ============================================================

import type { Ephemeris } from "./apparent.js";

/** GM de la Terre + GM de la Lune (km³/s², constantes DE440). */
export const GM_EARTH_MOON = 398600.435507 + 4902.800118;

/** Direction (non normée) de l'apogée osculateur, repère ICRF, à un JD TDB. */
export function osculatingApogeeIcrf(eph: Ephemeris, jdTT: number): [number, number, number] {
  const et = (jdTT - 2451545) * 86400;
  const moon = eph.barycentric(301, et), earth = eph.barycentric(399, et);
  const r = [0, 1, 2].map(i => moon.p[i]! - earth.p[i]!);
  const v = [0, 1, 2].map(i => moon.v[i]! - earth.v[i]!);
  const rn = Math.hypot(r[0]!, r[1]!, r[2]!);
  const v2 = v[0]! ** 2 + v[1]! ** 2 + v[2]! ** 2;
  const rv = r[0]! * v[0]! + r[1]! * v[1]! + r[2]! * v[2]!;
  return [0, 1, 2].map(i => -((v2 - GM_EARTH_MOON / rn) * r[i]! - rv * v[i]!)) as [number, number, number];
}

/**
 * Moment cinétique h = r × v de l'orbite géocentrique de la Lune (ICRF).
 * Le nœud ascendant osculateur (nœud vrai) est dans la direction ẑ × h,
 * ẑ étant le pôle de l'écliptique choisie.
 */
export function lunarAngularMomentumIcrf(eph: Ephemeris, jdTT: number): [number, number, number] {
  const et = (jdTT - 2451545) * 86400;
  const moon = eph.barycentric(301, et), earth = eph.barycentric(399, et);
  const r = [0, 1, 2].map(i => moon.p[i]! - earth.p[i]!);
  const v = [0, 1, 2].map(i => moon.v[i]! - earth.v[i]!);
  return [r[1]! * v[2]! - r[2]! * v[1]!, r[2]! * v[0]! - r[0]! * v[2]!, r[0]! * v[1]! - r[1]! * v[0]!];
}
