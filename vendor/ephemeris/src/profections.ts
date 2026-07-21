// ============================================================
// PROFECTIONS-V1 (chantier HORO-HIERARCHY-V1)
// ------------------------------------------------------------
// Profection annuelle hellénistique : maison profectée (1/an depuis
// l'Ascendant, whole-sign) + Seigneur de l'année (régence TRADITIONNELLE).
// Calcul 100 % déterministe (aucun LLM) — le LLM ne rédige que la prose
// en aval. Spec : chantiers/SPEC-profections-calcul.md.
//
// Convention planète : clés EN MINUSCULES ("mars", "venus", …) pour rester
// homogène avec le reste du moteur (natal-weight.byPlanet, maps horoscope).
// La spec écrivait le type `Planet` capitalisé ; on s'en écarte volontairement
// au profit de la clé aval.
//
// Système de maisons : whole-sign (maison N = Nᵉ signe depuis l'Ascendant),
// PAS Placidus — divergence assumée, propre à la profection.
// Index de signe : 0 Bélier · 1 Taureau · … · 11 Poissons.
// ============================================================

export type ProfectionPlanet =
  | "sun" | "moon" | "mercury" | "venus" | "mars" | "jupiter" | "saturn";
export type ModernCoRuler = "pluto" | "uranus" | "neptune";

// Régence traditionnelle par signe (source unique de vérité). Le Seigneur de
// l'année en vient TOUJOURS (décision figée — Option C du corpus).
export const TRADITIONAL_RULERS: ProfectionPlanet[] = [
  "mars",    // 0  Bélier
  "venus",   // 1  Taureau
  "mercury", // 2  Gémeaux
  "moon",    // 3  Cancer
  "sun",     // 4  Lion
  "mercury", // 5  Vierge
  "venus",   // 6  Balance
  "mars",    // 7  Scorpion
  "jupiter", // 8  Sagittaire
  "saturn",  // 9  Capricorne
  "saturn",  // 10 Verseau
  "jupiter", // 11 Poissons
];

// Co-régent moderne : null quand identique au traditionnel. AFFICHAGE
// PÉDAGOGIQUE seulement — jamais utilisé pour choisir le yearLord.
export const MODERN_CO_RULERS: (ModernCoRuler | null)[] = [
  null, null, null, null, null, null, null,
  "pluto",   // 7  Scorpion
  null,
  null,
  "uranus",  // 10 Verseau
  "neptune", // 11 Poissons
];

export interface ProfectionResult {
  age: number;                        // âge révolu en années (anniversaire de date)
  profectedHouse: number;             // 1..12
  profectedSign: number;              // 0..11 (signe occupant la maison profectée)
  yearLord: ProfectionPlanet;         // Seigneur de l'année (régence traditionnelle)
  modernCoRuler: ModernCoRuler | null;// co-régent moderne (affichage seulement)
  yearStartUtc: Date;                 // dernier anniversaire (début d'année profectée)
  yearEndUtc: Date;                   // prochain anniversaire
}

// Âge calendaire (anniversaire = même mois/jour que la naissance), tout en UTC
// pour éviter les glissements de fuseau. Le retour solaire EXACT (±24 h) est
// une amélioration v2 possible si le moteur le fournit à faible coût.
export function computeAge(birthUtc: Date, atUtc: Date): {
  age: number; yearStart: Date; yearEnd: Date;
} {
  const by = birthUtc.getUTCFullYear();
  const bm = birthUtc.getUTCMonth();
  const bd = birthUtc.getUTCDate();
  const bh = birthUtc.getUTCHours();
  const bmin = birthUtc.getUTCMinutes();

  const annivThisYear = Date.UTC(atUtc.getUTCFullYear(), bm, bd, bh, bmin);

  let yearStartMs: number;
  let age: number;
  if (atUtc.getTime() >= annivThisYear) {
    yearStartMs = annivThisYear;
    age = atUtc.getUTCFullYear() - by;
  } else {
    // pas encore l'anniversaire cette année civile → année profectée en cours
    yearStartMs = Date.UTC(atUtc.getUTCFullYear() - 1, bm, bd, bh, bmin);
    age = atUtc.getUTCFullYear() - 1 - by;
  }
  const yearEndMs = Date.UTC(new Date(yearStartMs).getUTCFullYear() + 1, bm, bd, bh, bmin);

  return { age, yearStart: new Date(yearStartMs), yearEnd: new Date(yearEndMs) };
}

// Cœur du calcul. `natalAscSign` : 0..11 (déjà calculé par le moteur natal).
export function computeProfection(
  natalAscSign: number,
  birthUtc: Date,
  atUtc: Date,
): ProfectionResult {
  const { age, yearStart, yearEnd } = computeAge(birthUtc, atUtc);

  // Maison profectée : 1 par an depuis l'Ascendant, sens zodiacal.
  const profectedHouse = (age % 12) + 1;                 // 1..12
  // Signe occupant cette maison (whole-sign : maison 1 = signe de l'Asc).
  const profectedSign = (((natalAscSign + (profectedHouse - 1)) % 12) + 12) % 12;

  const yearLord = TRADITIONAL_RULERS[profectedSign]!;
  const modernCoRuler = MODERN_CO_RULERS[profectedSign] ?? null;

  return {
    age, profectedHouse, profectedSign,
    yearLord, modernCoRuler,
    yearStartUtc: yearStart, yearEndUtc: yearEnd,
  };
}
