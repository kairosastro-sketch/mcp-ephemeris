// ============================================================
// @astro-platform/ephemeris — API publique
// ============================================================

// ── Moteur astro — fonctions routées via engine-router ─────
// ARCHIVE-EPHEMERIDES-SWISSEPH-V1 : computeChart/computeChartFromJD/
// computeCurrentSky délèguent à swiss-engine ou astro-engine selon
// la variable d'env ASTRO_ENGINE.
export {
  computeChart,            // @deprecated — conservé pour compat
  computeChartFromJD,      // ✦ entrée canonique (routée)
  computeCurrentSky,       // ✦ routée
  allPositions,            // ✦ routé (C3-FIX)
  longitudeOf,             // ✦ routé, un seul corps (MCP-BOUNDS-V1)
  isRetrograde,            // ✦ routé (C3-FIX)
  moonPhase,               // ✦ routé (C3-FIX)
  computeMoonDistance,     // ✦ MCP-MOON-DISTANCE-V1
  equatorialPositions,     // ✦ routé (ASTROCARTOGRAPHY-V1)
  computeAstrocartography, // ✦ assemblage lignes+parans (ASTROCARTOGRAPHY-V1)
  jdNow,                   // ✦ JD UT « maintenant »
  getActiveEngine,
  getEngineAt,
  // DE440-ENGINE-V1 : nœud vrai et éclipses routés (de440 → swisseph)
  computeTrueNode,
  computeSolarEclipseDetails,
  computeLunarEclipseDetails,
  findNextSolarEclipse,
  findNextLunarEclipse,
  getEngineDiagnostic,
  // EPHEMERIS-JD-MEMO-V1 — pilotage du memo de allPositions.
  // `clear` sert aussi hors tests (changement de config à chaud) ;
  // `setEnabled` / `size` existent pour prouver l'iso-résultat.
  clearPositionsMemo,
  setPositionsMemoEnabled,
  positionsMemoSize,
} from "./engine-router.js";

export type { AstroEngineName, AstrocartographyResult, ComputeAcgOptions } from "./engine-router.js";
export type { MoonDistance, MoonApsis } from "./de440/moon-distance.js";

// ── Astrocartographie (ASTROCARTOGRAPHY-V1) ──────────────
// Module pur (lignes AC/MC/DC/IC + parans) + helpers GST/obliquité.
// `equatorialPositions` (ci-dessus, routé) fournit les RA/Dec à injecter.
export {
  eclipticToEquatorial,
  bodyLines,
  computeAcgLines,
  findParans,
  findCrossParans,  // CYCLOCARTOGRAPHY — croisements transit×natal
  wrap180,
} from "./astrocartography.js";

export type {
  EquatorialCoord,
  EquatorialBody,
  GeoPoint,
  AngleType,
  BodyLines,
  Paran,
  CrossParan,       // CYCLOCARTOGRAPHY
  AcgOptions,
} from "./astrocartography.js";

export {
  gmstDeg,
  obliquityDeg,
  ACG_BODY_KEYS,
  ACG_SLOW_BODY_KEYS, // ASTROCARTOGRAPHY-TIMELINE-V1 — corps lents du curseur
} from "./astro-engine.js";

// ── Helpers calcul-pur (depuis astro-engine, partagés par les 2 moteurs) ──
// C3-FIX : allPositions / isRetrograde / moonPhase ne sont plus exportés
// ici en direct — ils passent désormais par engine-router (bloc ci-dessus)
// pour suivre le moteur actif (ASTRO_ENGINE).
export {
  calculateHouses,
  calculateHousesByCoords, // ✦ variante coord-directe
  calculateAspects,
  houseOfLongitude,
  partOfFortune,
  ayanamsa,
  toSidereal,
  n360,
  jd,
  jdFromLocal,             // @deprecated — utiliser localToUTC
  isDST,                   // @deprecated — remplacé par IANA tzdata
  ASPECT_TYPES,
} from "./astro-engine.js";

export type {
  ZodiacSystem,
  HouseSystem,
  CityCoords as AstroCityCoords,
  PlanetPosition,
  Aspect,
  AspectType,
  HouseSet,
  MoonPhase,
  ChartResult,
  ChartOptions,
} from "./astro-engine.js";

// ── Types partagés (EPHEMERIS-DEEP-CONSOLIDATION-V1) ─────
// Le package ne contient plus de liste hardcodée de villes.
// Le service ephemeris obtient les coordonnées via un resolver
// injecté au boot (ephemerisService.setCityResolver()), typiquement
// branché sur la table Postgres `cities` côté API.
export { CityNotFoundError } from "./types.js";
export type { CityCoords, CityResolver } from "./types.js";

// ── Éclipses — magnitude précise via Swiss Ephemeris ──────
// ECLIPSE-MAGNITUDE-V1 : enrichit la classification qualitative
// (`total`/`partial`/`marginal`, basée distance Soleil-Nœud) avec
// la vraie magnitude renvoyée par Swiss Ephemeris. Caller doit
// gérer le null (swisseph indispo / mode astracore fallback).
export {
  computeSolarEclipseDetailsSwiss,
  computeLunarEclipseDetailsSwiss,
  // ECLIPSE-FINDER-V1 : recherche de la prochaine/précédente éclipse.
  findNextSolarEclipseSwiss,
  findNextLunarEclipseSwiss,
} from "./swiss-engine.js";

export type {
  SolarEclipseDetails,
  LunarEclipseDetails,
  SolarEclipseKind,
  LunarEclipseKind,
  NextSolarEclipse,
  NextLunarEclipse,
} from "./swiss-engine.js";

// ── Numérologie (NUMEROLOGY-MODULE-V1) ──────────────────
// Chemin de vie pythagoricien — calculé depuis la date LOCALE de
// naissance (jamais l'UTC). Extrait de service.ts (STAB-PRE-5-V1).
export { computeLifePath } from "./numerology.js";

// ── Conseil jardinier du jour (LUNAR-GARDENING-V1) ──────
// Calendrier lunaire déterministe (type de jour + sève + nœud),
// dérivé de la position réelle de la Lune. Aucune sortie LLM.
export { lunarGardening } from "./lunar-gardening.js";
export type { LunarGardeningTip, GardeningDayType } from "./lunar-gardening.js";
// PLANTING-CALENDAR-V1 : calendrier de plantation potager + ornement (France).
export { PLANTING_CALENDAR, plantingForMonth } from "./planting-calendar.js";
export type { PlantingEntry, GardenCategory, PlantingForMonth } from "./planting-calendar.js";

// ── Dignités essentielles (DIGNITIES-V1) ────────────────
// Table pure signe→planète (domicile / exaltation / exil / chute),
// injectée en fait déterministe dans le contexte astral des prompts.
export { essentialDignity } from "./dignities.js";
export type { DignityInfo, DignityKind } from "./dignities.js";

// ── Poids natal (NATAL-WEIGHT-V1) ───────────────────────
// Points structurants du thème (maître d'ascendant, angulaires, aspects
// natals serrés, luminaires) → poids par planète + rôles, injectés en fait
// déterministe dans le contexte natal (« ── POIDS DU THÈME ── »).
export { computeNatalWeight } from "./natal-weight.js";
export type { NatalWeightResult, NatalWeightEntry, NatalWeightRole, NatalWeightInput } from "./natal-weight.js";

// ── Profections annuelles (PROFECTIONS-V1 / chantier HORO-HIERARCHY-V1) ──
// Maison profectée (whole-sign, 1/an depuis l'Ascendant) + Seigneur de l'année
// (régence traditionnelle). Facteur de convergence de la hiérarchie d'événements.
export { computeProfection, computeAge, TRADITIONAL_RULERS, MODERN_CO_RULERS } from "./profections.js";
export type { ProfectionResult, ProfectionPlanet, ModernCoRuler } from "./profections.js";

// ── Hiérarchie d'événements (EVENT-HIERARCHY-V1 / chantier HORO-HIERARCHY-V1) ──
// Score d'importance UNIQUE d'un événement céleste (S+N+X+H+C)×cadenceFit ; toutes
// les surfaces en tirent une vue. Réglages : chantiers/HORO-HIERARCHY-V1.md §11.
export {
  scoreEvent, rankDayEvents, orbBand,
  CATEGORY_S, CADENCE_FIT, N_MAX, H_TONE, C_YEARLORD, C_PROFECTED, ECLIPSE_CAP_FACTOR,
} from "./event-hierarchy.js";
export type {
  EventCategory, Cadence, Tone, Phase,
  CelestialEventInput, RankContext, EventFactors, RankedEvent,
} from "./event-hierarchy.js";

// ── Configurations (NATAL-PATTERNS-V1 / Chantier 3) ─────
// Motifs multi-planètes (stellium, grand trigone, T-carré, grande croix, yod)
// + leur activation par transit, injectés en fait déterministe dans les prompts.
export { detectNatalPatterns, activatedPatterns } from "./natal-patterns.js";
export type { NatalPattern, PatternKind, ActivatedPattern } from "./natal-patterns.js";

// ── Cuspides / double couleur (SIGN-CUSPS-V1) ───────────
// Détecte une position à quelques degrés d'un changement de signe
// (« pas de frontière dans l'espace ») → signe adjacent, fait injecté
// dans le contexte natal.
export { signCusp, CUSP_ORB_DEG } from "./cusps.js";
export type { CuspInfo } from "./cusps.js";

// ── Âge des planètes (PLANETARY-AGES-V1) ────────────────
// Stade de vie gouvernant selon l'âge (Lune→Mercure→…→Saturne),
// lentille de lecture injectée en fait dans le contexte natal.
export { planetaryAge } from "./planetary-ages.js";
export type { PlanetaryAge } from "./planetary-ages.js";

// ── Élément d'un signe (SYNASTRY-ESPIE-V1) ──────────────
// Feu / Terre / Air / Eau — pour la « lecture par couches » en synastrie.
export { signElement } from "./elements.js";
export type { SignElement, ElementKey } from "./elements.js";

// ── Né sous une lunaison (LUNATION-BORN-V1) ─────────────
// Phase de lune de naissance (pleine/nouvelle) → sensibilité accrue
// aux lunaisons ; boost de pertinence des notifs.
export { birthLunationPhase, BIRTH_LUNATION_ORB_DEG, lunationType } from "./birth-lunation.js";
export type { BirthLunationPhase, LunationType, LunationTypeInfo } from "./birth-lunation.js";

// ── Conversion heure locale → UTC (Luxon + IANA tzdata) ──
export {
  localToUTC,
  toLegacyPair,
  TimezoneError,
} from "./time-utc.service.js";

export type {
  TimeResolution,
  UtcConversionResult,
} from "./time-utc.service.js";

// ── Service haut niveau (cache Redis + API propre) ───────
export {
  ephemerisService,
  chartCacheKeyPrefix,
  cacheDelPrefix,
} from "./service.js";

export type {
  NatalChartInput,
  ChartMeta,
  EnrichedChart,
  EnrichedPlanet,
  EnrichedAspect,
  EnrichedHouse,
} from "./service.js";

// ARCHIVE-EPHEMERIDES-SWISSEPH-V1 applied

// EPHEMERIS-DEEP-CONSOLIDATION-V1 applied
