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
  toneSummary,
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

/** Emballe n'importe quelle valeur en réponse MCP texte (JSON indenté). */
function jsonResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

// Schéma commun « naissance » (réutilisé par natal, transits, synastrie…).
const BIRTH_SHAPE = {
  date: z.string().describe("Date de naissance locale, format YYYY-MM-DD, ex. \"1990-05-21\"."),
  time: z.string().describe("Heure de naissance locale, format HH:mm (24 h), ex. \"14:30\"."),
  timezone: z.string().describe("Fuseau IANA du lieu de naissance, ex. \"Europe/Paris\"."),
  latitude: z.number().min(-90).max(90).describe("Latitude en degrés décimaux (positif = Nord)."),
  longitude: z.number().min(-180).max(180).describe("Longitude en degrés décimaux (positif = Est)."),
};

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
  version: "0.4.0",
});

// ────────────────────────────────────────────────────────────
// GROUPE 1 — Positions & ciel du moment
// ────────────────────────────────────────────────────────────

// Tool — positions planétaires à un instant donné
server.tool(
  "get_planet_positions",
  "Positions écliptiques géocentriques de tous les corps (Soleil→Pluton, nœuds, Lilith) à un instant donné. " +
    "Calculé côté serveur par le moteur d'éphéméride — jamais estimé par le modèle.",
  {
    datetime: z.string().describe("Instant en ISO 8601 avec fuseau (Z ou ±HH:MM), ex. \"2026-07-18T14:00:00Z\"."),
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
server.tool(
  "get_moon_phase",
  "Phase de la Lune (nom, illumination %, description) et distance Terre-Lune en km à un instant donné, " +
    "avec le prochain périgée et le prochain apogée (dates et distances). Dérivé des positions réelles.",
  {
    datetime: z.string().describe("Instant en ISO 8601 UTC, ex. \"2026-07-18T14:00:00Z\"."),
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
      illumination: Number((mp.illumination * 100).toFixed(1)) + " %",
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
server.tool(
  "get_current_sky",
  "Le ciel à l'instant présent (transits du moment) pour un lieu donné : positions en maisons + aspects.",
  {
    latitude: z.number().min(-90).max(90).describe("Latitude en degrés décimaux (positif = Nord)."),
    longitude: z.number().min(-180).max(180).describe("Longitude en degrés décimaux (positif = Est)."),
  },
  async ({ latitude, longitude }) => {
    const chart = computeCurrentSky(latitude, longitude);
    return jsonResult({
      instant: new Date().toISOString(),
      jd: chart.JD,
      moteur: engineLabel(chart.JD),
      retrogrades: chart.retrogrades,
      phaseLunaire: { phase: chart.moonPhase.phase, illumination: chart.moonPhase.illumination },
      corps: formatPlanets(chart.planets),
      aspects: chart.aspects,
    });
  },
);

// Tool — aspects majeurs+mineurs à un instant (grille natale sur le ciel)
server.tool(
  "get_aspects",
  "Aspects (majeurs et mineurs) entre les planètes à un instant donné, avec orbe et tonalité. " +
    "Grille d'aspects calculée par le moteur, pas estimée.",
  {
    datetime: z.string().describe("Instant en ISO 8601 UTC, ex. \"2026-07-18T14:00:00Z\"."),
  },
  async ({ datetime }) => {
    const jd = dateToJd(parseUtc(datetime));
    return jsonResult({
      datetimeUTC: parseUtc(datetime).toISOString(),
      jd,
      moteur: getEngineAt(jd),
      aspects: calculateAspects(allPositions(jd)),
    });
  },
);

// ────────────────────────────────────────────────────────────
// GROUPE 2 — Thème natal & dérivés d'une naissance
// ────────────────────────────────────────────────────────────

// Tool — thème natal complet (avec choix zodiaque + système de maisons)
server.tool(
  "get_natal_chart",
  "Thème natal complet : positions en maisons, cuspides des 12 maisons, aspects, ASC/MC, phase lunaire, " +
    "Lots hermétiques, et le terme égyptien (Ptolémée/Valens) de chaque corps et angle. " +
    "Prend une date/heure LOCALE + fuseau IANA + coordonnées. Zodiaque tropical (défaut) ou sidéral " +
    "(Lahiri), et système de maisons au choix (Placidus par défaut).",
  {
    ...BIRTH_SHAPE,
    zodiac: z.enum(["tropical", "sidereal"]).optional()
      .describe("Zodiaque : \"tropical\" (défaut, occidental) ou \"sidereal\" (ayanamsa Lahiri)."),
    houseSystem: z.enum(["placidus", "equal", "whole_sign", "koch", "porphyry", "regiomontanus", "campanus"]).optional()
      .describe("Système de maisons (défaut \"placidus\"). Tous les systèmes sont exacts sous les moteurs de440 et swisseph ; " +
        "en repli AstraCore, Regiomontanus/Campanus/Koch passent en Placidus (signalé par le champ systemeMaisons retourné)."),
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
      phaseLunaire: { phase: chart.moonPhase.phase, illumination: chart.moonPhase.illumination },
      retrogrades: chart.retrogrades,
      corps: formatPlanets(chart.planets).map((p) => ({ ...p, terme: egyptianTermOf(p.longitude).maitre })),
      aspects: chart.aspects,
      lotsHermetiques: chart.lots,
      noteTermes: "terme = planète maîtresse du terme égyptien (bornes de Ptolémée / Vettius Valens).",
    });
  },
);

// Tool — transits du moment croisés au thème natal
server.tool(
  "get_transits",
  "Transits croisés au thème natal : aspects entre les planètes qui transitent (aujourd'hui ou à une " +
    "date donnée) et les planètes de naissance ainsi que l'Ascendant et le Milieu du Ciel natals, " +
    "triés par orbe. Le cœur des « prévisions ».",
  {
    ...BIRTH_SHAPE,
    datetime: z.string().optional()
      .describe("Instant du transit en ISO UTC (défaut : maintenant), ex. \"2026-07-19T09:00:00Z\"."),
  },
  async ({ date, time, timezone, latitude, longitude, datetime }) => {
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
      .sort((x, y) => x.orb - y.orb);
    return jsonResult({
      naissance: birthEcho({ date, time, timezone, latitude, longitude }, conv, false),
      instantTransit: transitDate.toISOString(),
      moteur: engineLabel(natalJd, transitJd),
      nbAspects: aspects.length,
      aspects: aspects.map((a) => ({
        planeteTransit: a.a, aspect: a.typeFr, symbole: a.symbol,
        planeteNatale: a.b, orbe: a.orb, exact: a.exact,
      })),
    });
  },
);

// Tool — MCP-TRANSIT-DATES-V1 : dates exactes des transits sur une période
server.tool(
  "get_transit_dates",
  "Dates des transits au thème natal sur une période : pour chaque aspect majeur, la fenêtre à moins de 1°, " +
    "les instants exacts (plusieurs si la planète rétrograde) ou, sans contact exact, le moment où elle est au plus près. " +
    "À utiliser pour une année ou des mois à venir, au lieu d'appeler get_transits date par date.",
  {
    ...BIRTH_SHAPE,
    start: z.string().describe("Début de la période, ISO UTC, ex. \"2027-01-01\"."),
    end: z.string().describe(`Fin de la période, ISO UTC. Maximum ${MAX_CONTACT_YEARS} ans, ou ${MAX_MOON_CONTACT_DAYS} jours si la Lune est demandée.`),
    bodies: z.array(BODY_ENUM).min(1).max(BODY_ENUM.options.length).optional()
      .describe("Planètes qui transitent (défaut : Jupiter, Saturne, Uranus, Neptune, Pluton)."),
    natalPoints: z.array(NATAL_POINT_ENUM).min(1).max(NATAL_POINT_ENUM.options.length).optional()
      .describe("Points natals visés (défaut : les dix planètes, l'Ascendant et le Milieu du Ciel). Heure de naissance inconnue : omettre ascendant et milieuDuCiel."),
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
      })),
      note: "du/au = fenêtre à moins de 1° de l'aspect exact ; null = elle déborde de la période demandée. " +
        "exactUTC vide = pas de contact exact dans la période (voir auPlusPres).",
    });
  },
);

// Tool — synastrie (deux thèmes)
server.tool(
  "get_synastry",
  "Synastrie : positions et signes des deux personnes, aspects entre leurs planètes, et aspects des planètes " +
    "de l'une à l'Ascendant et au Milieu du Ciel de l'autre, triés par orbe, avec un résumé harmonie/tension.",
  {
    personA: z.object(BIRTH_SHAPE).describe("Naissance de la personne A."),
    personB: z.object(BIRTH_SHAPE).describe("Naissance de la personne B."),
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
    const row = (x: (typeof aspects)[number]) => ({
      planeteA: x.a, aspect: x.typeFr, symbole: x.symbol, tonalite: x.tone,
      planeteB: x.b, orbe: x.orb, exact: x.exact,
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
      aspects: aspects.map(row),
      aspectsAngles: aspectsAngles.map(row),
      note: "resume et aspects ne portent que sur les planètes. aspectsAngles dépend des heures de naissance ; " +
        "une opposition à l'ascendant est une conjonction au Descendant, le point du couple.",
    });
  },
);

// Tool — thème composite (mi-points de deux thèmes)
server.tool(
  "get_composite_chart",
  "Thème composite par mi-points : pour chaque corps, le point milieu circulaire entre les deux thèmes " +
    "(convention Robert Hand). Représente la relation elle-même.",
  {
    personA: z.object(BIRTH_SHAPE).describe("Naissance de la personne A."),
    personB: z.object(BIRTH_SHAPE).describe("Naissance de la personne B."),
  },
  async ({ personA, personB }) => {
    const convA = birthToUtc(personA), convB = birthToUtc(personB);
    const jdA = convA.jdUT, jdB = convB.jdUT;
    const ajustementsHeure = {
      ...(convA.ajustement ? { personA: convA.ajustement } : {}),
      ...(convB.ajustement ? { personB: convB.ajustement } : {}),
    };
    const a = computeChartFromJD(jdA, personA.latitude, personA.longitude).planets;
    const b = computeChartFromJD(jdB, personB.latitude, personB.longitude).planets;
    return jsonResult({
      moteur: engineLabel(jdA, jdB),
      ...(Object.keys(ajustementsHeure).length ? { ajustementsHeure } : {}),
      corpsComposite: compositePositions(a, b).map((c) => ({
        corps: c.corps, longitude: c.longitude, signe: SIGNS_FR[c.signIdx] ?? null,
      })),
    });
  },
);

// Tool — progressions secondaires (« un jour = un an »)
server.tool(
  "get_secondary_progressions",
  "Progressions secondaires (méthode « un jour après la naissance = une année de vie ») : positions " +
    "planétaires progressées à une date cible. La Lune progressée (~1 signe / 2,5 ans) est la plus lue.",
  {
    ...BIRTH_SHAPE,
    targetDate: z.string().describe("Date pour laquelle progresser le thème, format YYYY-MM-DD."),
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
server.tool(
  "get_solar_arc",
  "Directions en arc solaire à une date cible : tous les points natals (planètes, ASC, MC) avancent " +
    "de l'arc parcouru par le Soleil progressé (≈ 1° par an de vie). Renvoie l'arc, les positions " +
    "dirigées et les contacts dirigé→natal à moins de 1° (orbe classique des directions).",
  {
    ...BIRTH_SHAPE,
    targetDate: z.string().describe("Date pour laquelle diriger le thème, format YYYY-MM-DD."),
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
server.tool(
  "get_solar_return",
  "Retour solaire d'une année donnée : l'instant exact où le Soleil retrouve sa longitude natale, " +
    "et le thème dressé à cet instant (pour le lieu de résidence si fourni, sinon lieu de naissance).",
  {
    ...BIRTH_SHAPE,
    year: z.number().int().describe("Année du retour solaire, ex. 2026."),
    returnLatitude: z.number().min(-90).max(90).optional().describe("Latitude du lieu au moment du retour (défaut : lieu de naissance)."),
    returnLongitude: z.number().min(-180).max(180).optional().describe("Longitude du lieu au moment du retour (défaut : lieu de naissance)."),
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
      aspects: chart.aspects,
    });
  },
);

// Tool — retour lunaire
server.tool(
  "get_lunar_return",
  "Retour lunaire : le prochain instant, après une date de référence, où la Lune retrouve sa longitude " +
    "natale (~tous les 27,3 jours), et le thème à cet instant.",
  {
    ...BIRTH_SHAPE,
    after: z.string().optional().describe("Chercher le retour après cet instant ISO UTC (défaut : maintenant)."),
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
      corps: formatPlanets(chart.planets),
    });
  },
);

// ────────────────────────────────────────────────────────────
// GROUPE 3 — Événements célestes sur une période
// ────────────────────────────────────────────────────────────

// Tool — ingrès (changements de signe) d'un corps sur une plage
server.tool(
  "get_ingresses",
  "Ingrès : dates auxquelles un corps change de signe sur une plage donnée (entrées/sorties de signe), " +
    "robuste aux passages rétrogrades.",
  {
    body: BODY_ENUM.describe("Corps à suivre."),
    start: z.string().describe("Début de la plage, ISO UTC, ex. \"2026-01-01T00:00:00Z\"."),
    end: z.string().describe(`Fin de la plage, ISO UTC. Plage maximale : ${MAX_INGRESS_YEARS} ans (${MAX_MOON_INGRESS_YEARS} ans pour la Lune).`),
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
server.tool(
  "get_retrograde_windows",
  "Stations de rétrogradation : dates auxquelles un corps change de direction (station rétrograde ou " +
    "directe) sur une plage donnée. Le Soleil et la Lune ne rétrogradent jamais.",
  {
    body: RETRO_BODY_ENUM.describe("Corps à suivre (Mercure→Pluton)."),
    start: z.string().describe("Début de la plage, ISO UTC."),
    end: z.string().describe(`Fin de la plage, ISO UTC. Plage maximale : ${MAX_STATION_YEARS} ans.`),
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
server.tool(
  "get_eclipse_details",
  "Détail d'une éclipse (magnitude, obscuration, type, série de Saros, position dans le zodiaque) pour une date d'éclipse connue. " +
    "Calculée par le moteur de440 (1850-2150) ou swisseph (retourne null en AstraCore).",
  {
    datetime: z.string().describe("Instant de l'éclipse en ISO UTC, ex. \"2026-08-12T17:46:00Z\"."),
    kind: z.enum(["solar", "lunar"]).describe("Type d'éclipse à détailler."),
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
server.tool(
  "get_next_eclipse",
  "Trouve la prochaine (ou précédente) éclipse solaire ou lunaire à partir d'une date : instant du " +
    "maximum, type, position dans le zodiaque et fenêtres de contact. Calculée par le moteur de440 (1850-2150) ou swisseph (retourne null en AstraCore).",
  {
    from: z.string().describe("Chercher à partir de cet instant ISO UTC, ex. \"2026-01-01T00:00:00Z\"."),
    kind: z.enum(["solar", "lunar"]).describe("Type d'éclipse à chercher."),
    backward: z.boolean().optional().describe("true = chercher la précédente au lieu de la prochaine (défaut false)."),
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
        ...ecl,
        maximumUTC: jdToDate(ecl.jdMaximum).toISOString(),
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
server.tool(
  "get_astrocartography",
  "Astrocartographie à un instant donné : pour chaque corps, les méridiens MC/IC et le nombre de points " +
    "des courbes lever/coucher, plus les parans (croisements de lignes).",
  {
    datetime: z.string().describe("Instant en ISO 8601 UTC, ex. \"2026-07-18T14:00:00Z\"."),
  },
  async ({ datetime }) => {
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
        pointsLever: l.asc.length,
        pointsCoucher: l.dsc.length,
      })),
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
server.tool(
  "get_life_path",
  "Nombre du chemin de vie (numérologie pythagoricienne) calculé depuis la date de naissance locale. " +
    "Fait déterministe, jamais estimé par le modèle.",
  {
    date: z.string().describe("Date de naissance locale, format YYYY-MM-DD."),
  },
  async ({ date }) => {
    if (!isCalendarDate(date)) throw new Error(`date invalide : "${date}" (attendu YYYY-MM-DD, jour existant)`);
    return jsonResult({ date, cheminDeVie: computeLifePath(date) });
  },
);

// Tool — diagnostic du moteur (transparence sur la précision réelle)
server.tool(
  "get_engine_diagnostic",
  "Diagnostic du moteur de calcul : quel moteur est actif (de440 ou swisseph sub-arcseconde vs AstraCore), " +
    "si l'addon natif a chargé, et pourquoi. Utile pour vérifier la précision dont vous bénéficiez.",
  {},
  async () => {
    return jsonResult({ moteur: getActiveEngine(), diagnostic: getEngineDiagnostic() });
  },
);

// Tool — validation d'exactitude contre JPL Horizons (NASA)
//
// C'est l'angle « autorité prouvée » : on ne se contente pas de calculer, on
// PROUVE que nos positions matchent la référence mondiale (JPL Horizons).
const HORIZONS_API = "https://ssd.jpl.nasa.gov/api/horizons.api";
/** MCP-BOUNDS-V1 : un Horizons muet ne doit pas bloquer l'outil. */
const HORIZONS_TIMEOUT_MS = 10_000;
const HORIZONS_CMD: Record<string, string> = {
  sun: "10", moon: "301", mercury: "199", venus: "299", mars: "4",
  jupiter: "5", saturn: "6", uranus: "7", neptune: "8", pluto: "9",
};

/** Longitude écliptique (deg) d'un corps à un JD UT, depuis JPL Horizons. */
async function horizonsLongitude(command: string, jd: number): Promise<number> {
  const params = new URLSearchParams({
    format: "text", COMMAND: `'${command}'`, OBJ_DATA: "'NO'",
    MAKE_EPHEM: "'YES'", EPHEM_TYPE: "'OBSERVER'", CENTER: "'500@399'",
    TLIST: `'${jd}'`, TLIST_TYPE: "'JD'", QUANTITIES: "'31'",
    CSV_FORMAT: "'YES'", ANG_FORMAT: "'DEG'",
  });
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 400 * attempt));
    const res = await fetch(`${HORIZONS_API}?${params}`, { signal: AbortSignal.timeout(HORIZONS_TIMEOUT_MS) });
    if (res.status === 503 || res.status === 429) { lastErr = new Error(`HTTP ${res.status}`); continue; }
    if (!res.ok) throw new Error(`Horizons HTTP ${res.status} (COMMAND=${command})`);
    const text = await res.text();
    const block = text.split("$$SOE")[1]?.split("$$EOE")[0];
    if (!block) throw new Error(`Bloc SOE/EOE absent (COMMAND=${command})`);
    const cols = block.trim().split("\n")[0]!.split(",").map((s) => s.trim());
    const lon = Number(cols[3]);
    if (!Number.isFinite(lon)) throw new Error(`Longitude illisible (COMMAND=${command})`);
    return lon;
  }
  throw new Error(`Horizons indisponible après 3 tentatives (COMMAND=${command}) : ${String(lastErr)}`);
}

/** Écart angulaire signé en secondes d'arc, ramené dans [-180°, 180°]. */
function arcsecDelta(a: number, b: number): number {
  let d = a - b;
  d = ((d + 180) % 360 + 360) % 360 - 180;
  return d * 3600;
}

server.tool(
  "validate_against_horizons",
  "Preuve d'exactitude : compare nos positions planétaires à la référence mondiale JPL Horizons (NASA) " +
    "au même instant, et donne l'écart en secondes d'arc. Nécessite un accès réseau.",
  {
    datetime: z.string().describe("Instant en ISO 8601 UTC, ex. \"2026-07-19T00:00:00Z\"."),
    bodies: z.array(BODY_ENUM).min(1).max(BODY_ENUM.options.length).optional()
      .describe("Sous-ensemble de corps à valider (défaut : les 10 classiques)."),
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
            ecartArcsec: Number(ecart.toFixed(1)),
          };
        } catch (e) {
          return { corps: k, erreur: String((e as Error)?.message ?? e) };
        }
      }),
    );
    const ecarts = rows.map((r) => Math.abs((r as any).ecartArcsec)).filter((n) => Number.isFinite(n));
    return jsonResult({
      datetimeUTC: parseUtc(datetime).toISOString(),
      jd,
      moteur: getEngineAt(jd),
      source: "JPL Horizons (ssd.jpl.nasa.gov), quantité 31 — ObsEcLon géocentrique apparente",
      resume: ecarts.length
        ? {
            ecartMaxArcsec: Number(Math.max(...ecarts).toFixed(1)),
            ecartMoyenArcsec: Number((ecarts.reduce((a, b) => a + b, 0) / ecarts.length).toFixed(1)),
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
