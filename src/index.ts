// ============================================================
// @cosmosos/mcp-ephemeris — serveur MCP « le vrai ciel pour votre IA »
// ------------------------------------------------------------
// Expose le moteur d'éphéméride llmastro (packages/ephemeris) comme
// outils MCP, appelables par Claude Desktop / Cursor / MCP Inspector.
//
// ⚠️ Principe cardinal : le LLM ne calcule JAMAIS les positions.
// Ce serveur est une façade sur des fonctions PURES du package
// @astro-platform/ephemeris. Les positions sont calculées côté code,
// et validables en direct contre JPL Horizons (NASA).
//
// Moteur par défaut : de440 — éphémérides JPL DE440 en TypeScript pur,
// sans binaire, fichier compact livré dans data/ (1850-2150, 0,19″ RMS
// contre Horizons sur le benchmark). Hors de cette période : swisseph si l'addon natif est
// installé, sinon AstraCore (VSOP/Meeus pur-TS).
// ============================================================

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import {
  computeChartFromJD,
  computeCurrentSky,
  moonPhase,
  computeMoonDistance,
  allPositions,
  computeAstrocartography,
  calculateAspects,
  computeSolarEclipseDetails,
  computeLunarEclipseDetails,
  findNextSolarEclipse,
  findNextLunarEclipse,
  computeLifePath,
  localToUTC,
  getActiveEngine,
  getEngineAt,
  getEngineDiagnostic,
} from "@astro-platform/ephemeris";

import {
  SIGNS_FR,
  dateToJd,
  jdToDate,
  signIdxOf,
  n360,
  JULIAN_YEAR,
  bodyLongitude,
  crossAspects,
  innerAspects,
  toneSummary,
  compositeAngles,
  compositePositions,
  findLongitudeReturn,
  findIngresses,
  findRetrogradeStations,
  findTransitContacts,
  assertScanRange,
  INGRESS_STEP_DAYS,
  STATION_STEP_DAYS,
  MAX_INGRESS_YEARS,
  MAX_MOON_INGRESS_YEARS,
  MAX_STATION_YEARS,
  MAX_CONTACT_YEARS,
  MAX_MOON_CONTACT_DAYS,
  type TransitContact,
  egyptianTermOf,
  solarArcAt,
} from "./astro-tools.js";
import { horizonsLongitude } from "./horizons.js";

// Défauts pour l'usage autonome (npx) : pas de Redis (aucune infra requise),
// et fallback AstraCore autorisé si l'addon natif swisseph n'a pas pu être
// compilé sur la machine de l'utilisateur. Un ASTRO_ENGINE explicite l'emporte.
process.env["EPHEMERIS_DISABLE_REDIS"] ??= "1";
process.env["ASTRO_ALLOW_FALLBACK"] ??= "true";
// DE440-ENGINE-V1 : JPL DE440 par défaut (aucune compilation requise).
process.env["ASTRO_ENGINE"] ??= "de440";

// ── Helpers de formatage ───────────────────────────────────

/**
 * ISO 8601 strict : soit une date seule (YYYY-MM-DD, lue à 00:00 UTC), soit
 * date + heure AVEC fuseau (Z ou ±HH:MM). Sans fuseau, `new Date()` lit
 * l'heure dans le fuseau du serveur : le même transit donnerait 12:00Z ou
 * 10:00Z selon la machine. Les autres formats (« 02/31/2026 »…) sont refusés.
 */
const ISO_INSTANT = /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

/** Parse un instant ISO en Date UTC ; jette une erreur lisible si invalide ou sans fuseau. */
function parseUtc(datetime: string): Date {
  const m = ISO_INSTANT.exec(datetime);
  const d = new Date(datetime);
  if (!m || !isCalendarDate(m[1]!) || Number.isNaN(d.getTime())) {
    throw new Error(
      `datetime invalide : "${datetime}" (attendu ISO 8601 avec fuseau, jour existant, ex. 2026-07-18T14:00:00Z ou 2026-07-18T16:00:00+02:00 ; une date seule YYYY-MM-DD vaut 00:00 UTC)`,
    );
  }
  return d;
}

/** Date cible YYYY-MM-DD → JD à 0 h UTC ; rejette les jours qui n'existent pas. */
function targetDateToJd(targetDate: string): number {
  if (!isCalendarDate(targetDate)) {
    throw new Error(`targetDate invalide : "${targetDate}" (attendu YYYY-MM-DD, jour existant)`);
  }
  return dateToJd(new Date(`${targetDate}T00:00:00Z`));
}

type Birth = { date: string; time: string; timezone: string; latitude: number; longitude: number };

/**
 * DE440-ACCURACY-V1 : naissance locale → UTC. La longitude est transmise pour
 * les naissances d'avant l'heure standard (temps moyen du lieu, pas celui de
 * la capitale) : même résultat que le thème du site.
 *
 * Une heure qui n'existe pas (passage à l'heure d'été) est calculée pour
 * l'heure décalée ; une heure qui existe deux fois (retour à l'heure d'hiver)
 * pour sa première occurrence. `ajustement` le dit, avec l'heure utilisée.
 */
function birthToUtc(b: Omit<Birth, "latitude">) {
  const r = localToUTC(b.date, b.time, b.timezone, { longitude: b.longitude });
  if (r.resolution === "valid") return { ...r, ajustement: null };
  // Heure murale réellement retenue = instant UTC + décalage appliqué. On part
  // de utcISO (exact à la ms) : reconvertir le jour julien perd des fractions
  // de ms et 02:01 s'afficherait 02:00 (02:00:59.999).
  const local = new Date(Date.parse(r.utcISO) + r.offsetMinutes * 60000);
  const heureUtilisee = local.toISOString().slice(11, 16);
  const dateUtilisee = local.toISOString().slice(0, 10);
  const ajustement = r.resolution === "nonexistent"
    ? {
        statut: "heure_inexistante",
        heureDemandee: b.time,
        heureUtilisee,
        ...(dateUtilisee !== b.date ? { dateUtilisee } : {}),
        note: `${b.time} n'existe pas le ${b.date} dans ${b.timezone} (passage à l'heure d'été) : ` +
          `calcul fait pour ${heureUtilisee}. Vérifiez l'heure de naissance.`,
      }
    : {
        statut: "heure_ambigue",
        heureDemandee: b.time,
        heureUtilisee,
        decalageUtcMinutes: r.offsetMinutes,
        note: `${b.time} existe deux fois le ${b.date} dans ${b.timezone} (retour à l'heure d'hiver) : ` +
          `calcul fait pour la première occurrence (UTC${r.offsetMinutes >= 0 ? "+" : "-"}${Math.abs(r.offsetMinutes) / 60}). ` +
          `Vérifiez l'heure de naissance.`,
      };
  return { ...r, ajustement };
}

/** Écho de la naissance dans une réponse, avec l'ajustement d'heure s'il y en a un. */
function birthEcho(b: Birth, conv: ReturnType<typeof birthToUtc>, withPlace = true) {
  const { date, time, timezone, latitude, longitude } = b;
  return {
    date, time, timezone,
    ...(withPlace ? { latitude, longitude } : {}),
    ...(conv.ajustement ? { ajustementHeure: conv.ajustement } : {}),
  };
}

/**
 * DE440-ACCURACY-V1 : moteur ayant RÉELLEMENT calculé ces instants. Hors de
 * 1850-2150, DE440 rend la main : « de440+swisseph » si les deux ont servi.
 */
function engineLabel(...jds: number[]): string {
  return [...new Set(jds.map(getEngineAt))].join("+");
}

/** Vrai si YYYY-MM-DD désigne un jour qui existe. */
function isCalendarDate(date: string): boolean {
  const d = new Date(`${date}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(d.getTime()) && d.toISOString().startsWith(date);
}

/** Distance Terre-Lune moyenne (demi-grand axe de l'orbite), en km. */
const MOON_MEAN_KM = 384_400;

/** Nom de signe FR depuis une longitude écliptique. */
function signOf(lon: number): string | null {
  return SIGNS_FR[signIdxOf(lon)] ?? null;
}

/** Position zodiacale lisible d'une longitude. */
function zodiacPosition(lon: number) {
  const l = n360(lon);
  return { longitude: Number(l.toFixed(4)), signe: signOf(l), degreDansSigne: Number((l % 30).toFixed(4)) };
}

/** Position zodiacale d'une éclipse : le Soleil (solaire) ou la Lune (lunaire) au maximum. */
function eclipsePosition(kind: "solar" | "lunar", jdMaximum: number) {
  const lon = bodyLongitude(kind === "solar" ? "sun" : "moon", jdMaximum);
  return lon === undefined ? null : zodiacPosition(lon);
}

/** Formate un Record<string, PlanetPosition> en tableau lisible. */
function formatPlanets(positions: Record<string, any>) {
  return Object.values(positions).map((p) => ({
    corps: p.key,
    longitude: Number(p.longitude?.toFixed(4)),
    signe: SIGNS_FR[p.signIdx] ?? null,
    degreDansSigne: Number(p.degree?.toFixed(4)),
    retrograde: p.retrograde ?? false,
    ...(p.house != null ? { maison: p.house } : {}),
  }));
}

/**
 * MCP-EXACT-WORD-V1 : « exact » est réservé au contact réellement atteint
 * (exactUTC de get_transit_dates). À un instant donné, on dit « moins de 1° ».
 */
function chartAspects<T extends { exact: boolean }>(aspects: T[]) {
  return aspects.map(({ exact, ...a }) => ({ ...a, moinsDe1Degre: exact }));
}

/** Ascendant ou Milieu du Ciel d'un thème. */
function anglePosition(lon: number | undefined) {
  return lon !== undefined && Number.isFinite(lon) ? zodiacPosition(lon) : null;
}

/** Fraction éclairée (0-1) → pourcentage, au même format dans tous les outils. */
const percent = (fraction: number) => Number((fraction * 100).toFixed(1));

const MAX_ORB = z.number().min(0.1).max(12).optional()
  .describe("Keep only the aspects within this orb in degrees, e.g. 3 for a shorter result (default: all).");

/** Emballe n'importe quelle valeur en réponse MCP texte (JSON compact : l'indentation coûtait un tiers de la réponse). */
function jsonResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

// Schéma commun « naissance » (réutilisé par natal, transits, synastrie…).
const BIRTH_SHAPE = {
  date: z.string().describe("Local date of birth, YYYY-MM-DD, e.g. \"1990-05-21\"."),
  time: z.string().describe("Local time of birth, 24-hour HH:mm, e.g. \"14:30\". Do not convert it to UTC."),
  timezone: z.string().describe("IANA time zone of the birth place, e.g. \"Europe/Paris\"."),
  latitude: z.number().min(-90).max(90).describe("Latitude of the birth place in decimal degrees (north is positive)."),
  longitude: z.number().min(-180).max(180).describe("Longitude of the birth place in decimal degrees (east is positive)."),
};

// MCP-DIRECTORY-READY-V1 : mentions exigées par les annuaires Claude et ChatGPT.
// Tous les outils calculent, sans rien modifier. Seul validate_against_horizons
// interroge un service extérieur (openWorldHint). Titres et descriptions en
// anglais pour les annuaires ; les champs des réponses restent en français.
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const INSTRUCTIONS = "Astrology and ephemeris calculations from NASA JPL DE440 data. All tools are read-only. " +
  "Field names, sign names and notes in the results are in French (signe = sign, maison = house, orbe = orb, moteur = engine). " +
  "Planet names and eclipse kinds are English keys, as in the inputs. " +
  "All result times are in UTC.";

const BODY_ENUM = z.enum([
  "sun", "moon", "mercury", "venus", "mars",
  "jupiter", "saturn", "uranus", "neptune", "pluto",
]);
const SLOW_BODIES = ["jupiter", "saturn", "uranus", "neptune", "pluto"] as const;
const NATAL_POINT_ENUM = z.enum([...BODY_ENUM.options, "ascendant", "milieuDuCiel"]);
const RETRO_BODY_ENUM = z.enum([
  "mercury", "venus", "mars", "jupiter", "saturn", "uranus", "neptune", "pluto",
]);

// ── Serveur MCP ────────────────────────────────────────────

const server = new McpServer({
  name: "ludivin-ephemeris",
  version: "0.4.3",
}, { instructions: INSTRUCTIONS });

// ────────────────────────────────────────────────────────────
// GROUPE 1 — Positions & ciel du moment
// ────────────────────────────────────────────────────────────

// Tool — positions planétaires à un instant donné
server.registerTool(
  "get_planet_positions",
  {
    title: "Planet positions",
    description: "Geocentric ecliptic positions of the Sun, Moon, planets, lunar nodes and Lilith at a given instant: longitude, sign, degree in sign and retrograde status. Use it for the sky at a date, without a birth chart.",
    inputSchema: {
      datetime: z.string().describe("ISO 8601 instant with a time zone (Z or ±HH:MM), e.g. \"2026-07-18T14:00:00Z\". A bare date means 00:00 UTC."),
    },
    annotations: READ_ONLY,
  },
  async ({ datetime }) => {
    const jd = dateToJd(parseUtc(datetime));
    return jsonResult({
      datetimeUTC: parseUtc(datetime).toISOString(),
      jd,
      moteur: getEngineAt(jd),
      corps: formatPlanets(allPositions(jd)),
    });
  },
);

// Tool — phase de la Lune
server.registerTool(
  "get_moon_phase",
  {
    title: "Moon phase and distance",
    description: "Moon phase (name, illumination, description) and Earth-Moon distance in km at a given instant, with the next perigee and apogee.",
    inputSchema: {
      datetime: z.string().describe("ISO 8601 instant with a time zone (Z or ±HH:MM), e.g. \"2026-07-18T14:00:00Z\". A bare date means 00:00 UTC."),
    },
    annotations: READ_ONLY,
  },
  async ({ datetime }) => {
    const jd = dateToJd(parseUtc(datetime));
    const mp = moonPhase(jd);
    const dist = computeMoonDistance(jd);
    const apsis = (a: { jd: number; km: number } | null) =>
      a && { dateUTC: jdToDate(a.jd).toISOString(), km: Math.round(a.km) };
    return jsonResult({
      datetimeUTC: parseUtc(datetime).toISOString(),
      jd,
      moteur: getEngineAt(jd),
      phase: mp.phase,
      emoji: mp.emoji,
      illuminationPourcent: percent(mp.illumination),
      description: mp.description,
      // MCP-MOON-DISTANCE-V1 : null hors 1850-2150, jamais de valeur approchée.
      distanceTerreLune: dist && {
        km: Math.round(dist.km),
        ecartMoyenneKm: Math.round(dist.km - MOON_MEAN_KM),
        tendance: dist.radialSpeed < 0 ? "s'approche" : "s'éloigne",
        prochainPerigee: apsis(dist.nextPerigee),
        prochainApogee: apsis(dist.nextApogee),
        note: "Distance géométrique de centre à centre ; moyenne = 384 400 km.",
      },
    });
  },
);

// Tool — le ciel « maintenant » (transits du moment), pour un lieu
server.registerTool(
  "get_current_sky",
  {
    title: "Current sky",
    description: "The sky right now for a place: planet positions with houses, Ascendant, Midheaven, 12 house cusps, aspects, retrograde planets and Moon phase.",
    inputSchema: {
      latitude: z.number().min(-90).max(90).describe("Latitude in decimal degrees (north is positive)."),
      longitude: z.number().min(-180).max(180).describe("Longitude in decimal degrees (east is positive)."),
    },
    annotations: READ_ONLY,
  },
  async ({ latitude, longitude }) => {
    const chart = computeCurrentSky(latitude, longitude);
    return jsonResult({
      instant: new Date().toISOString(),
      jd: chart.JD,
      moteur: engineLabel(chart.JD),
      ascendant: anglePosition(chart.houses.asc),
      milieuDuCiel: anglePosition(chart.houses.mc),
      cuspides: (chart.houses.cusps ?? []).map((c: number, i: number) => ({ maison: i + 1, ...zodiacPosition(c) })),
      retrogrades: chart.retrogrades,
      phaseLunaire: { phase: chart.moonPhase.phase, illuminationPourcent: percent(chart.moonPhase.illumination) },
      corps: formatPlanets(chart.planets),
      aspects: chartAspects(chart.aspects),
    });
  },
);

// Tool — aspects majeurs+mineurs à un instant (grille natale sur le ciel)
server.registerTool(
  "get_aspects",
  {
    title: "Aspects at an instant",
    description: "Major and minor aspects between the planets at a given instant, with their orbs. Use it for the sky itself; for a birth chart, use get_natal_chart.",
    inputSchema: {
      datetime: z.string().describe("ISO 8601 instant with a time zone (Z or ±HH:MM), e.g. \"2026-07-18T14:00:00Z\". A bare date means 00:00 UTC."),
    },
    annotations: READ_ONLY,
  },
  async ({ datetime }) => {
    const jd = dateToJd(parseUtc(datetime));
    return jsonResult({
      datetimeUTC: parseUtc(datetime).toISOString(),
      jd,
      moteur: getEngineAt(jd),
      aspects: chartAspects(calculateAspects(allPositions(jd))),
    });
  },
);

// ────────────────────────────────────────────────────────────
// GROUPE 2 — Thème natal & dérivés d'une naissance
// ────────────────────────────────────────────────────────────

// Tool — thème natal complet (avec choix zodiaque + système de maisons)
server.registerTool(
  "get_natal_chart",
  {
    title: "Birth chart",
    description: "Full birth chart from a local date and time, time zone and coordinates: planets in signs and houses, 12 house cusps, Ascendant and Midheaven, aspects between planets and to the angles, Moon phase, Hermetic Lots and Egyptian terms.",
    inputSchema: {
      ...BIRTH_SHAPE,
      zodiac: z.enum(["tropical", "sidereal"]).optional()
        .describe("Zodiac: \"tropical\" (default, Western) or \"sidereal\" (Lahiri ayanamsa)."),
      houseSystem: z.enum(["placidus", "equal", "whole_sign", "koch", "porphyry", "regiomontanus", "campanus"]).optional()
        .describe("House system (default \"placidus\"). The systemeMaisons field of the result gives the one actually used."),
    },
    annotations: READ_ONLY,
  },
  async ({ date, time, timezone, latitude, longitude, zodiac, houseSystem }) => {
    const conv = birthToUtc({ date, time, timezone, longitude });
    const { jdUT, utcISO, offsetMinutes } = conv;
    const opts: {
      zodiac?: "tropical" | "sidereal";
      houseSystem?: "placidus" | "equal" | "whole_sign" | "koch" | "porphyry" | "regiomontanus" | "campanus";
    } = {};
    if (zodiac) opts.zodiac = zodiac;
    if (houseSystem) opts.houseSystem = houseSystem;
    const chart = computeChartFromJD(jdUT, latitude, longitude, opts);
    return jsonResult({
      naissance: birthEcho({ date, time, timezone, latitude, longitude }, conv),
      utcISO,
      offsetMinutes,
      jd: jdUT,
      moteur: engineLabel(jdUT),
      // MCP-WHEEL-PARITY-V1 : même contenu que la roue 3D du thème (cuspides, termes).
      ascendant: {
        longitude: Number(chart.houses.asc?.toFixed(4)), signe: signOf(chart.houses.asc ?? 0),
        terme: egyptianTermOf(chart.houses.asc ?? 0).maitre,
      },
      milieuDuCiel: {
        longitude: Number(chart.houses.mc?.toFixed(4)), signe: signOf(chart.houses.mc ?? 0),
        terme: egyptianTermOf(chart.houses.mc ?? 0).maitre,
      },
      cuspides: (chart.houses.cusps ?? []).map((c: number, i: number) => ({
        maison: i + 1,
        longitude: Number(n360(c).toFixed(4)),
        signe: signOf(c),
        degreDansSigne: Number((n360(c) % 30).toFixed(4)),
      })),
      // systemeMaisons = ce qui a RÉELLEMENT été calculé (chart.houses.system).
      // Diffère du demandé quand un système swiss-only (koch/regiomontanus/
      // campanus) retombe sur Placidus en mode AstraCore — honnêteté explicite.
      systemeMaisons: chart.houses.system,
      systemeMaisonsDemande: chart.houseSystem,
      zodiaque: chart.zodiac,
      ayanamsa: chart.ayanamsa,
      phaseLunaire: { phase: chart.moonPhase.phase, illuminationPourcent: percent(chart.moonPhase.illumination) },
      retrogrades: chart.retrogrades,
      corps: formatPlanets(chart.planets).map((p) => ({ ...p, terme: egyptianTermOf(p.longitude).maitre })),
      aspects: chartAspects(chart.aspects),
      aspectsAngles: crossAspects(chart.planets, {
        ...(Number.isFinite(chart.houses.asc) ? { ascendant: { longitude: chart.houses.asc } } : {}),
        ...(Number.isFinite(chart.houses.mc) ? { milieuDuCiel: { longitude: chart.houses.mc } } : {}),
      }).map((a) => ({ planete: a.a, aspect: a.typeFr, symbole: a.symbol, angle: a.b, orbe: a.orb, moinsDe1Degre: a.exact })),
      lotsHermetiques: chart.lots,
      noteTermes: "terme = planète maîtresse du terme égyptien (bornes de Ptolémée / Vettius Valens).",
    });
  },
);

// Tool — transits du moment croisés au thème natal
server.registerTool(
  "get_transits",
  {
    title: "Transits to a birth chart",
    description: "Aspects between the planets at one instant (now by default) and the natal planets, Ascendant and Midheaven, sorted by orb. For the dates of transits over a period, use get_transit_dates.",
    inputSchema: {
      ...BIRTH_SHAPE,
      datetime: z.string().optional()
        .describe("Instant of the transits, ISO 8601 with a time zone. Omit it for the current moment."),
      maxOrb: MAX_ORB,
    },
    annotations: READ_ONLY,
  },
  async ({ date, time, timezone, latitude, longitude, datetime, maxOrb }) => {
    const conv = birthToUtc({ date, time, timezone, longitude });
    const natalJd = conv.jdUT;
    const natalChart = computeChartFromJD(natalJd, latitude, longitude);
    const natal = natalChart.planets;
    const transitDate = datetime !== undefined ? parseUtc(datetime) : new Date(); // "" = erreur, pas « maintenant »
    const transitJd = dateToJd(transitDate);
    const transit = allPositions(transitJd);
    // MCP-WHEEL-PARITY-V1 : l'Ascendant et le Milieu du Ciel natals sont des
    // cibles de transit comme les planètes (même table d'aspects, mêmes orbes).
    const angles: Record<string, { longitude: number }> = {};
    if (Number.isFinite(natalChart.houses.asc)) angles.ascendant = { longitude: natalChart.houses.asc };
    if (Number.isFinite(natalChart.houses.mc)) angles.milieuDuCiel = { longitude: natalChart.houses.mc };
    const aspects = [...crossAspects(transit, natal), ...crossAspects(transit, angles)]
      .filter((a) => a.orb <= (maxOrb ?? Infinity))
      .sort((x, y) => x.orb - y.orb);
    return jsonResult({
      naissance: birthEcho({ date, time, timezone, latitude, longitude }, conv, false),
      instantTransit: transitDate.toISOString(),
      moteur: engineLabel(natalJd, transitJd),
      nbAspects: aspects.length,
      aspects: aspects.map((a) => ({
        planeteTransit: a.a, aspect: a.typeFr, symbole: a.symbol,
        planeteNatale: a.b, orbe: a.orb, moinsDe1Degre: a.exact,
      })),
    });
  },
);

// Tool — MCP-TRANSIT-DATES-V1 : dates exactes des transits sur une période
server.registerTool(
  "get_transit_dates",
  {
    title: "Transit dates over a period",
    description: "Dates of the transits to a birth chart over a period. For each major aspect: the window within 1°, the exact instants (several if the planet is retrograde), or the closest moment if it is never exact. Use it for the coming months or a year.",
    inputSchema: {
      ...BIRTH_SHAPE,
      start: z.string().describe("Start of the period, ISO 8601, e.g. \"2027-01-01\"."),
      end: z.string().describe(`End of the period, ISO 8601. Maximum ${MAX_CONTACT_YEARS} years, or ${MAX_MOON_CONTACT_DAYS} days if the Moon is included.`),
      bodies: z.array(BODY_ENUM).min(1).max(BODY_ENUM.options.length).optional()
        .describe("Transiting planets (default: Jupiter, Saturn, Uranus, Neptune and Pluto)."),
      natalPoints: z.array(NATAL_POINT_ENUM).min(1).max(NATAL_POINT_ENUM.options.length).optional()
        .describe("Natal points (default: the ten planets, the Ascendant and the Midheaven). If the birth time is unknown, leave out ascendant and milieuDuCiel."),
    },
    annotations: READ_ONLY,
  },
  async ({ date, time, timezone, latitude, longitude, start, end, bodies, natalPoints }) => {
    const conv = birthToUtc({ date, time, timezone, longitude });
    const j0 = dateToJd(parseUtc(start));
    const j1 = dateToJd(parseUtc(end));
    const transiting = [...new Set(bodies ?? SLOW_BODIES)];
    assertScanRange(j0, j1, MAX_CONTACT_YEARS, "les dates de transits");
    if (transiting.includes("moon") && j1 - j0 > MAX_MOON_CONTACT_DAYS) {
      throw new Error(`Plage trop longue pour la Lune : ${MAX_MOON_CONTACT_DAYS} jours maximum. Réduis la période ou retire "moon" de bodies.`);
    }
    const chart = computeChartFromJD(conv.jdUT, latitude, longitude);
    const points: Record<string, number> = {};
    for (const p of natalPoints ?? NATAL_POINT_ENUM.options) {
      const lon = p === "ascendant" ? chart.houses.asc : p === "milieuDuCiel" ? chart.houses.mc : chart.planets[p]?.longitude;
      if (lon !== undefined && Number.isFinite(lon)) points[p] = lon;
    }
    const iso = (jd: number) => jdToDate(jd).toISOString();
    const found: Array<{ body: string; c: TransitContact }> = [];
    // Un corps à la fois : les autres demandes passent entre deux calculs.
    for (const body of transiting) {
      for (const c of findTransitContacts(body, points, j0, j1)) found.push({ body, c });
    }
    const when = (c: TransitContact) => c.exact[0] ?? c.closest?.jd ?? c.from ?? j0;
    found.sort((x, y) => when(x.c) - when(y.c));
    return jsonResult({
      naissance: birthEcho({ date, time, timezone, latitude, longitude }, conv),
      periode: { start: iso(j0), end: iso(j1) },
      moteur: engineLabel(conv.jdUT, j0, j1),
      pointsNatals: Object.entries(points).map(([point, lon]) => ({ point, ...zodiacPosition(lon) })),
      nbPassages: found.length,
      passages: found.map(({ body, c }) => ({
        planeteTransit: body, aspect: c.typeFr, symbole: c.symbol, planeteNatale: c.point,
        du: c.from === null ? null : iso(c.from),
        au: c.to === null ? null : iso(c.to),
        exactUTC: c.exact.map(iso),
        ...(c.closest ? { auPlusPres: { dateUTC: iso(c.closest.jd), orbe: Number(c.closest.orb.toFixed(2)) } } : {}),
        ...(c.outside ? { contactHorsPeriode: c.outside } : {}),
      })),
      note: "du/au = fenêtre à moins de 1° de l'aspect exact ; null = elle déborde de la période demandée. " +
        "exactUTC vide = pas de contact exact dans la période : voir auPlusPres, ou contactHorsPeriode (avant, apres) " +
        "quand le passage au plus près tombe hors de la période ; élargis-la pour avoir sa date.",
    });
  },
);

// Tool — synastrie (deux thèmes)
server.registerTool(
  "get_synastry",
  {
    title: "Synastry between two people",
    description: "Compares two birth charts: positions and signs of both people, aspects between their planets, and aspects to each other's Ascendant and Midheaven, sorted by orb.",
    inputSchema: {
      personA: z.object(BIRTH_SHAPE).describe("Birth data of person A."),
      personB: z.object(BIRTH_SHAPE).describe("Birth data of person B."),
      maxOrb: MAX_ORB,
    },
    annotations: READ_ONLY,
  },
  async ({ personA, personB, maxOrb }) => {
    const convA = birthToUtc(personA), convB = birthToUtc(personB);
    const jdA = convA.jdUT, jdB = convB.jdUT;
    const ajustementsHeure = {
      ...(convA.ajustement ? { personA: convA.ajustement } : {}),
      ...(convB.ajustement ? { personB: convB.ajustement } : {}),
    };
    const chartA = computeChartFromJD(jdA, personA.latitude, personA.longitude);
    const chartB = computeChartFromJD(jdB, personB.latitude, personB.longitude);
    const a = chartA.planets, b = chartB.planets;
    const aspects = crossAspects(a, b);
    // MCP-SYNASTRY-ANGLES-V1 : à part, car sans heure de naissance sûre ils ne valent rien.
    const anglesOf = (c: typeof chartA): Record<string, { longitude: number }> => ({
      ...(Number.isFinite(c.houses.asc) ? { ascendant: { longitude: c.houses.asc } } : {}),
      ...(Number.isFinite(c.houses.mc) ? { milieuDuCiel: { longitude: c.houses.mc } } : {}),
    });
    const angA = anglesOf(chartA), angB = anglesOf(chartB);
    const aspectsAngles = [...crossAspects(a, angB), ...crossAspects(angA, b), ...crossAspects(angA, angB)]
      .sort((x, y) => x.orb - y.orb);
    const within = (x: { orb: number }) => x.orb <= (maxOrb ?? Infinity);
    const row = (x: (typeof aspects)[number]) => ({
      planeteA: x.a, aspect: x.typeFr, symbole: x.symbol, tonalite: x.tone,
      planeteB: x.b, orbe: x.orb, moinsDe1Degre: x.exact,
    });
    const person = (c: typeof chartA) => ({
      corps: formatPlanets(c.planets).map(({ corps, signe, degreDansSigne, maison }) => ({ corps, signe, degreDansSigne, maison })),
      ascendant: zodiacPosition(c.houses.asc),
      milieuDuCiel: zodiacPosition(c.houses.mc),
    });
    return jsonResult({
      moteur: engineLabel(jdA, jdB),
      ...(Object.keys(ajustementsHeure).length ? { ajustementsHeure } : {}),
      personA: person(chartA),
      personB: person(chartB),
      resume: toneSummary(aspects),
      aspects: aspects.filter(within).map(row),
      aspectsAngles: aspectsAngles.filter(within).map(row),
      note: "planeteA est toujours un point de personA et planeteB un point de personB, angles compris. " +
        "resume et aspects ne portent que sur les planètes ; resume compte tous les aspects, même avec maxOrb. aspectsAngles dépend des heures de naissance ; " +
        "une opposition à l'ascendant est une conjonction au Descendant, le point du couple.",
    });
  },
);

// Tool — thème composite (mi-points de deux thèmes)
server.registerTool(
  "get_composite_chart",
  {
    title: "Composite chart",
    description: "Midpoint composite chart of two people: the midpoint between the two birth charts for each planet, the Ascendant and the Midheaven, with the aspects between them. No houses.",
    inputSchema: {
      personA: z.object(BIRTH_SHAPE).describe("Birth data of person A."),
      personB: z.object(BIRTH_SHAPE).describe("Birth data of person B."),
    },
    annotations: READ_ONLY,
  },
  async ({ personA, personB }) => {
    const convA = birthToUtc(personA), convB = birthToUtc(personB);
    const jdA = convA.jdUT, jdB = convB.jdUT;
    const ajustementsHeure = {
      ...(convA.ajustement ? { personA: convA.ajustement } : {}),
      ...(convB.ajustement ? { personB: convB.ajustement } : {}),
    };
    const chartA = computeChartFromJD(jdA, personA.latitude, personA.longitude);
    const chartB = computeChartFromJD(jdB, personB.latitude, personB.longitude);
    const bodies = compositePositions(chartA.planets, chartB.planets);
    const { asc, mc } = compositeAngles(chartA.houses, chartB.houses);
    const points = Object.fromEntries(bodies.map((c) => [c.corps, { longitude: c.longitude }]));
    const angles = { ascendant: { longitude: asc }, milieuDuCiel: { longitude: mc } };
    const row = (x: ReturnType<typeof crossAspects>[number]) => ({
      pointA: x.a, aspect: x.typeFr, symbole: x.symbol, pointB: x.b, orbe: x.orb, moinsDe1Degre: x.exact,
    });
    return jsonResult({
      moteur: engineLabel(jdA, jdB),
      ...(Object.keys(ajustementsHeure).length ? { ajustementsHeure } : {}),
      ascendant: zodiacPosition(asc),
      milieuDuCiel: zodiacPosition(mc),
      corpsComposite: bodies.map((c) => ({ corps: c.corps, ...zodiacPosition(c.longitude) })),
      aspects: innerAspects(points).map(row),
      aspectsAngles: crossAspects(points, angles).map(row),
      note: "Composite par mi-points, angles compris ; ascendant, milieuDuCiel et aspectsAngles dépendent des heures de naissance.",
    });
  },
);

// Tool — progressions secondaires (« un jour = un an »)
server.registerTool(
  "get_secondary_progressions",
  {
    title: "Secondary progressions",
    description: "Secondary progressed positions at a target date (one day after birth stands for one year of life).",
    inputSchema: {
      ...BIRTH_SHAPE,
      targetDate: z.string().describe("Date to progress the chart to, YYYY-MM-DD."),
    },
    annotations: READ_ONLY,
  },
  async ({ date, time, timezone, latitude, longitude, targetDate }) => {
    const conv = birthToUtc({ date, time, timezone, longitude });
    const natalJd = conv.jdUT;
    const targetJd = targetDateToJd(targetDate);
    const ageYears = (targetJd - natalJd) / JULIAN_YEAR;
    // Un jour après la naissance représente une année : on avance le JD natal
    // d'autant de JOURS que d'années écoulées.
    const progressedJd = natalJd + ageYears;
    const prog = allPositions(progressedJd);
    return jsonResult({
      naissance: birthEcho({ date, time, timezone, latitude, longitude }, conv),
      dateCible: targetDate,
      ageAnnees: Number(ageYears.toFixed(2)),
      jdProgresse: progressedJd,
      moteur: engineLabel(progressedJd),
      note: "Positions progressées (jour = an). Les maisons progressées ne sont pas incluses (méthode variable selon l'école).",
      corpsProgresses: formatPlanets(prog),
    });
  },
);

// Tool — arc solaire : points natals dirigés + contacts dirigé→natal
server.registerTool(
  "get_solar_arc",
  {
    title: "Solar arc directions",
    description: "Solar arc directions at a target date: the arc, the directed planets, Ascendant and Midheaven, and their contacts within 1° of the natal points.",
    inputSchema: {
      ...BIRTH_SHAPE,
      targetDate: z.string().describe("Date to direct the chart to, YYYY-MM-DD."),
    },
    annotations: READ_ONLY,
  },
  async ({ date, time, timezone, latitude, longitude, targetDate }) => {
    const conv = birthToUtc({ date, time, timezone, longitude });
    const natalJd = conv.jdUT;
    const targetJd = targetDateToJd(targetDate);
    const sa = solarArcAt(natalJd, targetJd);
    if (!sa) throw new Error("Longitude du Soleil indisponible.");
    const chart = computeChartFromJD(natalJd, latitude, longitude);
    const natal: Record<string, { longitude: number }> = {};
    for (const [k, p] of Object.entries(chart.planets as Record<string, { longitude: number }>)) {
      natal[k] = { longitude: p.longitude };
    }
    if (Number.isFinite(chart.houses.asc)) natal.ascendant = { longitude: chart.houses.asc };
    if (Number.isFinite(chart.houses.mc)) natal.milieuDuCiel = { longitude: chart.houses.mc };
    const directed: Record<string, { longitude: number }> = {};
    for (const [k, p] of Object.entries(natal)) directed[k] = { longitude: n360(p.longitude + sa.arc) };
    const contacts = crossAspects(directed, natal).filter((a) => a.orb <= 1);
    return jsonResult({
      naissance: birthEcho({ date, time, timezone, latitude, longitude }, conv),
      dateCible: targetDate,
      ageAnnees: Number(sa.ageYears.toFixed(2)),
      arcSolaire: Number(sa.arc.toFixed(4)),
      moteur: engineLabel(natalJd, natalJd + sa.ageYears),
      pointsDiriges: Object.entries(directed).map(([k, p]) => ({
        point: k,
        longitude: Number(p.longitude.toFixed(4)),
        signe: signOf(p.longitude),
        degreDansSigne: Number((p.longitude % 30).toFixed(4)),
      })),
      contacts: contacts.map((a) => ({
        pointDirige: a.a, aspect: a.typeFr, symbole: a.symbol,
        pointNatal: a.b, orbe: a.orb,
      })),
    });
  },
);

// Tool — retour solaire
server.registerTool(
  "get_solar_return",
  {
    title: "Solar return",
    description: "Solar return of a given year: the exact instant the Sun comes back to its natal longitude, and the chart for that instant.",
    inputSchema: {
      ...BIRTH_SHAPE,
      year: z.number().int().describe("Year of the solar return, e.g. 2026."),
      returnLatitude: z.number().min(-90).max(90).optional().describe("Latitude of the place at the time of the return (default: birth place)."),
      returnLongitude: z.number().min(-180).max(180).optional().describe("Longitude of the place at the time of the return (default: birth place)."),
    },
    annotations: READ_ONLY,
  },
  async ({ date, time, timezone, latitude, longitude, year, returnLatitude, returnLongitude }) => {
    const conv = birthToUtc({ date, time, timezone, longitude });
    const natalJd = conv.jdUT;
    const natalSun = bodyLongitude("sun", natalJd);
    if (natalSun == null) throw new Error("Soleil natal introuvable (moteur).");
    const natalYear = Number(date.slice(0, 4));
    const approx = natalJd + (year - natalYear) * JULIAN_YEAR;
    const returnJd = findLongitudeReturn("sun", natalSun, approx - 5, approx + 5, 0.5);
    if (returnJd == null) throw new Error(`Retour solaire ${year} introuvable dans la fenêtre calculée.`);
    const lat = returnLatitude ?? latitude;
    const lng = returnLongitude ?? longitude;
    const chart = computeChartFromJD(returnJd, lat, lng);
    return jsonResult({
      naissance: birthEcho({ date, time, timezone, latitude, longitude }, conv, false),
      annee: year,
      lieuRetour: { latitude: lat, longitude: lng },
      instantRetourUTC: jdToDate(returnJd).toISOString(),
      jd: returnJd,
      moteur: engineLabel(natalJd, returnJd),
      ascendant: { longitude: Number(chart.houses.asc?.toFixed(4)), signe: signOf(chart.houses.asc ?? 0) },
      milieuDuCiel: { longitude: Number(chart.houses.mc?.toFixed(4)), signe: signOf(chart.houses.mc ?? 0) },
      corps: formatPlanets(chart.planets),
      aspects: chartAspects(chart.aspects),
    });
  },
);

// Tool — retour lunaire
server.registerTool(
  "get_lunar_return",
  {
    title: "Lunar return",
    description: "Next lunar return after a reference date: the instant the Moon comes back to its natal longitude (about every 27.3 days), and the chart for that instant.",
    inputSchema: {
      ...BIRTH_SHAPE,
      after: z.string().optional().describe("Find the first return after this instant, ISO 8601 with a time zone. Omit it for the current moment."),
    },
    annotations: READ_ONLY,
  },
  async ({ date, time, timezone, latitude, longitude, after }) => {
    const conv = birthToUtc({ date, time, timezone, longitude });
    const natalJd = conv.jdUT;
    const natalMoon = bodyLongitude("moon", natalJd);
    if (natalMoon == null) throw new Error("Lune natale introuvable (moteur).");
    const fromJd = dateToJd(after !== undefined ? parseUtc(after) : new Date()); // "" = erreur, pas « maintenant »
    const returnJd = findLongitudeReturn("moon", natalMoon, fromJd, fromJd + 30, 0.25);
    if (returnJd == null) throw new Error("Retour lunaire introuvable dans les 30 jours.");
    const chart = computeChartFromJD(returnJd, latitude, longitude);
    return jsonResult({
      naissance: birthEcho({ date, time, timezone, latitude, longitude }, conv, false),
      apres: jdToDate(fromJd).toISOString(),
      instantRetourUTC: jdToDate(returnJd).toISOString(),
      jd: returnJd,
      moteur: engineLabel(natalJd, returnJd),
      ascendant: { longitude: Number(chart.houses.asc?.toFixed(4)), signe: signOf(chart.houses.asc ?? 0) },
      milieuDuCiel: { longitude: Number(chart.houses.mc?.toFixed(4)), signe: signOf(chart.houses.mc ?? 0) },
      corps: formatPlanets(chart.planets),
    });
  },
);

// ────────────────────────────────────────────────────────────
// GROUPE 3 — Événements célestes sur une période
// ────────────────────────────────────────────────────────────

// Tool — ingrès (changements de signe) d'un corps sur une plage
server.registerTool(
  "get_ingresses",
  {
    title: "Sign changes of a planet",
    description: "Dates when the Sun, the Moon or a planet changes sign over a period, including retrograde re-entries.",
    inputSchema: {
      body: BODY_ENUM.describe("Body to follow."),
      start: z.string().describe("Start of the period, ISO 8601, e.g. \"2026-01-01T00:00:00Z\"."),
      end: z.string().describe(`End of the period, ISO 8601. Maximum ${MAX_INGRESS_YEARS} years (${MAX_MOON_INGRESS_YEARS} years for the Moon).`),
    },
    annotations: READ_ONLY,
  },
  async ({ body, start, end }) => {
    const j0 = dateToJd(parseUtc(start));
    const j1 = dateToJd(parseUtc(end));
    if (body === "moon") assertScanRange(j0, j1, MAX_MOON_INGRESS_YEARS, "les ingrès de la Lune");
    else assertScanRange(j0, j1, MAX_INGRESS_YEARS, "les ingrès");
    const events = findIngresses(body, j0, j1, INGRESS_STEP_DAYS);
    return jsonResult({
      corps: body,
      plage: { start: parseUtc(start).toISOString(), end: parseUtc(end).toISOString() },
      moteur: engineLabel(j0, j1),
      nbIngres: events.length,
      ingres: events.map((e) => ({
        dateUTC: jdToDate(e.jd).toISOString(),
        deSigne: SIGNS_FR[e.deSigneIdx] ?? null,
        versSigne: SIGNS_FR[e.versSigneIdx] ?? null,
      })),
    });
  },
);

// Tool — fenêtres/stations de rétrogradation d'un corps sur une plage
server.registerTool(
  "get_retrograde_windows",
  {
    title: "Retrograde stations",
    description: "Dates when a planet turns retrograde or direct over a period.",
    inputSchema: {
      body: RETRO_BODY_ENUM.describe("Planet to follow (Mercury to Pluto)."),
      start: z.string().describe("Start of the period, ISO 8601."),
      end: z.string().describe(`End of the period, ISO 8601. Maximum ${MAX_STATION_YEARS} years.`),
    },
    annotations: READ_ONLY,
  },
  async ({ body, start, end }) => {
    const j0 = dateToJd(parseUtc(start));
    const j1 = dateToJd(parseUtc(end));
    assertScanRange(j0, j1, MAX_STATION_YEARS, "les stations");
    const stations = findRetrogradeStations(body, j0, j1, STATION_STEP_DAYS);
    return jsonResult({
      corps: body,
      plage: { start: parseUtc(start).toISOString(), end: parseUtc(end).toISOString() },
      moteur: engineLabel(j0, j1),
      nbStations: stations.length,
      stations: stations.map((s) => ({
        dateUTC: jdToDate(s.jd).toISOString(),
        station: s.station === "retrograde" ? "rétrograde" : "directe",
      })),
    });
  },
);

// Tool — détail d'une éclipse (magnitude, saros) à une date d'éclipse connue
server.registerTool(
  "get_eclipse_details",
  {
    title: "Eclipse details",
    description: "Details of an eclipse whose date is known: magnitude, obscuration, type, Saros series and zodiac position. Does not say where it is visible. To find the date of an eclipse, use get_next_eclipse.",
    inputSchema: {
      datetime: z.string().describe("Instant within 24 hours of the eclipse maximum, ISO 8601, e.g. \"2026-08-12T17:46:00Z\"."),
      kind: z.enum(["solar", "lunar"]).describe("Kind of eclipse."),
    },
    annotations: READ_ONLY,
  },
  async ({ datetime, kind }) => {
    const jd = dateToJd(parseUtc(datetime));
    const details = kind === "solar"
      ? computeSolarEclipseDetails(jd)
      : computeLunarEclipseDetails(jd);
    return jsonResult({
      datetimeUTC: parseUtc(datetime).toISOString(),
      jd,
      moteur: getEngineAt(jd),
      type: kind,
      details,
      ...(details?.jdMaximum != null ? {
        maximumUTC: jdToDate(details.jdMaximum).toISOString(),
        position: eclipsePosition(kind, details.jdMaximum),
      } : {}),
      note: details == null
        ? "Aucune éclipse dont le maximum tombe à moins de 24 h de cet instant (ou hors 1850-2150 sans l'addon swisseph)."
        : undefined,
    });
  },
);

// Tool — prochaine (ou précédente) éclipse à partir d'une date
server.registerTool(
  "get_next_eclipse",
  {
    title: "Next or previous eclipse",
    description: "Finds the next or previous solar or lunar eclipse from a date: instant of maximum, type, zodiac position and contact times.",
    inputSchema: {
      from: z.string().describe("Search from this instant, ISO 8601, e.g. \"2026-01-01T00:00:00Z\"."),
      kind: z.enum(["solar", "lunar"]).describe("Kind of eclipse."),
      backward: z.boolean().optional().describe("true to search for the previous eclipse (default false)."),
    },
    annotations: READ_ONLY,
  },
  async ({ from, kind, backward }) => {
    const jd = dateToJd(parseUtc(from));
    const back = backward ?? false;
    const ecl = kind === "solar"
      ? findNextSolarEclipse(jd, back)
      : findNextLunarEclipse(jd, back);
    return jsonResult({
      depuis: parseUtc(from).toISOString(),
      sens: back ? "précédente" : "prochaine",
      type: kind,
      moteur: getEngineAt(jd) === "de440" && ecl ? getEngineAt(ecl.jdMaximum) : getEngineAt(jd),
      eclipse: ecl == null ? null : {
        kind: ecl.kind,
        jdMaximum: ecl.jdMaximum,
        maximumUTC: jdToDate(ecl.jdMaximum).toISOString(),
        // Contacts en dates ISO (début et fin, null si la phase n'a pas lieu).
        contactsUTC: Object.fromEntries(Object.entries(ecl)
          .filter(([k]) => /(begin|end)$/i.test(k))
          .map(([k, v]) => [k, typeof v === "number" ? jdToDate(v).toISOString() : null])),
        position: eclipsePosition(kind, ecl.jdMaximum),
      },
      note: ecl == null
        ? "Recherche indisponible : hors 1850-2150 sans l'addon swisseph."
        : undefined,
    });
  },
);

// ────────────────────────────────────────────────────────────
// GROUPE 4 — Astrocartographie, numérologie, autorité, diagnostic
// ────────────────────────────────────────────────────────────

// Tool — astrocartographie : lignes planétaires + parans à un instant
server.registerTool(
  "get_astrocartography",
  {
    title: "Astrocartography",
    description: "Astrocartography at an instant: Midheaven and Imum Coeli meridians of each planet, and parans (line crossings). Pass bodies to also get the coordinates of their rising (Ascendant) and setting (Descendant) lines.",
    inputSchema: {
      datetime: z.string().describe("ISO 8601 instant with a time zone (Z or ±HH:MM), e.g. \"2026-07-18T14:00:00Z\". A bare date means 00:00 UTC."),
      bodies: z.array(BODY_ENUM).min(1).max(BODY_ENUM.options.length).optional()
        .describe("Planets whose rising and setting lines are returned as points (default: none, to keep the result short)."),
    },
    annotations: READ_ONLY,
  },
  async ({ datetime, bodies }) => {
    const detailed = new Set<string>(bodies ?? []);
    const curve = (pts: Array<{ lat: number; lng: number }>) =>
      pts.map((g) => [Number(g.lat.toFixed(2)), Number(g.lng.toFixed(2))]);
    const jd = dateToJd(parseUtc(datetime));
    const acg = computeAstrocartography(jd);
    return jsonResult({
      datetimeUTC: parseUtc(datetime).toISOString(),
      jd,
      moteur: getEngineAt(jd),
      lignes: acg.lines.map((l) => ({
        corps: l.key,
        meridienMC: Number(l.mcLng?.toFixed(4)),
        meridienIC: Number(l.icLng?.toFixed(4)),
        ...(detailed.has(l.key) ? { courbeLever: curve(l.asc), courbeCoucher: curve(l.dsc) } : {}),
      })),
      ...(detailed.size ? { noteCourbes: "courbeLever (Ascendant) et courbeCoucher (Descendant) : points [latitude, longitude] du nord au sud." } : {}),
      parans: acg.parans.map((p) => ({
        corpsA: p.aKey, angleA: p.aAngle,
        corpsB: p.bKey, angleB: p.bAngle,
        latitude: Number(p.lat.toFixed(3)),
        longitude: Number(p.lng.toFixed(3)),
      })),
    });
  },
);

// Tool — numérologie chemin de vie (fait déterministe, pas une lecture LLM)
server.registerTool(
  "get_life_path",
  {
    title: "Life path number",
    description: "Life path number (Pythagorean numerology) from a date of birth, with the intermediate total and whether it is a master number.",
    inputSchema: {
      date: z.string().describe("Date of birth, YYYY-MM-DD."),
    },
    annotations: READ_ONLY,
  },
  async ({ date }) => {
    if (!isCalendarDate(date)) throw new Error(`date invalide : "${date}" (attendu YYYY-MM-DD, jour existant)`);
    const [annee, mois, jour] = date.split("-").map((n) => 1 + ((Number(n) - 1) % 9)) as [number, number, number];
    const cheminDeVie = computeLifePath(date);
    return jsonResult({
      date,
      cheminDeVie,
      detail: { jour, mois, annee, total: jour + mois + annee },
      nombreMaitre: [11, 22, 33].includes(cheminDeVie),
      note: "Jour, mois et année réduits chacun à un chiffre, puis additionnés ; un total de 11 ou 22 n'est pas réduit.",
    });
  },
);

// Tool — diagnostic du moteur (transparence sur la précision réelle)
server.registerTool(
  "get_engine_diagnostic",
  {
    title: "Engine diagnostic",
    description: "Which calculation engine is active (JPL DE440, Swiss Ephemeris or the AstraCore fallback) and why. Use it to check the precision of the results.",
    inputSchema: {},
    annotations: READ_ONLY,
  },
  async () => {
    return jsonResult({ moteur: getActiveEngine(), diagnostic: getEngineDiagnostic() });
  },
);

// Tool — validation d'exactitude contre JPL Horizons (NASA)
//
// C'est l'angle « autorité prouvée » : on ne se contente pas de calculer, on
// PROUVE que nos positions matchent la référence mondiale (JPL Horizons).
const HORIZONS_CMD: Record<string, string> = {
  sun: "10", moon: "301", mercury: "199", venus: "299", mars: "4",
  jupiter: "5", saturn: "6", uranus: "7", neptune: "8", pluto: "9",
};

/** Écart angulaire signé en secondes d'arc, ramené dans [-180°, 180°]. */
function arcsecDelta(a: number, b: number): number {
  let d = a - b;
  d = ((d + 180) % 360 + 360) % 360 - 180;
  return d * 3600;
}

server.registerTool(
  "validate_against_horizons",
  {
    title: "Check against NASA JPL Horizons",
    description: "Compares the computed planet positions with the NASA JPL Horizons service at the same instant and gives the differences in arcseconds. The statut field says whether every planet could be checked. Sends the instant and the planet names to JPL Horizons, no birth data.",
    inputSchema: {
      datetime: z.string().describe("ISO 8601 instant with a time zone (Z or ±HH:MM), e.g. \"2026-07-18T14:00:00Z\". A bare date means 00:00 UTC."),
      bodies: z.array(BODY_ENUM).min(1).max(BODY_ENUM.options.length).optional()
        .describe("Planets to check (default: all ten)."),
    },
    annotations: { ...READ_ONLY, openWorldHint: true },
  },
  async ({ datetime, bodies }) => {
    const jd = dateToJd(parseUtc(datetime));
    const ours = allPositions(jd);
    const keys = bodies ? [...new Set(bodies)] : Object.keys(HORIZONS_CMD);
    const rows = await Promise.all(
      keys.map(async (k) => {
        try {
          const ref = await horizonsLongitude(HORIZONS_CMD[k]!, jd);
          const mine = ours[k]?.longitude;
          if (mine == null) return { corps: k, erreur: "absent de notre moteur" };
          const ecart = arcsecDelta(mine, ref);
          return {
            corps: k,
            notreLongitude: Number(mine.toFixed(5)),
            horizonsLongitude: Number(ref.toFixed(5)),
            ecartArcsec: Number(ecart.toFixed(2)),
          };
        } catch (e) {
          return { corps: k, erreur: String((e as Error)?.message ?? e) };
        }
      }),
    );
    // Un corps sans réponse ne doit pas passer pour vérifié.
    const nonVerifies = rows.filter((r) => "erreur" in r).map((r) => r.corps);
    const ecarts = rows.map((r) => Math.abs((r as any).ecartArcsec)).filter((n) => Number.isFinite(n));
    return jsonResult({
      datetimeUTC: parseUtc(datetime).toISOString(),
      jd,
      moteur: getEngineAt(jd),
      source: "JPL Horizons (ssd.jpl.nasa.gov), quantité 31 — ObsEcLon géocentrique apparente",
      statut: !ecarts.length ? "echec" : nonVerifies.length ? "partiel" : "complet",
      corpsVerifies: ecarts.length,
      corpsNonVerifies: nonVerifies,
      resume: ecarts.length
        ? {
            ecartMaxArcsec: Number(Math.max(...ecarts).toFixed(2)),
            ecartMoyenArcsec: Number((ecarts.reduce((a, b) => a + b, 0) / ecarts.length).toFixed(2)),
          }
        : null,
      note: getEngineAt(jd) === "astracore"
        ? "Mode AstraCore : écarts attendus de l'ordre du degré. Passe en ASTRO_ENGINE=de440 pour un match sub-arcseconde."
        : getEngineAt(jd) === "de440"
          ? "Mode de440 (éphémérides JPL) : 0,19″ RMS sur le benchmark (1850-2149, tous corps)."
          : "Mode swisseph : match attendu au niveau de la seconde d'arc.",
      corps: rows,
    });
  },
);

// ── Démarrage (transport stdio) ────────────────────────────

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // ⚠️ Ne RIEN écrire sur stdout : le protocole MCP l'utilise. Logs → stderr.
  console.error(`[mcp-ephemeris] prêt · moteur actif = ${getActiveEngine()}`);
}

main().catch((err) => {
  console.error("[mcp-ephemeris] échec au démarrage :", err);
  process.exit(1);
});
