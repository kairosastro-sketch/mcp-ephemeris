// ============================================================
// de440-engine.ts — Moteur JPL DE440 (DE440-ENGINE-V1)
// ------------------------------------------------------------
// Troisième moteur, à côté de swisseph et d'AstraCore, sélectionné par
// ASTRO_ENGINE=de440. Positions géocentriques apparentes tirées des
// éphémérides DE440 du JPL (fichier compact `data/de440-1850-2150.leph`,
// < 0,001″ d'écart au fichier JPL), sans module natif.
//
// Mesuré contre JPL Horizons sur 1850-2149 : 0,19″ rms pour tous les corps
// (cf. scripts/de440/README.md).
//
// Périmètre de cette version :
//   - positions, vitesses et rétrogradations : Soleil → Pluton, Chiron,
//     Cérès, Pallas, Junon, Vesta (petits corps ajustés sur JPL Horizons) ;
//   - nœuds moyens et Lilith moyenne : formules analytiques de Chapront
//     (Meeus ch. 47), apogée projeté sur l'écliptique, équinoxe vrai ;
//   - Lilith vraie et nœud vrai : apogée et nœud osculateurs tirés de
//     l'état DE440 de la Lune (nœud vrai hors des positions courantes) ;
//   - éclipses de Soleil et de Lune (de440/eclipses.ts) : recherche, type,
//     magnitude, contacts, Saros — conformes au canon NASA ;
//   - positions équatoriales (astrocartographie), phase lunaire ;
//   - maisons : Placidus, Koch, Regiomontanus, Campanus, Porphyre, égales,
//     signes entiers et Vertex, conformes à swisseph (< 0,2″).
// Hors de la période du fichier, le routeur rend la main à l'autre moteur.
// ============================================================

import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  type PlanetPosition,
  type ChartResult,
  type ChartOptions,
  type MoonPhase,
  calculateAspects,
  partOfFortune,
  computeHermeticLots,
  houseOfLongitude,
  siderealCusps,
  n360,
} from "./astro-engine.js";
import { type EquatorialCoord, eclipticToEquatorial } from "./astrocartography.js";
import {
  NAIF, apparentEcliptic, apparentEquatorial, nutationLongitude, toEclipticOfDate, trueObliquity, type Ephemeris,
} from "./de440/apparent.js";
import { loadCompactFile } from "./de440/compact.js";
import { lunarAngularMomentumIcrf, osculatingApogeeIcrf } from "./de440/lunar.js";
import { deltaT } from "./de440/deltat.js";
import { moonDistance, type MoonDistance } from "./de440/moon-distance.js";
import { housesDe440 } from "./de440/houses.js";
import {
  findNextLunarEclipse, findNextSolarEclipse, lunarEclipseDetails, solarEclipseDetails,
  type LunarEclipseDetails, type NextLunarEclipse, type NextSolarEclipse, type SolarEclipseDetails,
} from "./de440/eclipses.js";

const DATA_FILE = "de440-1850-2150.leph";

let _eph: Ephemeris | null = null;
let _range: { start: number; end: number } | null = null;
let _loadError: string | null = null;
let _loadAttempted = false;

/** Emplacements essayés, dans l'ordre : variable d'environnement, puis le paquet. */
function candidatePaths(): string[] {
  const out: string[] = [];
  const env = process.env["DE440_EPHEMERIS_PATH"];
  if (env) out.push(env);
  try {
    // ESM (sources, vitest) ; en bundle CJS import.meta.url est indéfini
    const url = import.meta.url;
    if (url) out.push(fileURLToPath(new URL(`../data/${DATA_FILE}`, url)));
  } catch { /* contexte sans import.meta */ }
  out.push(join(process.cwd(), "packages", "ephemeris", "data", DATA_FILE));
  out.push(join(process.cwd(), "data", DATA_FILE));
  return out;
}

export function ensureDe440Loaded(): boolean {
  if (_eph) return true;
  if (_loadAttempted) return false;
  _loadAttempted = true;
  const paths = candidatePaths();
  const found = paths.find(p => existsSync(p));
  if (!found) {
    _loadError = `fichier ${DATA_FILE} introuvable (essayé : ${paths.join(", ")})`;
    return false;
  }
  try {
    const f = loadCompactFile(found);
    _eph = f.ephemeris;
    // Bornes en JD TT. Au début, le temps de lumière fait lire la position de
    // la cible AVANT l'instant demandé (Pluton : jusqu'à 0,29 j) ; aux deux
    // bouts, la vitesse demande ± H.
    _range = { start: f.startJd + 0.35, end: f.endJd - 0.02 };
    return true;
  } catch (err) {
    _loadError = err instanceof Error ? err.message : String(err);
    return false;
  }
}

export function isDe440Loaded(): boolean { return _eph !== null; }
export function getDe440LoadError(): string | null { return _loadError; }

/** Vrai si le fichier chargé couvre ce JD UT. */
export function de440Covers(JD: number): boolean {
  if (!ensureDe440Loaded() || !_range) return false;
  const jdTT = JD + deltaT(JD) / 86400;
  return jdTT >= _range.start && jdTT <= _range.end;
}

function eph(): Ephemeris {
  if (!ensureDe440Loaded()) throw new Error(`moteur DE440 indisponible : ${_loadError}`);
  return _eph!;
}

// ──────────────────────────────────────────────────────────
// Points lunaires moyens (Chapront, Meeus 47.7 et 50) — TT
// ──────────────────────────────────────────────────────────

/** Longitude moyenne du nœud ascendant, équinoxe moyen de date (degrés). */
function meanNodeMeanEquinox(T: number): number {
  return 125.0445479 - 1934.1362891 * T + 0.0020754 * T * T + T ** 3 / 467441 - T ** 4 / 60616000;
}

function meanNodeTT(jdTT: number): number {
  const T = (jdTT - 2451545) / 36525;
  return n360(meanNodeMeanEquinox(T) + nutationLongitude(jdTT));
}

/** Inclinaison moyenne de l'orbite lunaire sur l'écliptique (Meeus ch. 47). */
const MEAN_LUNAR_INCLINATION = 5.1453964;

/**
 * Lilith moyenne : apogée moyen de l'orbite lunaire. Sa longitude moyenne
 * (périgée moyen + 180°) se compte le long de l'orbite moyenne, inclinée de
 * ~5,15° : on la projette sur l'écliptique depuis le nœud moyen, comme le
 * décrit la documentation de Swiss Ephemeris (§ 2.2.1). Sans projection,
 * l'erreur atteint ±7′.
 */
function meanApogeeTT(jdTT: number): number {
  const T = (jdTT - 2451545) / 36525;
  const perigee = 83.3532465 + 4069.0137287 * T - 0.0103200 * T * T - T ** 3 / 80053 + T ** 4 / 18999000;
  const node = meanNodeMeanEquinox(T);
  const u = (perigee + 180 - node) * Math.PI / 180;
  const i = MEAN_LUNAR_INCLINATION * Math.PI / 180;
  const projected = node + Math.atan2(Math.sin(u) * Math.cos(i), Math.cos(u)) * 180 / Math.PI;
  return n360(projected + nutationLongitude(jdTT));
}

/**
 * Lilith vraie : apogée de l'orbite osculatrice de la Lune (lunar.ts),
 * exprimé dans l'écliptique vraie de date. Vérifié contre les éléments
 * osculateurs de JPL Horizons : < 0,05″.
 */
function trueApogeeTT(jdTT: number): number {
  const [x, y] = toEclipticOfDate(osculatingApogeeIcrf(eph(), jdTT), jdTT);
  return n360(Math.atan2(y, x) * 180 / Math.PI);
}

// ──────────────────────────────────────────────────────────
// Positions
// ──────────────────────────────────────────────────────────

const BODY_KEYS = [
  "sun", "moon", "mercury", "venus", "mars", "jupiter", "saturn", "uranus", "neptune", "pluto",
  "chiron", "ceres", "pallas", "juno", "vesta",
] as const;
/** Demi-pas de la dérivée centrée (jours) : vitesse instantanée, comme swisseph. */
const H = 0.01;

/**
 * Nœud vrai : nœud ascendant de l'orbite osculatrice de la Lune sur
 * l'écliptique vraie de date. h exprimé dans ce repère, le nœud est dans
 * la direction ẑ × h = (−h_y, h_x, 0). Vérifié contre les éléments
 * osculateurs de JPL Horizons (< 0,1″).
 */
function trueNodeTT(jdTT: number): number {
  const [hx, hy] = toEclipticOfDate(lunarAngularMomentumIcrf(eph(), jdTT), jdTT);
  return n360(Math.atan2(hx, -hy) * 180 / Math.PI);
}

function lonAt(key: string, jdTT: number): number {
  if (key === "northNode") return meanNodeTT(jdTT);
  if (key === "trueNode") return trueNodeTT(jdTT);
  if (key === "lilith") return meanApogeeTT(jdTT);
  if (key === "lilithTrue") return trueApogeeTT(jdTT);
  return apparentEcliptic(eph(), NAIF[key]!, jdTT).lon;
}

function position(key: string, jdTT: number): PlanetPosition {
  const lon = lonAt(key, jdTT);
  let d = lonAt(key, jdTT + H) - lonAt(key, jdTT - H);
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  const speed = d / (2 * H);
  return {
    key,
    longitude: lon,
    signIdx: Math.floor(lon / 30),
    degree: lon % 30,
    // Le Soleil et la Lune ne rétrogradent jamais ; la Lilith moyenne avance
    retrograde: speed < 0,
    speed,
  };
}

/**
 * MCP-BOUNDS-V1 : longitude d'UN corps, sans vitesse ni les autres corps.
 * Même valeur que allPositionsDe440(JD)[key].longitude ; undefined si la
 * clé n'est pas calculée par ce moteur.
 */
export function longitudeDe440(key: string, JD: number): number | undefined {
  const known = key === "northNode" || key === "lilith" || key === "lilithTrue"
    || (BODY_KEYS as readonly string[]).includes(key);
  return known ? lonAt(key, JD + deltaT(JD) / 86400) : undefined;
}

/** Toutes les positions géocentriques apparentes pour un JD UT. */
export function allPositionsDe440(JD: number): Record<string, PlanetPosition> {
  const jdTT = JD + deltaT(JD) / 86400;
  const out: Record<string, PlanetPosition> = {};
  for (const key of BODY_KEYS) out[key] = position(key, jdTT);
  out["northNode"] = position("northNode", jdTT);
  out["lilith"] = position("lilith", jdTT);
  out["lilithTrue"] = position("lilithTrue", jdTT);
  const nn = out["northNode"]!;
  const sn = n360(nn.longitude + 180);
  out["southNode"] = {
    key: "southNode",
    longitude: sn,
    signIdx: Math.floor(sn / 30),
    degree: sn % 30,
    retrograde: nn.retrograde ?? false,
    ...(nn.speed !== undefined ? { speed: nn.speed } : {}),
  };
  return out;
}

/**
 * Nœud nord vrai (osculateur), longitude et vitesse, pour un JD UT. Hors
 * des positions courantes : le thème garde le nœud moyen, comme swisseph.
 */
export function trueNodeDe440(JD: number): PlanetPosition {
  return position("trueNode", JD + deltaT(JD) / 86400);
}

/** Distance Terre-Lune géométrique, prochains périgée et apogée, pour un JD UT. */
export function moonDistanceDe440(JD: number): MoonDistance {
  return moonDistance(eph(), JD, _range!.end);
}

// Éclipses (de440/eclipses.ts). JD UT ; une recherche qui sortirait du
// fichier (au-delà de 2150) lève une erreur, que le routeur rattrape.
export function solarEclipseDetailsDe440(JD: number): SolarEclipseDetails | null { return solarEclipseDetails(eph(), JD); }
export function lunarEclipseDetailsDe440(JD: number): LunarEclipseDetails | null { return lunarEclipseDetails(eph(), JD); }
export function findNextSolarEclipseDe440(JD: number, backward = false): NextSolarEclipse | null { return findNextSolarEclipse(eph(), JD, backward); }
export function findNextLunarEclipseDe440(JD: number, backward = false): NextLunarEclipse | null { return findNextLunarEclipse(eph(), JD, backward); }

export function isRetrogradeDe440(key: string, JD: number): boolean {
  if (key === "southNode") key = "northNode";
  if (key !== "northNode" && key !== "lilith" && key !== "lilithTrue" && !(key in NAIF)) return false;
  return position(key, JD + deltaT(JD) / 86400).retrograde ?? false;
}

/** RA/Dec apparentes (équateur vrai de date) des corps tracés en astrocartographie. */
export function equatorialPositionsDe440(JD: number): Record<string, EquatorialCoord> {
  const jdTT = JD + deltaT(JD) / 86400;
  const out: Record<string, EquatorialCoord> = {};
  for (const key of ["sun", "moon", "mercury", "venus", "mars", "jupiter", "saturn", "uranus", "neptune", "pluto"]) {
    const { ra, dec } = apparentEquatorial(eph(), NAIF[key]!, jdTT);
    out[key] = { ra, dec };
  }
  out["northNode"] = eclipticToEquatorial(meanNodeTT(jdTT), 0, trueObliquity(jdTT));
  return out;
}

// ──────────────────────────────────────────────────────────
// Phase lunaire (mêmes bornes et textes que swiss-engine)
// ──────────────────────────────────────────────────────────

const PHASES_FR: Record<string, { phase: string; description: string }> = {
  moon_new:    { phase: "Nouvelle Lune",          description: "Temps des semences et des intentions nouvelles" },
  moon_waxc:   { phase: "Premier croissant",      description: "Croissance, construction, prise d'élan" },
  moon_firstq: { phase: "Premier quartier",       description: "Décisions, action, dépassement des obstacles" },
  moon_waxg:   { phase: "Gibbeuse croissante",    description: "Perfectionnement, ajustements, persévérance" },
  moon_full:   { phase: "Pleine Lune",            description: "Culmination, révélation, intensité émotionnelle" },
  moon_wang:   { phase: "Gibbeuse décroissante",  description: "Gratitude, partage, diffusion" },
  moon_lastq:  { phase: "Dernier quartier",       description: "Lâcher-prise, révisions, ajustements" },
  moon_wanc:   { phase: "Dernier croissant",      description: "Repos, introspection, purification" },
};

function moonPhaseFromLongitudes(sunLon: number, moonLon: number): MoonPhase {
  const el = n360(moonLon - sunLon);
  let key: string, emoji: string;
  if      (el <  11.25) { key = "moon_new";    emoji = "🌑"; }
  else if (el <  78.75) { key = "moon_waxc";   emoji = "🌒"; }
  else if (el < 101.25) { key = "moon_firstq"; emoji = "🌓"; }
  else if (el < 168.75) { key = "moon_waxg";   emoji = "🌔"; }
  else if (el < 191.25) { key = "moon_full";   emoji = "🌕"; }
  else if (el < 258.75) { key = "moon_wang";   emoji = "🌖"; }
  else if (el < 281.25) { key = "moon_lastq";  emoji = "🌗"; }
  else if (el < 348.75) { key = "moon_wanc";   emoji = "🌘"; }
  else                  { key = "moon_new";    emoji = "🌑"; }
  const info = PHASES_FR[key]!;
  const illumination = (1 - Math.cos((el * Math.PI) / 180)) / 2;
  return { key, phase: info.phase, emoji, illumination: Math.round(illumination * 100) / 100, description: info.description };
}

export function moonPhaseDe440(JD: number): MoonPhase {
  const jdTT = JD + deltaT(JD) / 86400;
  return moonPhaseFromLongitudes(lonAt("sun", jdTT), lonAt("moon", jdTT));
}

// ──────────────────────────────────────────────────────────
// Sidéral : ayanamsa Lahiri
// ──────────────────────────────────────────────────────────

/**
 * Lahiri : 23°15′00,658″ au 21/03/1956 0h TT (JD 2435553,5). Cette valeur
 * de l'Indian Ephemeris inclut la nutation du jour (0,004658035°) : on la
 * retire pour obtenir l'ayanamsa moyen, puis on ajoute la précession générale
 * en longitude p_A (IAU 2006). L'ayanamsa moyen est soustrait de la longitude
 * vraie, comme toSiderealSwiss. Donne 23,8571° à J2000 (23°51′25″).
 */
export function ayanamsaDe440(JD: number): number {
  const pA = (T: number) => (5028.796195 * T + 1.1054348 * T * T + 0.00007964 * T ** 3 - 0.000023857 * T ** 4) / 3600;
  const T = (JD + deltaT(JD) / 86400 - 2451545) / 36525;
  const T0 = (2435553.5 - 2451545) / 36525;
  return 23.250182778 - 0.004658035 + pA(T) - pA(T0);
}

const toSidereal = (lon: number, JD: number) => n360(lon - ayanamsaDe440(JD));

// ──────────────────────────────────────────────────────────
// Thème complet (même assemblage que computeChartFromJDSwiss)
// ──────────────────────────────────────────────────────────

export function computeChartFromJDDe440(
  JD: number,
  latitude: number,
  longitude: number,
  opts: ChartOptions = {},
): ChartResult {
  const zodiac      = opts.zodiac      ?? "tropical";
  const houseSystem = opts.houseSystem ?? "placidus";
  const T = (JD - 2451545) / 36525;

  // 1. Positions géocentriques
  let planets = allPositionsDe440(JD);

  // 2. Sidéral si demandé
  if (zodiac === "sidereal") {
    const adjusted: Record<string, PlanetPosition> = {};
    for (const k of Object.keys(planets)) {
      const slon = toSidereal(planets[k]!.longitude, JD);
      adjusted[k] = { ...planets[k]!, longitude: slon, signIdx: Math.floor(slon / 30), degree: slon % 30 };
    }
    planets = adjusted;
  }

  // 3. Maisons : temps sidéral apparent et obliquité vraie (de440/houses.ts),
  //    tous systèmes calculés ; au-delà des cercles polaires, Placidus et Koch
  //    passent en Porphyre (signalé par houses.system)
  const houses = housesDe440(houseSystem, JD, JD + deltaT(JD) / 86400, latitude, longitude);
  if (zodiac === "sidereal") {
    houses.asc   = toSidereal(houses.asc, JD);
    houses.cusps = siderealCusps(houseSystem, houses.cusps, houses.asc, c => toSidereal(c, JD));
    houses.mc    = toSidereal(houses.mc,  JD);
    if (houses.vertex != null) houses.vertex = toSidereal(houses.vertex, JD);
  }

  // 4. Maison de chaque planète
  for (const k of Object.keys(planets)) {
    planets[k]!.house = houseOfLongitude(planets[k]!.longitude, houses.cusps);
  }

  // 5. Rétrogrades — déjà posés par la vitesse
  const retrogrades: string[] = [];
  for (const k of ["mercury", "venus", "mars", "jupiter", "saturn", "uranus", "neptune", "pluto", "chiron", "ceres", "pallas", "juno", "vesta"]) {
    if (planets[k]?.retrograde) retrogrades.push(k);
  }

  // 6. Aspects
  const aspects = calculateAspects(planets);

  // 7. Part de Fortune et lots hermétiques
  const sunLon  = planets["sun"]!.longitude;
  const moonLon = planets["moon"]!.longitude;
  const sunAbove = ((sunLon - houses.asc + 360) % 360) >= 180; // ≥180° = maisons 7-12 = thème de jour
  const pofLon = partOfFortune(sunLon, moonLon, houses.asc, !sunAbove);
  planets["fortune"] = {
    key: "fortune",
    longitude: pofLon,
    signIdx:   Math.floor(pofLon / 30),
    degree:    pofLon % 30,
    house:     houseOfLongitude(pofLon, houses.cusps),
  };
  const lots = computeHermeticLots(houses.asc, planets, !sunAbove, pofLon);

  // 8. Phase lunaire
  const phase = moonPhaseFromLongitudes(sunLon, moonLon);

  return {
    planets,
    houses,
    aspects,
    retrogrades,
    moonPhase: phase,
    numerology: 0,
    zodiac,
    houseSystem,
    JD, T,
    ayanamsa: zodiac === "sidereal" ? ayanamsaDe440(JD) : 0,
    lots,
    source: "de440",
  };
}

export function computeCurrentSkyDe440(lat: number, lng: number, opts: ChartOptions = {}): ChartResult {
  return computeChartFromJDDe440(Date.now() / 86400000 + 2440587.5, lat, lng, opts);
}

// DE440-ENGINE-V1 applied
