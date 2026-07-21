// ============================================================
// planetary-ages.ts — L'âge des planètes (PLANETARY-AGES-V1)
// ------------------------------------------------------------
// « L'âge des planètes » (J.-Y. Espié / tradition ptoléméenne) : chaque
// grande étape de la vie est gouvernée par une planète, dans l'ordre
// Lune → Mercure → Vénus → Mars → Soleil → Jupiter → Saturne. On l'expose
// comme LENTILLE de lecture (ce qui « travaille » le plus la personne à
// ce stade), injectée en fait déterministe dans le contexte natal.
//
// N.B. c'est un STADE DE VIE, pas une position planétaire — à ne pas
// confondre avec la planète natale ou en transit du même nom.
// ============================================================

export interface PlanetaryAge {
  /** Planète gouvernant le stade de vie ('moon'…'saturn'). */
  planetKey: string;
  /** Glose courte FR du stade de vie. */
  labelFr: string;
  /** Short EN gloss of the life stage. */
  labelEn: string;
}

// Bornes d'âge (années révolues) → planète gouvernante. `maxAge` exclusif :
// un âge appartient à la 1re bande dont il est strictement inférieur au max.
// Ordre d'Espié (Mars — l'affirmation — AVANT le Soleil — la réussite).
const AGE_BANDS: ReadonlyArray<{
  maxAge: number;
  planetKey: string;
  fr: string;
  en: string;
}> = [
  { maxAge: 7,   planetKey: "moon",    fr: "l'enfance, le lien affectif et le besoin de sécurité",   en: "childhood, emotional bonding and the need for security" },
  { maxAge: 14,  planetKey: "mercury", fr: "l'apprentissage, la curiosité et les premiers échanges",  en: "learning, curiosity and first exchanges" },
  { maxAge: 24,  planetKey: "venus",   fr: "l'amour, la sensualité et le goût de plaire",             en: "love, sensuality and the taste for pleasing" },
  { maxAge: 36,  planetKey: "mars",    fr: "l'affirmation de soi, la conquête et l'action",           en: "self-assertion, conquest and action" },
  { maxAge: 48,  planetKey: "sun",     fr: "la réussite, le rayonnement et l'autorité",               en: "achievement, radiance and authority" },
  { maxAge: 63,  planetKey: "jupiter", fr: "le déploiement, la transmission et l'expansion",          en: "growth, transmission and expansion" },
  { maxAge: Number.POSITIVE_INFINITY, planetKey: "saturn", fr: "le bilan, la sagesse et l'essentiel", en: "reckoning, wisdom and the essential" },
];

/**
 * Stade de vie gouvernant pour un âge donné (en années révolues), ou null
 * si l'âge est invalide.
 */
export function planetaryAge(ageYears: number): PlanetaryAge | null {
  if (typeof ageYears !== "number" || !Number.isFinite(ageYears) || ageYears < 0) return null;
  for (const b of AGE_BANDS) {
    if (ageYears < b.maxAge) {
      return { planetKey: b.planetKey, labelFr: b.fr, labelEn: b.en };
    }
  }
  return null; // inatteignable (dernière bande = +Infinity)
}

// PLANETARY-AGES-V1 applied
