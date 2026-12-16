// ============================================================
// compact.ts — Format d'éphémérides compact (lecture)
// ------------------------------------------------------------
// Fichier : "LEPH1\0" | u32 longueur de l'en-tête | en-tête JSON |
// corps compressé en Brotli. Pour chaque corps, coefficients de
// Chebyshev quantifiés (pas q, en km), codés en différences entre
// intervalles successifs, puis en varint zigzag.
//
// Corps stockés : EMB (3) et planètes/Soleil/Chiron par rapport au
// barycentre (0), Lune GÉOCENTRIQUE (301 par rapport à 399). La Terre
// s'en déduit : Terre = EMB − Lune_géo / (1 + EMRAT).
// ============================================================

import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { evalCheb, type ChebSeries } from "./cheb.js";
import type { Ephemeris } from "./apparent.js";
import type { State } from "./spk.js";

export const MAGIC = "LEPH1\0";

export interface BodyHeader {
  target: number; center: number;
  init: number; intLen: number; nCoef: number; n: number;
  q: number;          // pas de quantification (km)
  bytes: number;      // longueur de ses données dans le flux décompressé
}
export interface FileHeader { emrat: number; bodies: BodyHeader[]; }

export function decodeBody(h: BodyHeader, bytes: Uint8Array): ChebSeries {
  const per = 3 * h.nCoef;
  const coeffs = new Float64Array(h.n * per);
  const prev = new Float64Array(per);   // entiers quantifiés de l'intervalle précédent
  let pos = 0;
  for (let i = 0; i < h.n; i++) {
    for (let k = 0; k < per; k++) {
      // varint (7 bits par octet) puis zigzag ; Number suffit jusqu'à 2^53
      let v = 0, mul = 1, b: number;
      do { b = bytes[pos++]!; v += (b & 0x7f) * mul; mul *= 128; } while (b & 0x80);
      const delta = v % 2 === 0 ? v / 2 : -(v + 1) / 2;
      prev[k] = prev[k]! + delta;
      coeffs[i * per + k] = prev[k]! * h.q;
    }
  }
  return { target: h.target, center: h.center, init: h.init, intLen: h.intLen, nCoef: h.nCoef, n: h.n, coeffs };
}

export function loadCompact(path: string): Ephemeris {
  return loadCompactFile(path).ephemeris;
}

/** Charge un fichier compact et renvoie aussi sa période de validité (JD TDB). */
export function loadCompactFile(path: string): { ephemeris: Ephemeris; startJd: number; endJd: number } {
  const buf = readFileSync(path);
  if (buf.toString("latin1", 0, 6) !== MAGIC) throw new Error(`${path} : format inconnu`);
  const hLen = buf.readUInt32LE(6);
  const header = JSON.parse(buf.toString("utf8", 10, 10 + hLen)) as FileHeader;
  const data = brotliDecompressSync(buf.subarray(10 + hLen));
  const series = new Map<number, ChebSeries>();
  let off = 0;
  for (const h of header.bodies) {
    series.set(h.target, decodeBody(h, data.subarray(off, off + h.bytes)));
    off += h.bytes;
  }
  const startEt = Math.max(...header.bodies.map(h => h.init));
  const endEt = Math.min(...header.bodies.map(h => h.init + h.n * h.intLen));
  return {
    ephemeris: fromSeries(series, header.emrat),
    startJd: 2451545 + startEt / 86400,
    endJd: 2451545 + endEt / 86400,
  };
}

export function fromSeries(series: Map<number, ChebSeries>, emrat: number): Ephemeris {
  const get = (id: number, et: number, withVel = true): State => {
    const s = series.get(id);
    if (!s) throw new Error(`Corps ${id} absent du fichier compact`);
    return evalCheb(s, et, withVel);
  };
  const earth = (et: number): { earth: State; moonGeo: State } => {
    const emb = get(3, et), moonGeo = get(301, et);
    const f = 1 / (1 + emrat);
    return {
      moonGeo,
      earth: {
        p: [0, 1, 2].map(i => emb.p[i]! - f * moonGeo.p[i]!) as State["p"],
        v: [0, 1, 2].map(i => emb.v[i]! - f * moonGeo.v[i]!) as State["v"],
      },
    };
  };
  const eph: Ephemeris = {
    // Position seule (sans vitesse) : c'est ce que demandent les itérations
    // du temps de lumière.
    position(target, et) {
      if (target === 399 || target === 301) return eph.barycentric(target, et).p;
      return get(target === 199 ? 1 : target === 299 ? 2 : target, et, false).p;
    },
    barycentric(target, et) {
      if (target === 399) return earth(et).earth;
      if (target === 301) {
        const { earth: e, moonGeo: m } = earth(et);
        return { p: [0, 1, 2].map(i => e.p[i]! + m.p[i]!) as State["p"], v: [0, 1, 2].map(i => e.v[i]! + m.v[i]!) as State["v"] };
      }
      // Mercure et Vénus n'ont pas de satellites : corps = barycentre
      return get(target === 199 ? 1 : target === 299 ? 2 : target, et);
    },
  };
  return eph;
}
