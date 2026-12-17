// ============================================================
// apparent.ts — Position géocentrique apparente, écliptique de date
// ------------------------------------------------------------
// Chaîne de réduction (même modèle que Horizons, quantité 31) :
//   1. états barycentriques DE440 (ICRF, TDB ≈ TT)
//   2. temps de lumière (itération)
//   3. déflexion gravitationnelle par le Soleil
//   4. aberration annuelle (relativiste)
//   5. biais + précession IAU 2006 + nutation IAU 2000B → écliptique
//      vraie de date (équinoxe vrai)
// ============================================================

import type { SpkFile, State } from "./spk.js";
import { evalCheb, type ChebSeries } from "./cheb.js";
import { SRS, nut00b, obl06, pfw06 } from "./erfa.js";

/** Source d'états barycentriques : DE440 plus d'éventuelles séries maison (Chiron…). */
export interface Ephemeris {
  barycentric(target: number, et: number): State;
  /** Position barycentrique seule, si la source sait l'obtenir plus vite. */
  position?(target: number, et: number): State["p"];
}

export function combine(spk: SpkFile, extra: ChebSeries[] = []): Ephemeris {
  return {
    barycentric(target, et) {
      const s = extra.find(x => x.target === target);
      if (!s) return spk.barycentric(target, et);
      const st = evalCheb(s, et);
      if (s.center !== 0) {
        const c = spk.barycentric(s.center, et);
        for (let i = 0; i < 3; i++) { st.p[i] += c.p[i]!; st.v[i] += c.v[i]!; }
      }
      return st;
    },
  };
}

const C_KMS = 299792.458;
const AU_KM = 149597870.7;
const SUN_RADIUS_AU = 696000 / AU_KM;
const D = 180 / Math.PI;

/** Codes NAIF des corps astrologiques présents dans DE440. */
export const NAIF: Record<string, number> = {
  sun: 10, moon: 301, mercury: 199, venus: 299, mars: 4,
  jupiter: 5, saturn: 6, uranus: 7, neptune: 8, pluto: 9,
  // Petits corps hors DE440 : séries ajustées sur JPL Horizons
  chiron: 2002060, ceres: 2000001, pallas: 2000002, juno: 2000003, vesta: 2000004,
};

type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: V3): V3 => { const n = norm(a); return [a[0] / n, a[1] / n, a[2] / n]; };

export interface Apparent { lon: number; lat: number; distAu: number; }

export interface ApparentEquatorial { ra: number; dec: number; distAu: number; }

/** Longitude/latitude apparentes, écliptique vraie de date (degrés). */
export function apparentEcliptic(eph: Ephemeris, body: number, jdTT: number): Apparent {
  const { pn, distAu } = apparentDirection(eph, body, jdTT);
  const [x, y, z] = toEclipticOfDate(pn, jdTT);
  return {
    lon: ((Math.atan2(y, x) * D) % 360 + 360) % 360,
    lat: Math.atan2(z, Math.hypot(x, y)) * D,
    distAu,
  };
}

/** Ascension droite/déclinaison apparentes, équateur et équinoxe vrais de date (degrés). */
export function apparentEquatorial(eph: Ephemeris, body: number, jdTT: number): ApparentEquatorial {
  const { pn, distAu } = apparentDirection(eph, body, jdTT);
  const [x, y0, z0] = toEclipticOfDate(pn, jdTT);
  // Rx(−ε) avec ε = obliquité vraie : écliptique de date → équateur vrai
  const eps = frameAt(jdTT).epsTrue;
  const y = Math.cos(eps) * y0 - Math.sin(eps) * z0;
  const z = Math.sin(eps) * y0 + Math.cos(eps) * z0;
  return {
    ra: ((Math.atan2(y, x) * D) % 360 + 360) % 360,
    dec: Math.atan2(z, Math.hypot(x, y)) * D,
    distAu,
  };
}

// ──────────────────────────────────────────────────────────
// Caches par instant. Un calcul de positions évalue une quinzaine de corps
// aux mêmes trois instants (t, t ± h pour la vitesse) : précession-nutation
// et état de l'observateur ne dépendent que de l'instant. Petites tables
// vidées au-delà de CACHE_MAX entrées (même logique que le memo du routeur).
// ──────────────────────────────────────────────────────────

const CACHE_MAX = 32;

interface Frame {
  cg: number; sg: number; cp: number; sp: number; cs: number; ss: number;
  dpsi: number; epsTrue: number;   // radians
}
const _frames = new Map<number, Frame>();

/** Angles de précession-nutation à un instant (mis en cache). */
function frameAt(jdTT: number): Frame {
  const hit = _frames.get(jdTT);
  if (hit) return hit;
  const T = (jdTT - 2451545) / 36525;
  const { gamb, phib, psib } = pfw06(T);
  const { dpsi, deps } = nut00b(T);
  const psi = psib + dpsi;
  const f: Frame = {
    cg: Math.cos(gamb), sg: Math.sin(gamb), cp: Math.cos(phib), sp: Math.sin(phib),
    cs: Math.cos(-psi), ss: Math.sin(-psi), dpsi, epsTrue: obl06(T) + deps,
  };
  if (_frames.size >= CACHE_MAX) _frames.clear();
  _frames.set(jdTT, f);
  return f;
}

/** Obliquité vraie de l'écliptique (IAU 2006 + nutation IAU 2000B), degrés. */
export function trueObliquity(jdTT: number): number {
  return frameAt(jdTT).epsTrue * D;
}

/** Nutation en longitude Δψ (IAU 2000B), degrés. */
export function nutationLongitude(jdTT: number): number {
  return frameAt(jdTT).dpsi * D;
}

/** GCRS → écliptique vraie de date : Rz(γ̄) puis Rx(φ̄) puis Rz(−(ψ̄ + Δψ)). */
export function toEclipticOfDate(pn: V3, jdTT: number): V3 {
  const f = frameAt(jdTT);
  let [x, y, z] = pn;
  [x, y] = [f.cg * x + f.sg * y, -f.sg * x + f.cg * y];
  [y, z] = [f.cp * y + f.sp * z, -f.sp * y + f.cp * z];
  [x, y] = [f.cs * x + f.ss * y, -f.ss * x + f.cs * y];
  return [x, y, z];
}

interface Observer { earth: State; sunNow: State; }
const _observers = new WeakMap<Ephemeris, Map<number, Observer>>();

/** États barycentriques de la Terre et du Soleil à un instant (mis en cache). */
function observerAt(eph: Ephemeris, et: number): Observer {
  let byEt = _observers.get(eph);
  if (!byEt) { byEt = new Map(); _observers.set(eph, byEt); }
  const hit = byEt.get(et);
  if (hit) return hit;
  const o = { earth: eph.barycentric(399, et), sunNow: eph.barycentric(10, et) };
  if (byEt.size >= CACHE_MAX) byEt.clear();
  byEt.set(et, o);
  return o;
}

/** Direction apparente géocentrique (vecteur unitaire GCRS) et distance. */
function apparentDirection(eph: Ephemeris, body: number, jdTT: number): { pn: V3; distAu: number } {
  const et = (jdTT - 2451545) * 86400;
  const { earth, sunNow } = observerAt(eph, et);

  // 1-2. Temps de lumière : position de la cible à t − τ vue de la Terre à t
  let tau = 0;
  const posAt = (id: number, t: number): V3 => eph.position ? eph.position(id, t) : eph.barycentric(id, t).p;
  let target = posAt(body, et);
  let p = sub(target, earth.p);
  // Deux itérations suffisent : l'erreur résiduelle sur τ est ~(v/c)²·τ ≈ 1e-8·τ
  for (let i = 0; i < 2; i++) {
    tau = norm(p) / C_KMS;
    target = posAt(body, et - tau);
    p = sub(target, earth.p);
  }
  const distAu = norm(p) / AU_KM;
  let pn = unit(p);

  // 3. Déflexion par le Soleil (eraLd), sauf pour le Soleil lui-même
  const eVec = sub(earth.p, sunNow.p);
  const em = norm(eVec) / AU_KM;
  const e = unit(eVec);
  if (body !== 10) {
    const q = unit(sub(target, posAt(10, et - tau)));
    const qpe: V3 = [q[0] + e[0], q[1] + e[1], q[2] + e[2]];
    // DE440-ACCURACY-V1 : la formule vaut pour un rayon passant HORS du Soleil.
    // Pour une planète cachée derrière le disque, elle explose (6″) et créait
    // une fausse rétrogradation d'une heure (Neptune, 30/01/2003) : on la fait
    // décroître jusqu'à 0 au centre, sans saut au bord du disque.
    const impact = norm(cross(pn, e)) * em / SUN_RADIUS_AU;
    const inside = impact < 1 ? impact * impact : 1;
    const w = inside * SRS / em / Math.max(dot(q, qpe), 1e-9);
    const peq = cross(pn, cross(e, q));
    pn = unit([pn[0] + w * peq[0], pn[1] + w * peq[1], pn[2] + w * peq[2]]);
  }

  // 4. Aberration annuelle (eraAb), vitesse de la Terre en unités de c
  const v: V3 = [earth.v[0] / C_KMS, earth.v[1] / C_KMS, earth.v[2] / C_KMS];
  const bm1 = Math.sqrt(1 - dot(v, v));
  const pdv = dot(pn, v);
  const w1 = 1 + pdv / (1 + bm1);
  const w2 = SRS / em;
  pn = unit([0, 1, 2].map(i => pn[i]! * bm1 + w1 * v[i]! + w2 * (v[i]! - pdv * pn[i]!)) as V3);

  return { pn, distAu };
}
