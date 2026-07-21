// ============================================================
// dignities.ts — Dignités essentielles (astrologie traditionnelle)
// ------------------------------------------------------------
// DIGNITIES-V1
// Table pure signe→planète : domicile / exaltation / exil / chute.
// Aucune sortie LLM, aucun I/O — fait déterministe destiné à être
// injecté dans le contexte astral des prompts, pour que le modèle
// ne DEVINE jamais l'aisance d'expression d'une planète.
//
// Portée : les 7 planètes classiques (Soleil → Saturne), seules à
// porter des dignités essentielles dans la tradition. Les planètes
// transpersonnelles (Uranus / Neptune / Pluton), les nœuds et les
// astéroïdes renvoient null (pérégrines — pas de dignité essentielle).
//
// Convention d'index de signe : 0 = Bélier … 11 = Poissons.
// ============================================================

export type DignityKind = "domicile" | "exaltation" | "detriment" | "fall";

export interface DignityInfo {
  kind: DignityKind;
  /** Libellé court FR : « en domicile » / « en exaltation » / « en exil » / « en chute ». */
  labelFr: string;
  /** Short EN label: "in domicile" / "exalted" / "in detriment" / "in fall". */
  labelEn: string;
}

// Index de signe pour chaque dignité, par planète classique.
//  - domicile   : signe(s) gouverné(s) par la planète
//  - detriment  : signe opposé au domicile (exil)
//  - exaltation : signe d'exaltation
//  - fall       : signe opposé à l'exaltation (chute)
const TABLE: Record<
  string,
  { domicile: number[]; exaltation: number[]; detriment: number[]; fall: number[] }
> = {
  sun:     { domicile: [4],     exaltation: [0],  detriment: [10],    fall: [6]  },
  moon:    { domicile: [3],     exaltation: [1],  detriment: [9],     fall: [7]  },
  mercury: { domicile: [2, 5],  exaltation: [5],  detriment: [8, 11], fall: [11] },
  venus:   { domicile: [1, 6],  exaltation: [11], detriment: [0, 7],  fall: [5]  },
  mars:    { domicile: [0, 7],  exaltation: [9],  detriment: [1, 6],  fall: [3]  },
  jupiter: { domicile: [8, 11], exaltation: [3],  detriment: [2, 5],  fall: [9]  },
  saturn:  { domicile: [9, 10], exaltation: [6],  detriment: [3, 4],  fall: [0]  },
};

const LABELS: Record<DignityKind, { fr: string; en: string }> = {
  domicile:   { fr: "en domicile",   en: "in domicile" },
  exaltation: { fr: "en exaltation", en: "exalted" },
  detriment:  { fr: "en exil",       en: "in detriment" },
  fall:       { fr: "en chute",      en: "in fall" },
};

// Ordre de priorité quand un même signe cumule deux dignités pour une
// même planète (ex. Mercure en Vierge = domicile ET exaltation ; Mercure
// en Poissons = exil ET chute). On retourne la plus structurante ; le
// reste se déduit (le modèle est un astrologue). Priorité :
// force avant débilité, racine (domicile / exil) avant accidentelle
// (exaltation / chute).
const PRIORITY: DignityKind[] = ["domicile", "exaltation", "detriment", "fall"];

/**
 * Dignité essentielle d'une planète dans un signe.
 *
 * @param planetKey clé planète en minuscules (« sun », « moon », … « saturn »).
 * @param signIdx   index du signe 0-11 (0 = Bélier).
 * @returns la dignité, ou null si la planète est pérégrine dans ce signe
 *          ou n'est pas une des 7 planètes classiques.
 */
export function essentialDignity(planetKey: string, signIdx: number): DignityInfo | null {
  const key = typeof planetKey === "string" ? planetKey.toLowerCase() : "";
  const row = TABLE[key];
  if (!row || signIdx == null || !Number.isInteger(signIdx) || signIdx < 0 || signIdx > 11) {
    return null;
  }
  for (const kind of PRIORITY) {
    if (row[kind].includes(signIdx)) {
      return { kind, labelFr: LABELS[kind].fr, labelEn: LABELS[kind].en };
    }
  }
  return null;
}

// DIGNITIES-V1 applied
