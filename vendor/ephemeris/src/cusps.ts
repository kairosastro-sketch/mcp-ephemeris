// ============================================================
// cusps.ts — Cuspides / double couleur (SIGN-CUSPS-V1)
// ------------------------------------------------------------
// « Il n'y a pas de frontière dans l'espace » (J.-Y. Espié) : une
// position à quelques degrés d'un changement de signe porte une
// DOUBLE COULEUR — un peu l'un, un peu l'autre. On l'expose comme
// fait déterministe, injecté dans le contexte natal, pour que le
// modèle nuance (« Gémeaux, mais une pointe de Cancer ») au lieu de
// trancher net. Aucune sortie LLM, aucun I/O.
//
// Convention d'index de signe : 0 = Bélier … 11 = Poissons.
// ============================================================

export interface CuspInfo {
  /** Signe adjacent (0-11) vers lequel penche la position. */
  adjacentSignIdx: number;
  /** true = fin de signe (penche vers le SUIVANT) ; false = début (vers le PRÉCÉDENT). */
  towardNext: boolean;
  /** Distance en degrés à la frontière (0 = pile sur la cuspide). */
  orb: number;
}

// Orbe par défaut : ~1,5° de part et d'autre d'une frontière = zone de
// cuspide. Assez serré pour rester une vraie « double couleur » (≈ 1 à
// 2 jours pour le Soleil), sans sur-signaler les planètes en plein signe.
export const CUSP_ORB_DEG = 1.5;

/**
 * Cuspide d'une position écliptique, ou null si elle est franchement
 * dans son signe.
 *
 * @param longitude longitude écliptique en degrés (normalisée en interne).
 * @param orbDeg    demi-largeur de la zone de cuspide (défaut CUSP_ORB_DEG).
 */
export function signCusp(longitude: number, orbDeg: number = CUSP_ORB_DEG): CuspInfo | null {
  if (typeof longitude !== "number" || !Number.isFinite(longitude)) return null;
  const norm    = (((longitude % 360) + 360) % 360);
  const within  = norm % 30;              // position dans le signe, 0..30
  const signIdx = Math.floor(norm / 30);  // 0..11
  if (within <= orbDeg) {
    // début de signe → penche vers le précédent
    return { adjacentSignIdx: (signIdx + 11) % 12, towardNext: false, orb: within };
  }
  if (within >= 30 - orbDeg) {
    // fin de signe → penche vers le suivant
    return { adjacentSignIdx: (signIdx + 1) % 12, towardNext: true, orb: 30 - within };
  }
  return null;
}

// SIGN-CUSPS-V1 applied
