// ============================================================
// birth-lunation.ts — Né sous une lunaison (LUNATION-BORN-V1)
// ------------------------------------------------------------
// « Si on a soi-même une pleine lune à la naissance, on sera
// impacté » (J.-Y. Espié). Un natif dont le Soleil et la Lune de
// naissance sont en OPPOSITION est né en pleine lune ; en
// CONJONCTION, en nouvelle lune. Ces profils sont constitutionnellement
// plus réactifs aux lunaisons — fait pur, réutilisable (badge UI, boost
// de pertinence des notifs de lunaison).
// ============================================================

export type BirthLunationPhase = "full" | "new";

// Orbe par défaut : ±12° ≈ à ~1 jour de la lunaison exacte. Assez large
// pour capter une vraie « naissance sous pleine/nouvelle lune », assez
// serré pour rester une minorité (≈ 13 % des naissances).
export const BIRTH_LUNATION_ORB_DEG = 12;

/**
 * Phase de lune de naissance d'après les longitudes natales du Soleil et
 * de la Lune, ou null si le natif n'est pas né près d'une lunaison majeure.
 *
 * @param sunLon  longitude écliptique natale du Soleil (degrés).
 * @param moonLon longitude écliptique natale de la Lune (degrés).
 * @param orbDeg  demi-fenêtre autour de la conjonction/opposition.
 */
export function birthLunationPhase(
  sunLon: number,
  moonLon: number,
  orbDeg: number = BIRTH_LUNATION_ORB_DEG,
): BirthLunationPhase | null {
  if (!Number.isFinite(sunLon) || !Number.isFinite(moonLon)) return null;
  const diff = (((moonLon - sunLon) % 360) + 360) % 360; // 0..360
  const sep = diff > 180 ? 360 - diff : diff;            // séparation 0..180
  if (sep <= orbDeg) return "new";                        // conjonction → nouvelle lune
  if (sep >= 180 - orbDeg) return "full";                 // opposition → pleine lune
  return null;
}

// ============================================================
// NATAL-LUNATION-TYPE-V1 — les 8 phases de la lunaison (Rudhyar)
// ------------------------------------------------------------
// La phase de lune de naissance (élongation Lune−Soleil, 0-360°)
// donne un TEMPÉRAMENT de fond, indépendant du signe : de la
// Nouvelle Lune (instinct, subjectivité) à la Balsamique (lâcher-
// prise, graine du futur), en passant par la Pleine Lune (conscience,
// relation). Tout le monde en a une. Réf. Dane Rudhyar, The Lunation
// Cycle. Fait pur, injecté dans le contexte natal.
// ============================================================

export type LunationType =
  | "new" | "crescent" | "first_quarter" | "gibbous"
  | "full" | "disseminating" | "last_quarter" | "balsamic";

export interface LunationTypeInfo {
  key: LunationType;
  nameFr: string;
  nameEn: string;
  /** Glose courte FR du tempérament de la phase. */
  glossFr: string;
  /** Short EN gloss of the phase temperament. */
  glossEn: string;
}

// Les 8 phases, chacune couvrant 45° d'élongation (waxing 0-180, waning 180-360).
const LUNATION_TYPES: readonly LunationTypeInfo[] = [
  { key: "new",           nameFr: "Nouvelle Lune",    nameEn: "New Moon",      glossFr: "instinct, élan spontané, commencement subjectif",          glossEn: "instinct, spontaneous drive, subjective beginnings" },
  { key: "crescent",      nameFr: "Croissant",        nameEn: "Crescent",      glossFr: "l'effort d'émerger, s'arracher au passé, volonté d'avancer", glossEn: "the effort to emerge, breaking from the past, will to advance" },
  { key: "first_quarter", nameFr: "Premier Quartier", nameEn: "First Quarter", glossFr: "crise d'action, construire, bousculer les résistances",     glossEn: "crisis of action, building, pushing through resistance" },
  { key: "gibbous",       nameFr: "Gibbeuse",         nameEn: "Gibbous",       glossFr: "perfectionnement, quête de sens, analyse, dévouement",      glossEn: "refinement, search for meaning, analysis, devotion" },
  { key: "full",          nameFr: "Pleine Lune",      nameEn: "Full Moon",     glossFr: "pleine conscience, relation, objectivité, révélation",      glossEn: "full awareness, relationship, objectivity, revelation" },
  { key: "disseminating", nameFr: "Diffusante",       nameEn: "Disseminating", glossFr: "transmettre, partager, enseigner ce qu'on a compris",       glossEn: "transmitting, sharing, teaching what one has grasped" },
  { key: "last_quarter",  nameFr: "Dernier Quartier", nameEn: "Last Quarter",  glossFr: "crise de conscience, réorientation, remise en question",    glossEn: "crisis of consciousness, reorientation, questioning" },
  { key: "balsamic",      nameFr: "Balsamique",       nameEn: "Balsamic",      glossFr: "lâcher-prise, transition, graine du futur, retrait",        glossEn: "release, transition, seed of the future, withdrawal" },
];

/**
 * Type de lunaison de naissance (1 des 8 phases de Rudhyar) d'après les
 * longitudes natales du Soleil et de la Lune, ou null si entrée invalide.
 */
export function lunationType(sunLon: number, moonLon: number): LunationTypeInfo | null {
  if (!Number.isFinite(sunLon) || !Number.isFinite(moonLon)) return null;
  const elong = (((moonLon - sunLon) % 360) + 360) % 360; // élongation 0..360
  const idx = Math.min(7, Math.floor(elong / 45));        // 0..7
  return LUNATION_TYPES[idx]!;
}

// LUNATION-BORN-V1 applied
// NATAL-LUNATION-TYPE-V1 applied
