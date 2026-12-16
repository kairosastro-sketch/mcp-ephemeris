// ============================================================
// spk.ts — Lecteur de fichiers SPK JPL (DAF binaire, type 2)
// ------------------------------------------------------------
// Format décrit dans « DAF Required Reading » et « SPK Required
// Reading » (NAIF). Les éphémérides DE4xx stockent, pour chaque
// couple (cible, centre), des polynômes de Chebyshev sur des
// intervalles de durée fixe : positions en km, temps en secondes
// TDB depuis J2000.
// ============================================================

import { readFileSync } from "node:fs";

export interface Segment {
  target: number;
  center: number;
  startEt: number;
  endEt: number;
  /** Adresse (mot double, 1-indexée) du premier enregistrement. */
  startAddr: number;
  init: number;    // début du premier intervalle (s TDB)
  intLen: number;  // durée d'un intervalle (s)
  rSize: number;   // taille d'un enregistrement (doubles)
  n: number;       // nombre d'enregistrements
}

/** Position (km) et vitesse (km/s). */
export interface State { p: [number, number, number]; v: [number, number, number]; }

export class SpkFile {
  private readonly dv: DataView;
  readonly segments: Segment[] = [];

  constructor(path: string) {
    const buf = readFileSync(path);
    this.dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    if (!buf.toString("latin1", 0, 7).startsWith("DAF/SPK")) throw new Error(`${path} : pas un fichier SPK`);
    if (buf.toString("latin1", 88, 96) !== "LTL-IEEE") throw new Error(`${path} : seul le little-endian est géré`);

    const nd = this.dv.getInt32(8, true);
    const ni = this.dv.getInt32(12, true);
    const summarySize = nd + Math.floor((ni + 1) / 2); // en doubles
    let rec = this.dv.getInt32(76, true);              // FWARD : premier enregistrement de résumés

    while (rec > 0) {
      const base = (rec - 1) * 1024;
      const next = this.dv.getFloat64(base, true);
      const nSum = this.dv.getFloat64(base + 16, true);
      for (let i = 0; i < nSum; i++) {
        const o = base + 24 + i * summarySize * 8;
        const ints = o + nd * 8;
        const type = this.dv.getInt32(ints + 12, true);
        if (type !== 2) continue;
        const startAddr = this.dv.getInt32(ints + 16, true);
        const endAddr = this.dv.getInt32(ints + 20, true);
        this.segments.push({
          target: this.dv.getInt32(ints, true),
          center: this.dv.getInt32(ints + 4, true),
          startEt: this.dv.getFloat64(o, true),
          endEt: this.dv.getFloat64(o + 8, true),
          startAddr,
          init: this.word(endAddr - 3),
          intLen: this.word(endAddr - 2),
          rSize: this.word(endAddr - 1),
          n: this.word(endAddr),
        });
      }
      rec = next;
    }
  }

  private word(addr: number): number {
    return this.dv.getFloat64((addr - 1) * 8, true);
  }

  findSegment(target: number, et: number): Segment {
    const seg = this.segments.find(s => s.target === target && et >= s.startEt && et <= s.endEt);
    if (!seg) throw new Error(`Corps ${target} absent du fichier à ET ${et}`);
    return seg;
  }

  /** État de la cible par rapport au centre de son segment. */
  stateRel(seg: Segment, et: number): State {
    const idx = Math.min(Math.max(Math.floor((et - seg.init) / seg.intLen), 0), seg.n - 1);
    const rec = seg.startAddr + idx * seg.rSize;
    const mid = this.word(rec);
    const radius = this.word(rec + 1);
    const nCoef = (seg.rSize - 2) / 3;
    const s = (et - mid) / radius;

    const p: [number, number, number] = [0, 0, 0];
    const v: [number, number, number] = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      const a = rec + 2 + c * nCoef;
      // Polynômes de Chebyshev T_k(s) et leurs dérivées T'_k(s)
      let t0 = 1, t1 = s, d0 = 0, d1 = 1;
      let pos = this.word(a) + this.word(a + 1) * s;
      let vel = this.word(a + 1);
      for (let k = 2; k < nCoef; k++) {
        const t2 = 2 * s * t1 - t0;
        const d2 = 2 * t1 + 2 * s * d1 - d0;
        const coef = this.word(a + k);
        pos += coef * t2;
        vel += coef * d2;
        t0 = t1; t1 = t2; d0 = d1; d1 = d2;
      }
      p[c] = pos;
      v[c] = vel / radius;
    }
    return { p, v };
  }

  /** État barycentrique (par rapport au barycentre du système solaire, NAIF 0). */
  barycentric(target: number, et: number): State {
    const out: State = { p: [0, 0, 0], v: [0, 0, 0] };
    let body = target;
    while (body !== 0) {
      const seg = this.findSegment(body, et);
      const st = this.stateRel(seg, et);
      for (let c = 0; c < 3; c++) { out.p[c] += st.p[c]; out.v[c] += st.v[c]; }
      body = seg.center;
    }
    return out;
  }
}
