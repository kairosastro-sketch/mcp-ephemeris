// ============================================================
// elements.ts — Élément d'un signe (SYNASTRY-ESPIE-V1)
// ------------------------------------------------------------
// Élément (Feu / Terre / Air / Eau) d'un signe zodiacal. Fait pur
// et déterministe, injecté dans le contexte synastrie pour la
// « lecture par couches » d'Espié (dynamiques d'éléments entre deux
// thèmes : « le feu brûle la terre », etc.). Réutilisable UI.
//
// Convention d'index : 0 = Bélier … 11 = Poissons. La suite des signes
// alterne Feu→Terre→Air→Eau, donc élément = signIdx modulo 4.
// ============================================================

export type ElementKey = "fire" | "earth" | "air" | "water";

export interface SignElement {
  key: ElementKey;
  /** Libellé FR (« Feu » / « Terre » / « Air » / « Eau »). */
  fr: string;
  /** EN label ("Fire" / "Earth" / "Air" / "Water"). */
  en: string;
}

const ELEMENTS: readonly SignElement[] = [
  { key: "fire",  fr: "Feu",   en: "Fire" },
  { key: "earth", fr: "Terre", en: "Earth" },
  { key: "air",   fr: "Air",   en: "Air" },
  { key: "water", fr: "Eau",   en: "Water" },
];

/**
 * Élément d'un signe (0-11), ou null si l'index est invalide.
 */
export function signElement(signIdx: number): SignElement | null {
  if (!Number.isInteger(signIdx) || signIdx < 0 || signIdx > 11) return null;
  return ELEMENTS[signIdx % 4]!;
}

// SYNASTRY-ESPIE-V1 applied
