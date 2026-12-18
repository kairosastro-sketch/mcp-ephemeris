// ============================================================
// de440/moon-distance.ts — Distance Terre-Lune (MCP-MOON-DISTANCE-V1)
// ------------------------------------------------------------
// Distance GÉOMÉTRIQUE de centre à centre à l'instant demandé, tirée de
// l'état DE440. Pas la distance « apparente » (temps de lumière) : celle-ci
// mêle la course de la Terre autour du Soleil pendant 1,3 s (± 38 km).
// Périgée et apogée : instants où la vitesse radiale s'annule.
// ============================================================

import { type Ephemeris } from "./apparent.js";
import { deltaT } from "./deltat.js";

/** Extremum de distance : instant JD UT et distance en km. */
export interface MoonApsis { jd: number; km: number; }

export interface MoonDistance {
  /** Distance centre à centre, en km. */
  km: number;
  /** Vitesse radiale en km/s : négative = la Lune s'approche. */
  radialSpeed: number;
  /** Prochain périgée, ou null s'il sort de la période du fichier. */
  nextPerigee: MoonApsis | null;
  /** Prochain apogée, ou null s'il sort de la période du fichier. */
  nextApogee: MoonApsis | null;
}

/** Un mois anomalistique dure 24,6 à 28,6 jours : 30 jours suffisent. */
const SEARCH_DAYS = 30;

function radial(eph: Ephemeris, jdTT: number): { km: number; speed: number } {
  const et = (jdTT - 2451545) * 86400;
  const m = eph.barycentric(301, et), e = eph.barycentric(399, et);
  const r = [0, 1, 2].map((i) => m.p[i]! - e.p[i]!);
  const v = [0, 1, 2].map((i) => m.v[i]! - e.v[i]!);
  const km = Math.hypot(r[0]!, r[1]!, r[2]!);
  return { km, speed: (r[0]! * v[0]! + r[1]! * v[1]! + r[2]! * v[2]!) / km };
}

/** Distance à un JD UT, avec le prochain périgée et le prochain apogée. */
export function moonDistance(eph: Ephemeris, JD: number, endTT: number): MoonDistance {
  const t0 = JD + deltaT(JD) / 86400;
  const now = radial(eph, t0);
  let nextPerigee: MoonApsis | null = null;
  let nextApogee: MoonApsis | null = null;

  // Périgée et apogée sont séparés de 12 jours au moins : pas d'un jour.
  let prev = now.speed;
  for (let i = 1; i <= SEARCH_DAYS && !(nextPerigee && nextApogee); i++) {
    const t = t0 + i;
    if (t > endTT) break;
    const cur = radial(eph, t).speed;
    if (prev < 0 !== cur < 0) {
      let a = t - 1, b = t;
      for (let k = 0; k < 30; k++) { // 1 jour / 2^30 : bien sous la ms
        const mid = (a + b) / 2;
        if (radial(eph, mid).speed < 0 === prev < 0) a = mid; else b = mid;
      }
      const apsis = { jd: b - deltaT(b) / 86400, km: radial(eph, b).km };
      if (prev < 0) nextPerigee ??= apsis; else nextApogee ??= apsis;
    }
    prev = cur;
  }
  return { km: now.km, radialSpeed: now.speed, nextPerigee, nextApogee };
}
