// ============================================================
// cheb.ts — Séries de Chebyshev compactes pour les corps hors DE440
// ------------------------------------------------------------
// Même principe que les segments SPK de type 2, en plus simple :
// un fichier binaire de doubles little-endian
//   [target, center, init, intLen, nCoef, n, coeffs...]
// avec, pour chaque intervalle, nCoef coefficients pour X, Y puis Z
// (km, ICRF, secondes TDB depuis J2000). Le rayon vaut intLen / 2.
// ============================================================

import { readFileSync, writeFileSync } from "node:fs";
import type { State } from "./spk.js";

export interface ChebSeries {
  target: number; center: number;
  init: number; intLen: number; nCoef: number; n: number;
  coeffs: Float64Array;
}

export function loadCheb(path: string): ChebSeries {
  const buf = readFileSync(path);
  const all = new Float64Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const [target, center, init, intLen, nCoef, n] = all;
  return { target: target!, center: center!, init: init!, intLen: intLen!, nCoef: nCoef!, n: n!, coeffs: all.subarray(6) };
}

export function saveCheb(path: string, s: ChebSeries): void {
  const out = new Float64Array(6 + s.coeffs.length);
  out.set([s.target, s.center, s.init, s.intLen, s.nCoef, s.n]);
  out.set(s.coeffs, 6);
  writeFileSync(path, new Uint8Array(out.buffer));
}

/** État (position, vitesse) ; withVel = false saute le calcul de la vitesse (v = 0). */
export function evalCheb(s: ChebSeries, et: number, withVel = true): State {
  if (et < s.init || et > s.init + s.n * s.intLen) throw new Error(`Corps ${s.target} hors de sa période à ET ${et}`);
  const idx = Math.min(Math.floor((et - s.init) / s.intLen), s.n - 1);
  const radius = s.intLen / 2;
  const x = (et - (s.init + idx * s.intLen + radius)) / radius;
  const p: [number, number, number] = [0, 0, 0];
  const v: [number, number, number] = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const base = (idx * 3 + c) * s.nCoef;
    let pos = s.coeffs[base]! + s.coeffs[base + 1]! * x;
    if (!withVel) {
      let t0 = 1, t1 = x;
      for (let k = 2; k < s.nCoef; k++) { const t2 = 2 * x * t1 - t0; pos += s.coeffs[base + k]! * t2; t0 = t1; t1 = t2; }
      p[c] = pos;
      continue;
    }
    let vel = s.coeffs[base + 1]!;
    let t0 = 1, t1 = x, d0 = 0, d1 = 1;
    for (let k = 2; k < s.nCoef; k++) {
      const t2 = 2 * x * t1 - t0, d2 = 2 * t1 + 2 * x * d1 - d0;
      pos += s.coeffs[base + k]! * t2;
      vel += s.coeffs[base + k]! * d2;
      t0 = t1; t1 = t2; d0 = d1; d1 = d2;
    }
    p[c] = pos; v[c] = vel / radius;
  }
  return { p, v };
}

/** Ajustement par moindres carrés d'un polynôme de Chebyshev de nCoef termes. */
export function fitCheb(xs: number[], ys: number[], nCoef: number): number[] {
  const A = xs.map(x => { const row = [1, x]; for (let k = 2; k < nCoef; k++) row.push(2 * x * row[k - 1]! - row[k - 2]!); return row.slice(0, nCoef); });
  // Équations normales (nCoef ≤ ~16 : bien conditionnées en base de Chebyshev)
  const M = Array.from({ length: nCoef }, (_, i) => Array.from({ length: nCoef + 1 }, (_, j) =>
    j < nCoef ? A.reduce((s, r) => s + r[i]! * r[j]!, 0) : A.reduce((s, r, k) => s + r[i]! * ys[k]!, 0)));
  for (let i = 0; i < nCoef; i++) {
    let piv = i;
    for (let r = i + 1; r < nCoef; r++) if (Math.abs(M[r]![i]!) > Math.abs(M[piv]![i]!)) piv = r;
    [M[i], M[piv]] = [M[piv]!, M[i]!];
    for (let r = 0; r < nCoef; r++) {
      if (r === i) continue;
      const f = M[r]![i]! / M[i]![i]!;
      for (let c = i; c <= nCoef; c++) M[r]![c]! -= f * M[i]![c]!;
    }
  }
  return M.map((row, i) => row[nCoef]! / row[i]!);
}
