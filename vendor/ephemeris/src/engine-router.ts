// ============================================================
// engine-router.ts — Sélection runtime du moteur de calcul
// ------------------------------------------------------------
// ARCHIVE-EPHEMERIDES-SWISSEPH-V1
//
// Lit la variable d'environnement ASTRO_ENGINE :
//   - "swisseph"  → moteur Swiss Ephemeris (mode Moshier)
//   - "astracore" → moteur AstraCore (port maison VSOP/Meeus)
//   - défaut     → "swisseph" si la lib charge, sinon "astracore"
//
// En cas d'échec de chargement de swisseph quand ASTRO_ENGINE=swisseph,
// on retombe sur astracore avec un warning console (gracieux). Cela
// évite un crash en cascade si le binaire natif n'est pas disponible
// (ex. lors d'un build sans node-gyp).
//
// Le moteur effectif est mis en cache au premier appel : aucun coût
// par requête.
// ============================================================

/* eslint-disable @typescript-eslint/no-explicit-any, no-console */

import {
  computeChartFromJD as computeChartFromJDAstra,
  computeCurrentSky  as computeCurrentSkyAstra,
  computeChart       as computeChartAstra,
  allPositions       as allPositionsAstra,
  isRetrograde       as isRetrogradeAstra,
  moonPhase          as moonPhaseAstra,
  equatorialPositions as equatorialPositionsAstra, // ASTROCARTOGRAPHY-V1
  ACG_BODY_KEYS, // ASTROCARTOGRAPHY-V1 — set par défaut (filtre de corps)
  type ChartResult,
  type ChartOptions,
  type PlanetPosition,
  type MoonPhase,
} from "./astro-engine.js";

// ASTROCARTOGRAPHY-V1 : type équatorial + assemblage des lignes/parans.
import { type EquatorialCoord } from "./astrocartography.js";
import {
  computeAcgLines,
  findParans,
  type BodyLines,
  type Paran,
} from "./astrocartography.js";
import { gmstDeg } from "./astro-engine.js";

// Re-export des types pour permettre au reste du package (et aux
// consommateurs externes) d'utiliser le router comme remplacement
// drop-in de astro-engine côté types.
export type {
  ChartResult,
  ChartOptions,
  ZodiacSystem,
  HouseSystem,
  PlanetPosition,
  HouseSet,
  Aspect,
  AspectType,
  MoonPhase,
  CityCoords,
  HermeticLots,
} from "./astro-engine.js";

import {
  computeChartFromJDSwiss,
  computeCurrentSkySwiss,
  allPositionsSwiss,
  longitudeSwiss,
  isRetrogradeSwiss,
  moonPhaseSwiss,
  equatorialPositionsSwiss, // ASTROCARTOGRAPHY-V1
  ensureSwissephLoaded,
  isSwissephLoaded,
  getSwissephLoadError,
  trueNodeSwiss,
  computeSolarEclipseDetailsSwiss,
  computeLunarEclipseDetailsSwiss,
  findNextSolarEclipseSwiss,
  findNextLunarEclipseSwiss,
  type SolarEclipseDetails,
  type LunarEclipseDetails,
  type NextSolarEclipse,
  type NextLunarEclipse,
} from "./swiss-engine.js";

// DE440-ENGINE-V1 : moteur JPL DE440 (opt-in ASTRO_ENGINE=de440).
import {
  computeChartFromJDDe440,
  allPositionsDe440,
  longitudeDe440,
  isRetrogradeDe440,
  moonPhaseDe440,
  moonDistanceDe440,
  equatorialPositionsDe440,
  ensureDe440Loaded,
  isDe440Loaded,
  getDe440LoadError,
  de440Covers,
  trueNodeDe440,
  solarEclipseDetailsDe440,
  lunarEclipseDetailsDe440,
  findNextSolarEclipseDe440,
  findNextLunarEclipseDe440,
} from "./de440-engine.js";
import type { MoonDistance } from "./de440/moon-distance.js";

// ──────────────────────────────────────────────────────────
// Résolution du moteur (une seule fois)
// ──────────────────────────────────────────────────────────

export type AstroEngineName = "swisseph" | "astracore" | "de440";

let _activeEngine: AstroEngineName | null = null;
let _resolutionLog: string | null = null;

function resolveEngine(): AstroEngineName {
  if (_activeEngine) return _activeEngine;

  const requested = (process.env["ASTRO_ENGINE"] ?? "swisseph").toLowerCase().trim();

  if (requested === "astracore") {
    _activeEngine = "astracore";
    _resolutionLog = "ASTRO_ENGINE=astracore (explicite)";
    return _activeEngine;
  }

  // DE440-ENGINE-V1 : éphémérides JPL. Si le fichier compact manque, on
  // poursuit la résolution habituelle (swisseph, puis garde-fou prod).
  if (requested === "de440") {
    if (ensureDe440Loaded()) {
      _activeEngine = "de440";
      _resolutionLog = "ASTRO_ENGINE=de440 → éphémérides JPL chargées OK";
      return _activeEngine;
    }
    console.warn(`[ephemeris/router] ASTRO_ENGINE=de440 mais fichier indisponible (${getDe440LoadError()}) — résolution swisseph`);
  }

  // Par défaut ou "swisseph" : on tente swisseph
  if (ensureSwissephLoaded()) {
    _activeEngine = "swisseph";
    _resolutionLog = `ASTRO_ENGINE=${requested} → swisseph chargé OK`;
    return _activeEngine;
  }

  // ASTRO-NO-SILENT-FALLBACK-V1
  // swisseph est demandé mais ne charge pas. AstraCore (fallback maison
  // VSOP/Meeus) n'applique PAS de correction ΔT (TT vs UT) : il sert des
  // thèmes subtilement faux (Lune décalée de ~30″ en 1900, plusieurs degrés
  // pour des dates anciennes) SANS que personne ne le voie. On refuse donc
  // le fallback silencieux : en production il faut un opt-in EXPLICITE
  // (ASTRO_ALLOW_FALLBACK=true) pour accepter sciemment AstraCore. Hors prod
  // (dev local où le build natif swisseph échoue souvent) le fallback reste
  // autorisé avec un warning.
  const err = getSwissephLoadError();
  const isProd        = (process.env["NODE_ENV"] ?? "").toLowerCase() === "production";
  const allowFallback = (process.env["ASTRO_ALLOW_FALLBACK"] ?? "").toLowerCase() === "true";

  if (isProd && !allowFallback) {
    const msg =
      `[ephemeris/router] FATAL: ASTRO_ENGINE=${requested} mais swisseph ` +
      `indisponible (${err ?? "raison inconnue"}). Le fallback AstraCore ` +
      `n'applique pas ΔT et servirait des thèmes faux. Refus du fallback ` +
      `silencieux en production. Corrige le build/volume swisseph, ou pose ` +
      `ASTRO_ALLOW_FALLBACK=true pour accepter explicitement AstraCore.`;
    console.error(msg);
    throw new Error(msg);
  }

  _activeEngine = "astracore";
  _resolutionLog =
    `ASTRO_ENGINE=${requested} demandé mais swisseph indisponible ` +
    `(${err ?? "raison inconnue"}) — fallback sur astracore` +
    (allowFallback ? " (ASTRO_ALLOW_FALLBACK=true)" : " (hors production)");
  console.warn(`[ephemeris/router] ${_resolutionLog}`);
  return _activeEngine;
}

/**
 * Nom du moteur actif (résolu au premier appel).
 */
export function getActiveEngine(): AstroEngineName {
  return resolveEngine();
}

/**
 * DE440-ENGINE-V1 : moteur effectif pour un JD donné. Le fichier DE440 ne
 * couvre que 1850-2150 ; hors de cette période on rend la main à swisseph,
 * ou à AstraCore avec le même garde-fou prod que resolveEngine().
 */
function engineAt(JD: number): AstroEngineName {
  const engine = resolveEngine();
  if (engine !== "de440" || de440Covers(JD)) return engine;
  if (ensureSwissephLoaded()) return "swisseph";
  const isProd        = (process.env["NODE_ENV"] ?? "").toLowerCase() === "production";
  const allowFallback = (process.env["ASTRO_ALLOW_FALLBACK"] ?? "").toLowerCase() === "true";
  if (isProd && !allowFallback) {
    throw new Error(
      `[ephemeris/router] JD ${JD} hors de la période DE440 et swisseph indisponible : ` +
      `refus du repli AstraCore en production (ASTRO_ALLOW_FALLBACK=true pour l'accepter).`,
    );
  }
  return "astracore";
}

/**
 * DE440-ENGINE-V1 : moteur réellement utilisé pour un JD UT. Diffère de
 * getActiveEngine() hors de la période DE440 (repli swisseph/AstraCore) :
 * à afficher partout où l'on annonce le moteur d'un calcul daté.
 */
export function getEngineAt(JD: number): AstroEngineName {
  return engineAt(JD);
}

/**
 * Diagnostic complet — utilisé par /admin/ephemeris/health.
 */
export function getEngineDiagnostic(): {
  active: AstroEngineName;
  requested: string;
  swissephLoaded: boolean;
  swissephError: string | null;
  de440Loaded: boolean;
  de440Error: string | null;
  resolutionLog: string;
} {
  const active = resolveEngine();
  return {
    active,
    requested: (process.env["ASTRO_ENGINE"] ?? "swisseph").toLowerCase().trim(),
    swissephLoaded: isSwissephLoaded(),
    swissephError: getSwissephLoadError(),
    de440Loaded: isDe440Loaded(),
    de440Error: getDe440LoadError(),
    resolutionLog: _resolutionLog ?? "(non résolu)",
  };
}

/**
 * RESET pour les tests (force une nouvelle résolution).
 * Ne pas utiliser en prod.
 */
export function _resetEngineForTests(): void {
  _activeEngine = null;
  _resolutionLog = null;
}

// ──────────────────────────────────────────────────────────
// API routée — mêmes signatures que astro-engine
// ──────────────────────────────────────────────────────────

export function computeChartFromJD(
  JD: number,
  latitude: number,
  longitude: number,
  opts: ChartOptions = {},
): ChartResult {
  const engine = engineAt(JD);
  if (engine === "de440") return computeChartFromJDDe440(JD, latitude, longitude, opts);
  if (engine === "swisseph") {
    return computeChartFromJDSwiss(JD, latitude, longitude, opts);
  }
  return computeChartFromJDAstra(JD, latitude, longitude, opts);
}

export function computeCurrentSky(
  lat: number,
  lng: number,
  opts: ChartOptions = {},
): ChartResult {
  if (resolveEngine() === "de440") return computeChartFromJD(jdNow(), lat, lng, opts);
  if (resolveEngine() === "swisseph") {
    return computeCurrentSkySwiss(lat, lng, opts);
  }
  return computeCurrentSkyAstra(lat, lng, opts);
}

// ──────────────────────────────────────────────────────────
// C3-FIX : helpers calcul-pur routés (allPositions / isRetrograde /
// moonPhase). Avant ce fix, ces helpers étaient exportés en direct
// depuis AstraCore — sky-events.service et event-relevance.service
// tournaient donc toujours en Meeus, même sous ASTRO_ENGINE=swisseph.
// ──────────────────────────────────────────────────────────

// ──────────────────────────────────────────────────────────
// EPHEMERIS-JD-MEMO-V1 — mémoïsation de allPositions par JD
// ------------------------------------------------------------
// Un calcul de positions coûte 17 `swe_calc_ut` natifs SYNCHRONES
// (~0,13 ms sur le VPS de prod). Les services qui datent les aspects
// (transit-perfection, key-moments, sky-events, forecast) échantillonnent
// une fenêtre temporelle en boucle : pour un transitant donné,
// `scanStart` / `scanEnd` / `stepHours` sont IDENTIQUES d'un combo
// (point natal × aspect) à l'autre, donc les mêmes JD sont recalculés
// des centaines de fois. Mesuré en prod le 28/07/2026 sur
// GET /horoscope/daily : ~23 000 appels pour seulement ~71 JD distincts,
// soit 12,7 s d'event loop bloquée — et comme le process Node est
// unique, TOUTE l'API gelait pendant ce temps (sonde /health/ready
// mesurée à 11 838 ms au lieu de 22 ms).
//
// Deux docstrings du dépôt prescrivaient déjà cette mémoïsation sans
// qu'elle soit honorée au site d'appel :
//   - key-moments.service.ts       « À mémoïser en amont … »
//   - transit-perfection.service.ts « PAS de cache par instant … »
//
// ⚠️ POURQUOI ON RENVOIE UNE COPIE
// `computeChartFromJD` (astro-engine ET swiss-engine) MUTE l'objet
// renvoyé : il pose `planets[k].house`, écrase `retrograde` / `speed`
// et ajoute `planets["fortune"]`. Rendre l'objet mémoïsé tel quel
// laisserait ces mutations empoisonner le cache et corromprait maisons
// et Part de Fortune par intermittence. La copie coûte ~17 spreads
// (quelques µs) contre ~130 µs de calcul natif : le gain reste d'un
// facteur ~100, et la sémantique d'origine est strictement préservée.
//
// La clé est le JD EXACT (pas arrondi) : aucun résultat ne peut changer.
// ──────────────────────────────────────────────────────────

const POS_MEMO_MAX = 4096;
const _posMemo = new Map<number, Record<string, PlanetPosition>>();
let _posMemoEngine: string | null = null;

// Interrupteur d'arrêt, même convention que EPHEMERIS_DISABLE_REDIS
// (service.ts:67) : si le memo devait poser problème en prod, on le coupe
// par variable d'environnement sans redéployer de code.
let _posMemoEnabled = process.env["EPHEMERIS_DISABLE_JD_MEMO"] !== "1";

function copyPositions(src: Record<string, PlanetPosition>): Record<string, PlanetPosition> {
  const out: Record<string, PlanetPosition> = {};
  for (const k of Object.keys(src)) out[k] = { ...src[k]! };
  return out;
}

function computeAllPositions(JD: number, _engine: string): Record<string, PlanetPosition> {
  // DE440-ENGINE-V1 : le moteur effectif dépend du JD (période DE440).
  const engine = engineAt(JD);
  if (engine === "de440") return allPositionsDe440(JD);
  return engine === "swisseph" ? allPositionsSwiss(JD) : allPositionsAstra(JD);
}

/**
 * Vide le memo. Appelé automatiquement si le moteur actif change ;
 * exposé pour les tests (comparaison memo on/off) et pour un éventuel
 * changement de configuration globale d'éphémérides à chaud.
 */
export function clearPositionsMemo(): void {
  _posMemo.clear();
}

/** Test-only : bascule le memo pour prouver l'égalité stricte des résultats. */
export function setPositionsMemoEnabled(on: boolean): void {
  _posMemoEnabled = on;
  _posMemo.clear();
}

/** Test-only : observabilité du memo (taille courante). */
export function positionsMemoSize(): number {
  return _posMemo.size;
}

/** Positions géocentriques de tous les corps pour un JD UT — routé. */
export function allPositions(JD: number): Record<string, PlanetPosition> {
  const engine = resolveEngine();

  if (!_posMemoEnabled) return computeAllPositions(JD, engine);

  // Le moteur est résolu et figé au premier appel en pratique, mais les
  // tests peuvent le changer : on ne veut jamais servir un JD calculé
  // par l'autre moteur.
  if (engine !== _posMemoEngine) {
    _posMemo.clear();
    _posMemoEngine = engine;
  }

  const hit = _posMemo.get(JD);
  if (hit) return copyPositions(hit);

  const fresh = computeAllPositions(JD, engine);

  // Borne mémoire : ~71 JD distincts suffisent à une requête, 4096 couvre
  // très largement. Au plafond on repart à zéro — comportement O(1) et
  // prévisible, préférable à une LRU pour un cache aussi court-vécu.
  if (_posMemo.size >= POS_MEMO_MAX) _posMemo.clear();
  _posMemo.set(JD, copyPositions(fresh));

  // `fresh` n'est aliasé par personne : on peut le rendre tel quel.
  return fresh;
}

/**
 * MCP-BOUNDS-V1 : longitude d'un seul corps. Les recherches d'événements
 * (ingrès, retours) échantillonnent des milliers d'instants pour UN corps :
 * on évite de calculer tous les autres. Mêmes valeurs que allPositions().
 */
export function longitudeOf(key: string, JD: number): number | undefined {
  const engine = engineAt(JD);
  const lon = engine === "de440" ? longitudeDe440(key, JD)
    : engine === "swisseph" ? longitudeSwiss(key, JD)
    : undefined;
  return lon ?? allPositions(JD)[key]?.longitude;
}

/** Statut rétrograde d'un corps — routé. */
export function isRetrograde(key: string, JD: number): boolean {
  const engine = engineAt(JD);
  if (engine === "de440") return isRetrogradeDe440(key, JD);
  return engine === "swisseph"
    ? isRetrogradeSwiss(key, JD)
    : isRetrogradeAstra(key, JD);
}

/** Phase lunaire pour un JD UT — routé. */
export function moonPhase(JD: number): MoonPhase {
  const engine = engineAt(JD);
  if (engine === "de440") return moonPhaseDe440(JD);
  return engine === "swisseph"
    ? moonPhaseSwiss(JD)
    : moonPhaseAstra(JD);
}

// ──────────────────────────────────────────────────────────
// DE440-ENGINE-V1 — nœud vrai et éclipses, routés
// ------------------------------------------------------------
// Sous de440 (dans 1850-2150) : calcul JPL ; sinon swisseph, et null sans
// lui (AstraCore ne calcule ni l'un ni les autres). Pas de garde-fou prod
// ici : ces fonctions rendaient déjà null en mode AstraCore.
// ──────────────────────────────────────────────────────────

function onDe440(JD: number): boolean {
  return resolveEngine() === "de440" && de440Covers(JD);
}

/** Calcul DE440, ou undefined si la recherche sort du fichier (fin 2150). */
function tryDe440<T>(f: () => T): T | undefined {
  try { return f(); } catch { return undefined; }
}

/** Nœud nord vrai (osculateur), ou null si aucun moteur ne le fournit. */
export function computeTrueNode(JD: number): PlanetPosition | null {
  return onDe440(JD) ? trueNodeDe440(JD) : trueNodeSwiss(JD);
}

/** Distance Terre-Lune (DE440 seulement) ; null hors de la période du fichier. */
export function computeMoonDistance(JD: number): MoonDistance | null {
  return onDe440(JD) ? moonDistanceDe440(JD) : null;
}

export function computeSolarEclipseDetails(JD: number): SolarEclipseDetails | null {
  const r = onDe440(JD) ? tryDe440(() => solarEclipseDetailsDe440(JD)) : undefined;
  return r !== undefined ? r : computeSolarEclipseDetailsSwiss(JD);
}

export function computeLunarEclipseDetails(JD: number): LunarEclipseDetails | null {
  const r = onDe440(JD) ? tryDe440(() => lunarEclipseDetailsDe440(JD)) : undefined;
  return r !== undefined ? r : computeLunarEclipseDetailsSwiss(JD);
}

export function findNextSolarEclipse(JD: number, backward = false): NextSolarEclipse | null {
  const r = onDe440(JD) ? tryDe440(() => findNextSolarEclipseDe440(JD, backward)) : undefined;
  return r !== undefined ? r : findNextSolarEclipseSwiss(JD, backward);
}

export function findNextLunarEclipse(JD: number, backward = false): NextLunarEclipse | null {
  const r = onDe440(JD) ? tryDe440(() => findNextLunarEclipseDe440(JD, backward)) : undefined;
  return r !== undefined ? r : findNextLunarEclipseSwiss(JD, backward);
}

/**
 * ASTROCARTOGRAPHY-V1 — Positions équatoriales (RA/Dec) de tous les corps
 * tracés en astrocartographie, pour un JD UT — routé selon le moteur actif.
 */
export function equatorialPositions(JD: number): Record<string, EquatorialCoord> {
  const engine = engineAt(JD);
  if (engine === "de440") return equatorialPositionsDe440(JD);
  return engine === "swisseph"
    ? equatorialPositionsSwiss(JD)
    : equatorialPositionsAstra(JD);
}

/** ASTROCARTOGRAPHY-V1 — Résultat assemblé : corps + lignes + parans. */
export interface AstrocartographyResult {
  /** JD UT de l'instant calculé. */
  jd: number;
  /** Temps sidéral de Greenwich (degrés) à cet instant. */
  gst: number;
  /** Corps avec leurs coordonnées équatoriales (RA/Dec). */
  bodies: Array<{ key: string; ra: number; dec: number }>;
  /** Les 4 lignes d'angularité par corps. */
  lines: BodyLines[];
  /** Croisements (parans) entre corps. */
  parans: Paran[];
}

/** ASTROCARTOGRAPHY-V1 — Options d'assemblage de la carte. */
export interface ComputeAcgOptions {
  /**
   * Sous-ensemble de corps à tracer (clés de `equatorialPositions`). Par
   * défaut : les 10 luminaires/planètes classiques (ACG_BODY_KEYS), ce qui
   * préserve le comportement de la carte natale et de la carte « maintenant ».
   * Le curseur de dates passe ACG_SLOW_BODY_KEYS (Jupiter→Pluton + Nœud).
   */
  bodyKeys?: readonly string[];
  /** Pas d'échantillonnage des courbes AC/DC (degrés). Défaut moteur = 1.5. */
  latStep?: number;
}

/**
 * ASTROCARTOGRAPHY-V1 — Assemble la carte astrocartographique complète pour
 * un JD UT : positions équatoriales (moteur actif) → lignes AC/MC/DC/IC →
 * parans. Source unique de vérité de la géométrie, partagée par la carte
 * générale (home, JD = maintenant), la carte natale (JD = naissance) et le
 * curseur de dates (JD = mois choisi, corps lents uniquement).
 */
export function computeAstrocartography(
  JD: number,
  opts: ComputeAcgOptions = {},
): AstrocartographyResult {
  const eq  = equatorialPositions(JD);
  const gst = gmstDeg(JD);
  // Filtre de corps : défaut = les 10 classiques (northNode présent dans `eq`
  // mais exclu ici), donc aucune régression sur les cartes existantes.
  const allow = new Set(opts.bodyKeys ?? ACG_BODY_KEYS);
  const bodies = Object.entries(eq)
    .filter(([key]) => allow.has(key))
    .map(([key, c]) => ({ key, ra: c.ra, dec: c.dec }));
  const lineOpts = opts.latStep ? { latStep: opts.latStep } : {};
  const lines  = computeAcgLines(bodies, gst, lineOpts);
  const parans = findParans(lines);
  return { jd: JD, gst, bodies, lines, parans };
}

/** ASTROCARTOGRAPHY-V1 — JD UT de l'instant présent. */
export function jdNow(): number {
  return Date.now() / 86400000 + 2440587.5;
}

/**
 * computeChart (ancienne signature city-name) :
 * pas de version Swisseph dédiée — on reste sur AstraCore qui sait
 * résoudre une ville via getCity. Cette fonction est marquée
 * @deprecated dans astro-engine et ne devrait plus être utilisée
 * par le code applicatif (service.ts utilise computeChartFromJD).
 */
export function computeChart(
  dateStr: string,
  timeStr: string,
  city: string,
  opts: ChartOptions = {},
): ChartResult {
  return computeChartAstra(dateStr, timeStr, city, opts);
}

// ARCHIVE-EPHEMERIDES-SWISSEPH-V1 applied
// DE440-ENGINE-V1 applied
