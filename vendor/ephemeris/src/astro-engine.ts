// ============================================================
// astro-engine.ts — Moteur AstraCore : assemblage des thèmes
// ------------------------------------------------------------
// Port TypeScript du moteur Astronomy Engine v3
// Source : astracore_4.html (AstraCore, 20 fixes appliqués)
//
// ASTRO-ENGINE-SPLIT-V1 : le moteur est découpé en modules
// (déplacement pur, zéro changement de logique) ; ce fichier reste
// le POINT D'ENTRÉE — il assemble les thèmes et RÉ-EXPORTE toute
// l'API historique (aucun import existant à changer) :
//
//   engine-core.ts   constantes, n360, jd, nutation/obliquité,
//                    Kepler, types de base (PlanetPosition…)
//   vsop.ts          éléments orbitaux, positions hélio 3D,
//                    conversions géocentriques, isRetrograde
//   solar-lunar.ts   Soleil (Meeus ch.25), Lune (Brown), nœud,
//                    latitude lunaire, phase lunaire
//   houses.ts        GMST/LST, ASC/MC, Placidus/Égales/Signe
//                    entier/Koch, houseOfLongitude
//   aspects.ts       tables canoniques + calculateAspects
//   lots.ts          Part de Fortune + 7 Lots hermétiques
//
// Fournit (assemblage) :
//   • allPositions / equatorialPositions (toutes planètes, un JD)
//   • Ayanamsa Lahiri (zodiaque sidéral)
//   • computeChartFromJD / computeChart / computeCurrentSky
// ============================================================

/* eslint-disable @typescript-eslint/no-explicit-any */

// ASTROCARTOGRAPHY-V1 : conversion écliptique→équatorial déléguée au
// module pur astrocartography (réutilisé aussi par swiss-engine).
import { eclipticToEquatorial, type EquatorialCoord } from "./astrocartography.js";
// NUMEROLOGY-MODULE-V1 : implémentation unique du chemin de vie.
import { computeLifePath } from "./numerology.js";

import {
  n360,
  obl,
  type ZodiacSystem,
  type HouseSystem,
  type PlanetPosition,
} from "./engine-core.js";
import {
  OUTER_PLANETS,
  helioPos3D,
  helioToGeoLon,
  helioToGeoLonLat,
  isRetrograde,
  angularSpeed,
} from "./vsop.js";
import { sunGeo, moonGeo, lunarNode, moonLat, moonPhase, type MoonPhase } from "./solar-lunar.js";
import {
  calculateHouses,
  calculateHousesByCoords,
  houseOfLongitude,
  siderealCusps,
  type HouseSet,
} from "./houses.js";
import { calculateAspects, type Aspect } from "./aspects.js";
import { partOfFortune, computeHermeticLots, type HermeticLots } from "./lots.js";

// ──────────────────────────────────────────────────────────
// Ré-exports — API historique d'astro-engine (inchangée)
// ──────────────────────────────────────────────────────────
// (nutLon/obl/solveKepler restent internes à engine-core — ils étaient
// privés avant le découpage, la surface publique ne change pas.)
export { n360, jd } from "./engine-core.js";
export type { ZodiacSystem, HouseSystem, CityCoords, PlanetPosition } from "./engine-core.js";
export { isRetrograde, angularSpeed } from "./vsop.js";
export { moonPhase } from "./solar-lunar.js";
export type { MoonPhase } from "./solar-lunar.js";
export {
  gmstDeg,
  obliquityDeg,
  calculateHouses,
  calculateHousesByCoords,
  houseOfLongitude,
  siderealCusps,
} from "./houses.js";
export type { HouseSet } from "./houses.js";
export { ASPECT_TYPES, MINOR_ASPECT_TYPES, calculateAspects } from "./aspects.js";
export type { AspectType, Aspect } from "./aspects.js";
export { partOfFortune, computeHermeticLots } from "./lots.js";
export type { HermeticLots } from "./lots.js";

// ──────────────────────────────────────────────────────────
// Helpers temps legacy (dépréciés)
// ──────────────────────────────────────────────────────────
/**
 * @deprecated L'ancien DST "dernier dimanche de mars/octobre" ne couvrait
 *   ni les règles historiques, ni hors Europe occidentale, ni les heures
 *   ambiguës/inexistantes. Voir `time-utc.service.ts::localToUTC`.
 *
 * On conserve la fonction pour compat des tests legacy mais elle ne doit
 * plus être appelée depuis le flux natal réel.
 */
export function isDST(y: number, m: number, d: number, baseTz: number): boolean {
  if (baseTz < -2 || baseTz > 3) return false;
  const mar = new Date(y, 2, 31);
  while (mar.getDay() !== 0) mar.setDate(mar.getDate() - 1);
  const oct = new Date(y, 9, 31);
  while (oct.getDay() !== 0) oct.setDate(oct.getDate() - 1);
  const dt = new Date(y, m - 1, d);
  return dt >= mar && dt < oct;
}

/**
 * @deprecated Utiliser `localToUTC(date, time, ianaTz).jdUT` depuis
 *   `time-utc.service.ts`. Cette version maison :
 *     - mélange convention UTC et locale selon le `tz` passé
 *     - ne gère pas les heures ambiguës/inexistantes
 *     - ne couvre pas les règles historiques
 *   Elle ne doit plus être appelée par le service natal.
 */
export function jdFromLocal(
  _dateStr: string,
  _timeStr: string,
  _city: string,
): number {
  // CI-DEBT-PURGE-V1-C: getCity() retiré par EPHEMERIS-DEEP-CONSOLIDATION-V1.
  // Cette fonction est inutilisable. Migrer vers la nouvelle API :
  //   localToUTC(date, time, ianaTz).jdUT  →  computeChartFromJD(jd, lat, lng)
  throw new Error(
    "[ephemeris] jdFromLocal() est désactivée — getCity() a été retirée " +
    "par EPHEMERIS-DEEP-CONSOLIDATION-V1. " +
    "Utiliser localToUTC() depuis time-utc.service.ts puis " +
    "computeChartFromJD() pour calculer un thème."
  );
}

// ──────────────────────────────────────────────────────────
// DELTAT-ASTRACORE-V1 — ΔT = TT − UT (secondes)
// ──────────────────────────────────────────────────────────
/**
 * ΔT (Temps Terrestre − Temps Universel), en secondes, pour un JD UT.
 * Polynômes d'Espenak & Meeus (2006, NASA GSFC) — couvrent finement
 * 1800→2150 (dates de naissance réalistes) ; hors bornes, parabole long
 * terme de Morrison & Stephenson (−20 + 32·u², u = (an−1820)/100).
 *
 * POURQUOI : les séries d'éphémérides d'AstraCore (Meeus/VSOP) attendent du
 * Temps Terrestre. Jusqu'ici `allPositions` leur passait le JD **UT** brut,
 * sans corriger ΔT (~69 s en 2026, ~40 s en 1970) — un décalage temporel qui
 * déplaçait les corps (surtout la Lune, ~0,5″/s). Swiss Ephemeris, lui,
 * applique ΔT nativement. On corrige donc les POSITIONS (pas les maisons, qui
 * dépendent correctement de l'UT via le temps sidéral).
 */
export function deltaTSeconds(JD: number): number {
  // Année décimale approximative (ΔT est une fonction lisse : l'approx suffit).
  const year = 2000 + (JD - 2451545) / 365.25;
  const longTerm = (y: number): number => { const u = (y - 1820) / 100; return -20 + 32 * u * u; };
  if (year < 1800 || year >= 2150) return longTerm(year);
  let t: number;
  if (year < 1860) {
    t = year - 1800;
    return 13.72 - 0.332447 * t + 0.0068612 * t ** 2 + 0.0041116 * t ** 3
      - 0.00037436 * t ** 4 + 0.0000121272 * t ** 5 - 0.0000001699 * t ** 6 + 0.000000000875 * t ** 7;
  }
  if (year < 1900) {
    t = year - 1860;
    return 7.62 + 0.5737 * t - 0.251754 * t ** 2 + 0.01680668 * t ** 3 - 0.0004473624 * t ** 4 + t ** 5 / 233174;
  }
  if (year < 1920) {
    t = year - 1900;
    return -2.79 + 1.494119 * t - 0.0598939 * t ** 2 + 0.0061966 * t ** 3 - 0.000197 * t ** 4;
  }
  if (year < 1941) {
    t = year - 1920;
    return 21.20 + 0.84493 * t - 0.076100 * t ** 2 + 0.0020936 * t ** 3;
  }
  if (year < 1961) {
    t = year - 1950;
    return 29.07 + 0.407 * t - t ** 2 / 233 + t ** 3 / 2547;
  }
  if (year < 1986) {
    t = year - 1975;
    return 45.45 + 1.067 * t - t ** 2 / 260 - t ** 3 / 718;
  }
  if (year < 2005) {
    t = year - 2000;
    return 63.86 + 0.3345 * t - 0.060374 * t ** 2 + 0.0017275 * t ** 3 + 0.000651814 * t ** 4 + 0.00002373599 * t ** 5;
  }
  if (year < 2050) {
    t = year - 2000;
    return 62.92 + 0.32217 * t + 0.005589 * t ** 2;
  }
  // 2050 ≤ an < 2150
  return -20 + 32 * ((year - 1820) / 100) ** 2 - 0.5628 * (2150 - year);
}

/** Siècles juliens TT depuis J2000, à partir d'un JD UT (ΔT appliqué). */
function ttCenturiesFromUT(jdUT: number): number {
  return (jdUT + deltaTSeconds(jdUT) / 86400 - 2451545) / 36525;
}

// ──────────────────────────────────────────────────────────
// Positions de toutes les planètes (géocentriques) pour un JD
// ──────────────────────────────────────────────────────────
export function allPositions(JD: number): Record<string, PlanetPosition> {
  // DELTAT-ASTRACORE-V1 : T en Temps Terrestre (ΔT appliqué) pour les séries
  // d'éphémérides. Les vitesses (différences finies ±0,5 j ci-dessous) restent
  // justes : ΔT est quasi constant sur une journée.
  const T = ttCenturiesFromUT(JD);
  const pos: Record<string, PlanetPosition> = {};

  // TRANSIT-SPEED-V1 : différence finie CENTRÉE sur ±0,5 j, exprimée en
  // siècles juliens (l'unité de T). La fenêtre valant un jour pile, l'écart
  // de longitude EST la vitesse en degrés/jour. Même schéma que
  // vsop.angularSpeed, appliqué aux corps qui ne passent pas par VSOP
  // (Soleil, Lune, nœuds) — sans quoi la Lune, le corps le plus rapide,
  // n'aurait pas de vitesse sur le moteur de repli.
  const HALF_DAY_T = 0.5 / 36525;
  const speedOf = (lonAt: (t: number) => number): number => {
    let diff = lonAt(T + HALF_DAY_T) - lonAt(T - HALF_DAY_T);
    if (diff >  180) diff -= 360;
    if (diff < -180) diff += 360;
    return diff;
  };

  // Soleil
  const sun = sunGeo(T);
  const sunSpeed = speedOf(t => sunGeo(t).lon);
  pos["sun"] = {
    key: "sun",
    longitude: sun.lon,
    signIdx:   Math.floor(sun.lon / 30),
    degree:    sun.lon % 30,
    speed:     sunSpeed,
    retrograde: false, // le Soleil apparent ne rétrograde jamais
  };

  // Lune
  const ml = moonGeo(T);
  const moonSpeed = speedOf(t => moonGeo(t));
  pos["moon"] = {
    key: "moon",
    longitude: ml,
    signIdx:   Math.floor(ml / 30),
    degree:    ml % 30,
    speed:     moonSpeed,
    retrograde: false, // la Lune non plus
  };

  // Planètes
  const earthH = helioPos3D("earth", T);
  // TRANSIT-SPEED-V1 : mêmes bornes ±0,5 j que `speedOf`, mais la Terre n'est
  // calculée qu'une fois pour toutes les planètes (la vitesse géocentrique
  // dépend du mouvement des deux corps — c'est ce qui crée les rétrogradations).
  const earthH1 = helioPos3D("earth", T - HALF_DAY_T);
  const earthH2 = helioPos3D("earth", T + HALF_DAY_T);
  OUTER_PLANETS.forEach(k => {
    const pH = helioPos3D(k, T);
    const lon = helioToGeoLon(pH, earthH);
    const g1 = helioToGeoLon(helioPos3D(k, T - HALF_DAY_T), earthH1);
    const g2 = helioToGeoLon(helioPos3D(k, T + HALF_DAY_T), earthH2);
    let speed = g2 - g1;
    if (speed >  180) speed -= 360;
    if (speed < -180) speed += 360;
    pos[k] = {
      key: k,
      longitude: lon,
      signIdx:   Math.floor(lon / 30),
      degree:    lon % 30,
      speed,
      retrograde: speed < 0,
    };
  });

  // Nœud lunaire Nord + Sud
  // SOUTH-NODE-RETRO-FIX : le nœud lunaire moyen est toujours rétrograde
  // (longitude moyenne décroissante : −1934°/siècle). Les deux nœuds
  // partagent l'axe nodal → même statut, sinon ils s'affichent « Direct ».
  const nn = lunarNode(T);
  // TRANSIT-SPEED-V1 : les deux nœuds partagent l'axe (sud = nord + 180),
  // donc la même dérivée. Négative : le nœud moyen recule.
  const nodeSpeed = speedOf(t => lunarNode(t));
  pos["northNode"] = {
    key: "northNode",
    longitude: nn,
    signIdx:   Math.floor(nn / 30),
    degree:    nn % 30,
    retrograde: true,
    speed:     nodeSpeed,
  };
  const sn = n360(nn + 180);
  pos["southNode"] = {
    key: "southNode",
    longitude: sn,
    signIdx:   Math.floor(sn / 30),
    degree:    sn % 30,
    retrograde: true,
    speed:     nodeSpeed,
  };

  return pos;
}

// ──────────────────────────────────────────────────────────
// ASTROCARTOGRAPHY-V1 — Positions équatoriales (RA/Dec)
// ──────────────────────────────────────────────────────────
/**
 * Corps tracés en astrocartographie : les 10 luminaires/planètes
 * classiques. Pas de nœuds/Lilith/Chiron en V1 (ce sont des points, pas
 * des lignes d'angularité usuelles — extensible plus tard).
 */
export const ACG_BODY_KEYS = [
  "sun", "moon", "mercury", "venus", "mars",
  "jupiter", "saturn", "uranus", "neptune", "pluto",
] as const;

/**
 * ASTROCARTOGRAPHY-TIMELINE-V1 — Corps « lents » tracés sur le curseur de
 * dates de la carte générale. Seuls eux gardent un sens à une date décalée :
 * leur ligne dérive de quelques degrés par mois (lisible), là où une planète
 * rapide balaie la Terre en heures. On y ajoute le Nœud lunaire (moyen), qui
 * recule de ~19°/an — sa dérive est nette et signifiante.
 */
export const ACG_SLOW_BODY_KEYS = [
  "jupiter", "saturn", "uranus", "neptune", "pluto", "northNode",
] as const;

/**
 * Ascension droite + déclinaison (degrés) de chaque corps pour un JD UT,
 * moteur AstraCore. Convertit la position écliptique géocentrique (λ, β)
 * en équatorial via l'obliquité moyenne. β est calculée (latitude lunaire
 * série Meeus, latitude planétaire depuis le vecteur 3D) — jamais supposée
 * nulle, sauf pour le Soleil qui est sur l'écliptique par définition.
 */
export function equatorialPositions(JD: number): Record<string, EquatorialCoord> {
  // DELTAT-ASTRACORE-V1 : mêmes séries TT que allPositions (positions
  // corrigées de ΔT ; l'obliquité en TT est plus juste aussi, écart négligeable).
  const T   = ttCenturiesFromUT(JD);
  const eps = obl(T);
  const out: Record<string, EquatorialCoord> = {};

  // Soleil : β = 0 (sur l'écliptique)
  out["sun"] = eclipticToEquatorial(sunGeo(T).lon, 0, eps);

  // Lune : latitude écliptique non négligeable (±5,1°)
  out["moon"] = eclipticToEquatorial(moonGeo(T), moonLat(T), eps);

  // Planètes : longitude + latitude géocentriques depuis le vecteur 3D
  const earthH = helioPos3D("earth", T);
  for (const k of ["mercury","venus","mars","jupiter","saturn","uranus","neptune","pluto"]) {
    const g = helioToGeoLonLat(helioPos3D(k, T), earthH);
    out[k] = eclipticToEquatorial(g.lon, g.lat, eps);
  }

  // Nœud lunaire (moyen) : point sur l'écliptique, β = 0. Disponible pour le
  // curseur de dates (ACG_SLOW_BODY_KEYS) ; absent du set par défaut, donc
  // sans effet sur la carte natale / la carte « maintenant ».
  out["northNode"] = eclipticToEquatorial(lunarNode(T), 0, eps);

  return out;
}

// ──────────────────────────────────────────────────────────
// Ayanamsa Lahiri (pour zodiaque sidéral)
// ──────────────────────────────────────────────────────────
export function ayanamsa(JD: number): number {
  const T = (JD - 2451545) / 36525;
  const y = 2000 + T * 100;
  return 22.460 + 1.3748 * (y - 1900) / 100 - 0.000572 * (y - 1900) * (y - 1900) / 1e6;
}

export function toSidereal(lon: number, JD: number): number {
  return n360(lon - ayanamsa(JD));
}

// ──────────────────────────────────────────────────────────
// CALCUL COMPLET D'UN THÈME
// ──────────────────────────────────────────────────────────
export interface ChartResult {
  planets:    Record<string, PlanetPosition>;
  houses:     HouseSet;
  aspects:    Aspect[];
  retrogrades: string[];
  moonPhase:  MoonPhase;
  numerology: number;
  zodiac:     ZodiacSystem;
  houseSystem: HouseSystem;
  JD:         number;
  T:          number;
  ayanamsa:   number;
  /** POINTS-ARABES-V1 : les 7 Lots hermétiques (Paulus Alexandrinus). */
  lots:       HermeticLots;
  /** C2-FIX : moteur réel ayant produit le thème ("meeus" = AstraCore). */
  // DE440-ENGINE-V1 : "de440" = éphémérides JPL (de440-engine.ts).
  source:     "meeus" | "swiss" | "de440";
}

export interface ChartOptions {
  zodiac?:      ZodiacSystem;
  houseSystem?: HouseSystem;
}

/**
 * Calcule un thème à partir d'un JD UT + coordonnées directes.
 *
 * Entrée canonique recommandée par le nouveau `service.ts`. Évite :
 *   - le lookup `CITIES[name]`
 *   - toute conversion timezone implicite (le JD UT est déjà UTC)
 *   - la pollution temporaire de la map CITIES (sujet aux races)
 */
export function computeChartFromJD(
  JD: number,
  latitude: number,
  longitude: number,
  opts: ChartOptions = {},
): ChartResult {
  const zodiac      = opts.zodiac      ?? "tropical";
  const houseSystem = opts.houseSystem ?? "placidus";

  const T = (JD - 2451545) / 36525;

  // 1. Positions géocentriques
  let planets = allPositions(JD);

  // 2. Ajustement sidéral si demandé
  if (zodiac === "sidereal") {
    const adjusted: Record<string, PlanetPosition> = {};
    for (const k of Object.keys(planets)) {
      const slon = toSidereal(planets[k]!.longitude, JD);
      adjusted[k] = {
        ...planets[k]!,
        longitude: slon,
        signIdx: Math.floor(slon / 30),
        degree:  slon % 30,
      };
    }
    planets = adjusted;
  }

  // 3. Maisons — version coord-directe (pas de lookup CITIES)
  const houses = calculateHousesByCoords(houseSystem, JD, latitude, longitude);
  if (zodiac === "sidereal") {
    houses.asc   = toSidereal(houses.asc, JD);
    houses.cusps = siderealCusps(houseSystem, houses.cusps, houses.asc, c => toSidereal(c, JD));
    houses.mc    = toSidereal(houses.mc,  JD);
  }

  // 4. Assigner la maison à chaque planète
  for (const k of Object.keys(planets)) {
    planets[k]!.house = houseOfLongitude(planets[k]!.longitude, houses.cusps);
  }

  // 5. Rétrogrades
  // TRANSIT-SPEED-V1 : un seul calcul de vitesse — le signe donne le
  // rétrograde (comportement inchangé), la valeur alimente `speed`.
  const retrogrades: string[] = [];
  (["mercury","venus","mars","jupiter","saturn","uranus","neptune","pluto"] as const).forEach(k => {
    const v = angularSpeed(k, JD);
    const r = v !== undefined && v < 0;
    if (planets[k]) {
      planets[k]!.retrograde = r;
      if (v !== undefined) planets[k]!.speed = v;
    }
    if (r) retrogrades.push(k);
  });

  // 6. Aspects
  const aspects = calculateAspects(planets);

  // 7. Part de Fortune
  const sunLon  = planets["sun"]!.longitude;
  const moonLon = planets["moon"]!.longitude;
  const sunAbove = ((sunLon - houses.asc + 360) % 360) >= 180; // B1-FIX : ≥180° = maisons 7-12 = au-dessus de l'horizon (thème de jour)
  const pofLon = partOfFortune(sunLon, moonLon, houses.asc, !sunAbove);
  planets["fortune"] = {
    key: "fortune",
    longitude: pofLon,
    signIdx:   Math.floor(pofLon / 30),
    degree:    pofLon % 30,
    house:     houseOfLongitude(pofLon, houses.cusps),
  };

  // 8. Phase lunaire
  const phase = moonPhase(JD);

  // 9. Numérologie — note : le path de vie dépend de la date LOCALE
  //    pas de la date UTC. Le service.ts dérive la numérologie depuis
  //    `localBirthDate` et la pose via meta, on laisse 0 ici.
  const numerology = 0;

  // 10. POINTS-ARABES-V1 : Lots hermétiques (même sect que la Part de Fortune).
  const lots = computeHermeticLots(houses.asc, planets, !sunAbove, pofLon);

  return {
    planets,
    houses,
    aspects,
    retrogrades,
    moonPhase: phase,
    numerology,
    zodiac,
    houseSystem,
    JD, T,
    ayanamsa: zodiac === "sidereal" ? ayanamsa(JD) : 0,
    lots,
    source: "meeus",
  };
}

/**
 * Calcule un thème natal complet.
 *
 * @deprecated Utiliser `computeChartFromJD(jdUT, lat, lng, opts)` depuis
 *   `service.ts`. Cette surcharge a une convention temps implicite
 *   (via `jdFromLocal` → DST maison) qui n'est plus recommandée.
 *
 * @param dateStr "YYYY-MM-DD" (date locale de naissance)
 * @param timeStr "HH:MM" (heure locale de naissance)
 * @param city    nom de la ville (doit être dans CITIES)
 * @param opts    { zodiac, houseSystem }
 */
export function computeChart(
  dateStr: string,
  timeStr: string,
  city:    string,
  opts:    ChartOptions = {},
): ChartResult {
  const zodiac      = opts.zodiac      ?? "tropical";
  const houseSystem = opts.houseSystem ?? "placidus";

  const JD = jdFromLocal(dateStr, timeStr, city);
  const T  = (JD - 2451545) / 36525;

  // 1. Positions géocentriques
  let planets = allPositions(JD);

  // 2. Ajustement sidéral si demandé
  if (zodiac === "sidereal") {
    const adjusted: Record<string, PlanetPosition> = {};
    for (const k of Object.keys(planets)) {
      const slon = toSidereal(planets[k]!.longitude, JD);
      adjusted[k] = {
        ...planets[k]!,
        longitude: slon,
        signIdx: Math.floor(slon / 30),
        degree:  slon % 30,
      };
    }
    planets = adjusted;
  }

  // 3. Maisons
  const houses = calculateHouses(houseSystem, JD, city);
  if (zodiac === "sidereal") {
    houses.asc   = toSidereal(houses.asc, JD);
    houses.cusps = siderealCusps(houseSystem, houses.cusps, houses.asc, c => toSidereal(c, JD));
    houses.mc    = toSidereal(houses.mc,  JD);
  }

  // 4. Assigner la maison à chaque planète
  for (const k of Object.keys(planets)) {
    planets[k]!.house = houseOfLongitude(planets[k]!.longitude, houses.cusps);
  }

  // 5. Rétrogrades
  // TRANSIT-SPEED-V1 : un seul calcul de vitesse — le signe donne le
  // rétrograde (comportement inchangé), la valeur alimente `speed`.
  const retrogrades: string[] = [];
  (["mercury","venus","mars","jupiter","saturn","uranus","neptune","pluto"] as const).forEach(k => {
    const v = angularSpeed(k, JD);
    const r = v !== undefined && v < 0;
    if (planets[k]) {
      planets[k]!.retrograde = r;
      if (v !== undefined) planets[k]!.speed = v;
    }
    if (r) retrogrades.push(k);
  });

  // 6. Aspects
  const aspects = calculateAspects(planets);

  // 7. Part de Fortune
  const sunLon  = planets["sun"]!.longitude;
  const moonLon = planets["moon"]!.longitude;
  const sunAbove = ((sunLon - houses.asc + 360) % 360) >= 180; // B1-FIX : ≥180° = maisons 7-12 = au-dessus de l'horizon (thème de jour)
  const pofLon = partOfFortune(sunLon, moonLon, houses.asc, !sunAbove);
  planets["fortune"] = {
    key: "fortune",
    longitude: pofLon,
    signIdx:   Math.floor(pofLon / 30),
    degree:    pofLon % 30,
    house:     houseOfLongitude(pofLon, houses.cusps),
  };

  // 8. Phase lunaire
  const phase = moonPhase(JD);

  // 9. Numérologie — NUMEROLOGY-MODULE-V1 : l'ancienne variante locale
  // (somme de TOUS les chiffres d'un coup) divergeait de la méthode
  // canonique pour certaines dates. On délègue au module unique.
  const s = computeLifePath(dateStr);

  // 10. POINTS-ARABES-V1 : Lots hermétiques (même sect que la Part de Fortune).
  const lots = computeHermeticLots(houses.asc, planets, !sunAbove, pofLon);

  return {
    planets,
    houses,
    aspects,
    retrogrades,
    moonPhase: phase,
    numerology: s,
    zodiac,
    houseSystem,
    JD, T,
    ayanamsa: zodiac === "sidereal" ? ayanamsa(JD) : 0,
    lots,
    source: "meeus",
  };
}

/**
 * Calcule le thème du moment présent (transits).
 *
 * Version corrigée : on utilise `computeChartFromJD` avec un JD UT
 * calculé depuis l'instant système, sans mutation globale de CITIES.
 */
export function computeCurrentSky(
  lat:  number,
  lng:  number,
  opts: ChartOptions = {},
): ChartResult {
  // JD UT depuis l'instant système (Date.now est millis UTC).
  const JD = Date.now() / 86400000 + 2440587.5;
  return computeChartFromJD(JD, lat, lng, opts);
}

// EPHEMERIS-DEEP-CONSOLIDATION-V1 applied
// CI-DEBT-PURGE-V1-C applied
// ASTRO-ENGINE-SPLIT-V1 applied
