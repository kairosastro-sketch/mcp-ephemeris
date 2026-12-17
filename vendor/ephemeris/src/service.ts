// ============================================================
// service.ts
// ------------------------------------------------------------
// Adapter qui expose au reste de l'app une interface stable
// et sans ambiguïté pour calculer un thème natal ou des transits.
//
// Changements par rapport à la version précédente :
//
//   1. La conversion local → UTC est faite ici, une seule fois,
//      via `localToUTC` (Luxon + IANA tzdata).
//
//   2. Plus de `birthTimeUT` numérique qui se baladait avec une
//      convention implicite. La nouvelle signature :
//          { localBirthDate, localBirthTime, ianaTz, latitude, longitude }
//      nomme chaque input de façon sans ambiguïté.
//
//   3. Le cache Redis est keyé sur un hash des données qui
//      influencent effectivement le résultat (birthDate, birthTime,
//      lat, lng, ianaTz, zodiac, houseSystem, birthTimeKnown),
//      pas sur `natalId` seul.
//
//   4. `birthTimeKnown: false` est propagé dans le chart DTO pour
//      que la couche IA puisse hedger ses textes.
//
//   5. L'ancienne signature `calculateNatalChart(natalId, date, hourUT, lat, lng)`
//      est conservée en `@deprecated` pour compat, mais délègue
//      à la nouvelle — et trace un warning.
// ============================================================

import { createHash } from "node:crypto";
import {
  computeChartFromJD,
  computeCurrentSky,
  getActiveEngine,
  type ChartResult,
  type HermeticLots,
  type ZodiacSystem,
  type HouseSystem,
} from "./engine-router.js";
import { localToUTC, type UtcConversionResult } from "./time-utc.service.js";
// NUMEROLOGY-MODULE-V1 : chemin de vie extrait dans son propre module
// (STAB-PRE-5-V1 — calculé depuis la date LOCALE, posée via meta).
import { computeLifePath } from "./numerology.js";
import { CityNotFoundError, type CityResolver } from "./types.js";
// NATAL-EXPOSE-V1 : la richesse jusqu'ici réservée aux prompts LLM (dignités,
// poids du thème / maître d'ascendant, configurations, type de lunaison de
// naissance) est désormais exposée sur le payload du chart pour être AFFICHÉE
// sur la page natale. Mêmes fonctions pures, mêmes valeurs que côté prompt.
import { essentialDignity, type DignityInfo } from "./dignities.js";
import { computeNatalWeight, type NatalWeightResult } from "./natal-weight.js";
import { detectNatalPatterns, type NatalPattern } from "./natal-patterns.js";
import { lunationType, type LunationTypeInfo } from "./birth-lunation.js";

// ──────────────────────────────────────────────────────────
// Redis (optionnel — cache gracieux)
// ──────────────────────────────────────────────────────────

let _redis: any = null;
async function getRedis() {
  if (_redis !== null) return _redis;
  // REDIS-TEST-CLEANUP-V1 : escape hatch — désactive COMPLÈTEMENT Redis
  // (aucun client créé, aucun socket). Utilisé par les tests (vitest.config)
  // pour garantir que le process se termine : un client dont la connexion
  // échoue par ECONNREFUSED peut laisser un handle ouvert et bloquer vitest.
  // Ne crée donc jamais le client plutôt que de compter sur l'échec de
  // connexion. No-op en prod (variable absente).
  if (process.env["EPHEMERIS_DISABLE_REDIS"] === "1") {
    _redis = false;
    return null;
  }
  try {
    const { createClient } = await import("redis");
    // CI-CONVERGENCE-V1: timeout court pour éviter le blocage 5s+ en CI
    // (où Redis n'existe pas). En prod Redis répond en <50ms, identique.
    const client = createClient({
      url: process.env["REDIS_URL"] ?? "redis://redis:6379",
      socket: { connectTimeout: 500, reconnectStrategy: false },
    });
    client.on("error", () => { /* silent */ });
    await client.connect();
    _redis = client;
    return client;
  } catch {
    _redis = false;
    return null;
  }
}

/**
 * REDIS-TEST-CLEANUP-V1 — Ferme la connexion Redis si elle est ouverte.
 *
 * `getRedis()` connecte un client de façon paresseuse et ne le ferme
 * jamais. En prod ce n'est pas un problème (process long). Mais sous
 * vitest, quand REDIS_URL est joignable (ex. le service `redis` du job CI,
 * `redis://localhost:6379`), le socket reste ouvert et **empêche le
 * process de tests de se terminer** → le job CI se bloque indéfiniment.
 * (En local, l'hôte par défaut `redis:6379` est injoignable → `_redis`
 * vaut `false`, pas de handle, vitest sort : le bug ne se voit qu'en CI.)
 *
 * Les tests appellent ce helper en `afterAll` (cf. tests/setup.ts) pour
 * libérer le handle. No-op si aucune connexion n'a été ouverte.
 */
export async function disconnectRedis(): Promise<void> {
  const c = _redis;
  _redis = null;
  if (c && c !== false) {
    // `disconnect()` (node-redis v4) ferme le socket IMMÉDIATEMENT, sans
    // attendre le drain des commandes en attente — contrairement à `quit()`
    // qui peut pendre si la connexion est dans un état dégradé (et ferait
    // alors hanguer le afterAll, donc le process de tests).
    try { await c.disconnect(); } catch { /* déjà fermé / en erreur */ }
  }
}

async function cacheGet<T>(key: string): Promise<T | null> {
  try {
    const r = await getRedis();
    if (!r) return null;
    const v = await r.get(key);
    return v ? JSON.parse(v) as T : null;
  } catch { return null; }
}

async function cacheSet(key: string, data: unknown, ttl = 86400): Promise<void> {
  try {
    const r = await getRedis();
    if (!r) return;
    await r.setEx(key, ttl, JSON.stringify(data));
  } catch { /* silent */ }
}

/** Supprime une ou plusieurs clés (utilisé à l'update d'un profil natal). */
export async function cacheDelPrefix(prefix: string): Promise<number> {
  try {
    const r = await getRedis();
    if (!r) return 0;
    // Scan par petits lots pour ne pas bloquer Redis en prod.
    let cursor = "0";
    let deleted = 0;
    do {
      const res = await r.scan(cursor, { MATCH: `${prefix}*`, COUNT: 100 });
      cursor = res.cursor ?? res[0] ?? "0";
      const keys: string[] = res.keys ?? res[1] ?? [];
      if (keys.length > 0) {
        await r.del(keys);
        deleted += keys.length;
      }
    } while (cursor !== "0");
    return deleted;
  } catch { return 0; }
}

// ──────────────────────────────────────────────────────────
// Types de sortie (compat avec l'existant)
// ──────────────────────────────────────────────────────────

export interface EnrichedPlanet {
  key: string;
  longitude: number;
  signIdx: number;
  degree: number;
  house?: number;
  retrograde?: boolean;
  /** TRANSIT-SPEED-V1 : degrés/jour en longitude, négative si rétrograde. */
  speed?: number;
  /** NATAL-EXPOSE-V1 : dignité essentielle (domicile/exaltation/exil/chute)
   *  pour les 7 classiques ; null sinon. Même source que le prompt. */
  dignity?: DignityInfo | null;
}

export interface EnrichedAspect {
  planet1: string; planet2: string;
  p1: string; p2: string;
  type: string; typeFr: string;
  orb: number; angle: number;
  exact: boolean; symbol: string;
  tone: "h" | "t" | "n";
}

export interface EnrichedHouse {
  number: number;
  longitude: number;
  signIdx: number;
}

export interface ChartMeta {
  /** Date de naissance locale (YYYY-MM-DD). */
  localBirthDate: string;
  /** Heure de naissance locale (HH:MM). */
  localBirthTime: string;
  /** Identifiant IANA (ex. "Europe/Paris"). */
  ianaTz: string;
  /** Offset appliqué, minutes. Utile pour affichage + debug. */
  offsetMinutes: number;
  /** Résolution de l'heure locale (valid/ambiguous/nonexistent). */
  resolution: UtcConversionResult["resolution"];
  /**
   * L'utilisateur connaît-il son heure de naissance ?
   * Si `false`, l'IA doit hedger sur Ascendant, MC, Maisons, Lune.
   */
  birthTimeKnown: boolean;
  /** Instant UTC absolu, pour traçabilité. */
  utcISO: string;
}

export interface EnrichedChart {
  planets: Record<string, EnrichedPlanet>;
  houses: EnrichedHouse[];
  asc: number;
  mc: number;
  /** VERTEX-V1 : Vertex écliptique (deg 0–360). `null` si le thème a été
   *  calculé par le moteur de secours astracore (Vertex non calculé). */
  vertex: number | null;
  /** POINTS-ARABES-V1 : les 7 Lots hermétiques (Paulus Alexandrinus). */
  lots: HermeticLots;
  aspects: EnrichedAspect[];
  retrogrades: string[];
  moonPhase: {
    phase: string; emoji: string;
    illumination: number; description: string;
    key: string;
  };
  numerology: number;
  /** NATAL-EXPOSE-V1 : type de lunaison de naissance (8 phases de Rudhyar,
   *  tempérament de fond) — distinct de `moonPhase` (illumination visuelle).
   *  null si Soleil ou Lune indisponible. */
  lunation: LunationTypeInfo | null;
  /** NATAL-EXPOSE-V1 : poids du thème — maître d'ascendant (`chartRuler`) +
   *  points structurants triés (`top`) + `byPlanet`. Même calcul que le prompt. */
  weight: NatalWeightResult;
  /** NATAL-EXPOSE-V1 : configurations (stellium, grand trigone, T-carré,
   *  grande croix, yod). Motifs liés aux maisons omis si heure inconnue. */
  patterns: NatalPattern[];
  source: string;
  zodiac: ZodiacSystem;
  houseSystem: HouseSystem;
  JD: number;
  meta: ChartMeta;
}


function enrich(result: ChartResult, meta: ChartMeta): EnrichedChart {
  const houses: EnrichedHouse[] = result.houses.cusps.map((lon, i) => ({
    number: i + 1,
    longitude: lon,
    signIdx: Math.floor(lon / 30),
  }));

  const aspects: EnrichedAspect[] = result.aspects.map(a => ({
    planet1: a.p1, planet2: a.p2, p1: a.p1, p2: a.p2,
    type: a.type, typeFr: a.typeFr,
    orb: a.orb, angle: a.angle, exact: a.exact,
    symbol: a.symbol, tone: a.tone,
  }));

  // NATAL-EXPOSE-V1 : dignité essentielle par planète, attachée en place.
  // Même appel `essentialDignity(key, signIdx)` que le contexte des prompts.
  const planets: Record<string, EnrichedPlanet> = {};
  for (const [key, p] of Object.entries(result.planets as Record<string, EnrichedPlanet>)) {
    const signIdx = p.signIdx ?? Math.floor((((p.longitude % 360) + 360) % 360) / 30);
    planets[key] = { ...p, dignity: essentialDignity(key, signIdx) };
  }

  // NATAL-EXPOSE-V1 : type de lunaison de naissance (Rudhyar).
  const sunLon  = (result.planets as any)?.sun?.longitude;
  const moonLon = (result.planets as any)?.moon?.longitude;
  const lunation = (typeof sunLon === "number" && typeof moonLon === "number")
    ? lunationType(sunLon, moonLon)
    : null;

  // NATAL-EXPOSE-V1 : poids du thème (maître d'ascendant + points structurants).
  // Rôles liés aux angles omis si l'heure de naissance est inconnue.
  const weight = computeNatalWeight({
    planets: result.planets as any,
    asc: result.houses.asc ?? null,
    mc:  result.houses.mc  ?? null,
    aspects: result.aspects as any,
    birthTimeKnown: meta.birthTimeKnown,
  });

  // NATAL-EXPOSE-V1 : configurations (motifs maison omis si heure inconnue).
  const patterns = detectNatalPatterns({
    planets: result.planets as any,
    birthTimeKnown: meta.birthTimeKnown,
  });

  return {
    planets,
    houses,
    asc: result.houses.asc,
    mc: result.houses.mc,
    vertex: result.houses.vertex,   // VERTEX-V1
    lots: result.lots,              // POINTS-ARABES-V1
    aspects,
    retrogrades: result.retrogrades,
    moonPhase: result.moonPhase,
    numerology: meta.localBirthDate ? computeLifePath(meta.localBirthDate) : result.numerology, // STAB-PRE-5-V1
    lunation,                       // NATAL-EXPOSE-V1
    weight,                         // NATAL-EXPOSE-V1
    patterns,                       // NATAL-EXPOSE-V1
    source: result.source,
    zodiac: result.zodiac,
    houseSystem: result.houseSystem,
    JD: result.JD,
    meta,
  };
}

// ──────────────────────────────────────────────────────────
// Cache key : SEUL les champs qui changent le résultat entrent
// dans le hash. natalId ne suffit pas.
// ──────────────────────────────────────────────────────────

function chartCacheKey(args: {
  natalId: string;
  localBirthDate: string;
  localBirthTime: string;
  ianaTz: string;
  latitude: number;
  longitude: number;
  zodiac: ZodiacSystem;
  houseSystem: HouseSystem;
  birthTimeKnown: boolean;
}): string {
  const payload = JSON.stringify({
    d: args.localBirthDate,
    t: args.localBirthTime,
    z: args.ianaTz,
    // On quantifie lat/lng à 4 décimales (~10 m) pour absorber
    // les micro-variations de saisie sans invalider tout le temps.
    la: Number(args.latitude.toFixed(4)),
    lo: Number(args.longitude.toFixed(4)),
    zo: args.zodiac,
    hs: args.houseSystem,
    tk: args.birthTimeKnown,
    // C6-FIX : le moteur actif entre dans la clé — un repli gracieux
    // swisseph↔astracore ne doit pas resservir un thème de l'autre moteur.
    e: getActiveEngine(),
  });
  // Clé de cache (non cryptographique), mais on utilise SHA-256 plutôt que
  // SHA-1 pour ne pas déclencher les scanners de sécurité sur le flux de
  // données natales.
  const hash = createHash("sha256").update(payload).digest("hex").slice(0, 16);
  // v9 : DE440-ACCURACY-V1 — maisons polaires et sidérales en signes entiers
  //      corrigées : on invalide les thèmes v8 déjà calculés.
  // v8 : NATAL-EXPOSE-V1 — le payload gagne dignity/lunation/weight/patterns.
  //      On invalide les v7 (sans ces champs) pour que la page natale refondue
  //      les affiche dès le déploiement, sans attendre l'expiration du TTL.
  // v7 : SHA-1 → SHA-256 — la dérivation de clé change, invalide les v6.
  // v6 : TIME-UTC-LMT-V1 change le JD des naissances pré-heure-standard —
  // on invalide les thèmes v5 mis en cache avec l'ancien LMT (méridien
  // de zone) plutôt que celui du lieu de naissance.
  return `chart:v9:${args.natalId}:${hash}`;
}

/**
 * Préfixe à purger quand un profil natal est modifié.
 * À appeler depuis le handler `PATCH /natal/:id`.
 */
export function chartCacheKeyPrefix(natalId: string): string {
  return `chart:v9:${natalId}:`;
}

// ──────────────────────────────────────────────────────────
// Input normalisé — c'est LA signature à utiliser partout
// ──────────────────────────────────────────────────────────

export interface NatalChartInput {
  /** Id du profil natal (utilisé pour cache et logs). */
  natalId: string;
  /** Date de naissance LOCALE (YYYY-MM-DD). */
  localBirthDate: string;
  /** Heure de naissance LOCALE (HH:MM ou HH:MM:SS). */
  localBirthTime: string;
  /** Identifiant IANA (ex. "Europe/Paris"). Jamais un offset. */
  ianaTz: string;
  /** Latitude (nord positif). */
  latitude: number;
  /** Longitude (est positif). */
  longitude: number;
  /** Connaît-on vraiment l'heure ? Sinon on met 12:00 par défaut
   *  et l'IA hedge ses interprétations. */
  birthTimeKnown: boolean;
  /** Options de calcul (optionnelles). */
  zodiac?: ZodiacSystem;
  houseSystem?: HouseSystem;
  /** Politique sur heure ambiguë/inexistante (par défaut : tolérant). */
  onAmbiguous?: "earliest" | "latest" | "throw";
  onNonExistent?: "shiftLater" | "throw";
}

// ──────────────────────────────────────────────────────────
// Service public
// ──────────────────────────────────────────────────────────

class EphemerisService {

  /**
   * Calcule un thème natal à partir d'une saisie locale + IANA tz.
   *
   * ✦ Nouvelle API recommandée. La conversion vers UTC et le JD
   *   se font ici, une seule fois, côté serveur, sans convention
   *   implicite.
   */
  async calculateNatalChart(input: NatalChartInput): Promise<EnrichedChart> {
    const zodiac = input.zodiac ?? "tropical";
    const houseSystem = input.houseSystem ?? "placidus";

    // 1. Conversion local → UTC (1 seule fois)
    //    TIME-UTC-LMT-V1 : on passe la longitude pour corriger le LMT
    //    des naissances antérieures à l'heure standard (cf. time-utc.service).
    const conv = localToUTC(
      input.localBirthDate,
      input.localBirthTime,
      input.ianaTz,
      {
        onAmbiguous: input.onAmbiguous ?? "earliest",
        onNonExistent: input.onNonExistent ?? "shiftLater",
        longitude: input.longitude,
      },
    );

    // 2. Cache keyé sur les inputs qui changent le résultat
    const cacheKey = chartCacheKey({
      natalId: input.natalId,
      localBirthDate: input.localBirthDate,
      localBirthTime: input.localBirthTime,
      ianaTz: input.ianaTz,
      latitude: input.latitude,
      longitude: input.longitude,
      zodiac, houseSystem,
      birthTimeKnown: input.birthTimeKnown,
    });
    const cached = await cacheGet<EnrichedChart>(cacheKey);
    if (cached) return cached;

    // 3. Calcul du thème à partir du JD UT directement
    const result = computeChartFromJD(
      conv.jdUT,
      input.latitude,
      input.longitude,
      { zodiac, houseSystem },
    );

    // 4. Métadonnées propagées jusqu'à l'UI et aux prompts IA
    const meta: ChartMeta = {
      localBirthDate: input.localBirthDate,
      localBirthTime: input.localBirthTime,
      ianaTz: input.ianaTz,
      offsetMinutes: conv.offsetMinutes,
      resolution: conv.resolution,
      birthTimeKnown: input.birthTimeKnown,
      utcISO: conv.utcISO,
    };

    const enriched = enrich(result, meta);
    await cacheSet(cacheKey, enriched, 7 * 24 * 3600);
    return enriched;
  }

  // ──────────────────────────────────────────────────────
  // EPHEMERIS-DEEP-CONSOLIDATION-V1
  // City resolver injectable : l'app fournit le lookup ville→coords
  // (typiquement via la table Postgres `cities` GeoNames). Le
  // package ephemeris est ainsi 100% indépendant de toute liste
  // hardcodée.
  // ──────────────────────────────────────────────────────
  private _cityResolver: CityResolver | null = null;

  /**
   * Injecte le resolver de ville. À appeler une fois au boot de
   * l'application (ex: apps/api/src/index.ts).
   *
   * Le resolver peut être sync ou async. Doit retourner null si
   * la ville n'est pas trouvée — le service convertit ce null en
   * `CityNotFoundError` pour le caller.
   */
  setCityResolver(resolver: CityResolver): void {
    this._cityResolver = resolver;
  }

  /**
   * Version convenience : résout le nom de ville en interne via
   * le resolver injecté au boot.
   *
   * Lève `CityNotFoundError` si :
   *   - aucun resolver n'a été injecté (mauvaise config app)
   *   - le resolver retourne null (ville inconnue)
   */
  async calculateFromCityName(args: Omit<NatalChartInput, "ianaTz" | "latitude" | "longitude"> & {
    cityName: string;
  }): Promise<EnrichedChart> {
    const { cityName, ...rest } = args;

    if (!this._cityResolver) {
      throw new CityNotFoundError(
        cityName,
        ["(no city resolver injected — check ephemerisService.setCityResolver() at app boot)"],
      );
    }

    const city = await Promise.resolve(this._cityResolver(cityName));
    if (!city) {
      throw new CityNotFoundError(cityName, []);
    }

    return this.calculateNatalChart({
      ...rest,
      ianaTz:    city.ianaTz,
      latitude:  city.lat,
      longitude: city.lng,
    });
  }

  // ──────────────────────────────────────────────────────
  // SYNASTRY-DECAN-V1
  // Thème « décan » : positions planétaires calculées à midi UTC
  // (ou à l'heure fournie) SANS lieu de naissance. Les longitudes
  // écliptiques géocentriques ne dépendent que du temps (JD), pas
  // de lat/lon — seuls les maisons/ASC/MC en dépendent, et on les
  // ignore en aval (mode décan : Soleil + planètes lentes only).
  // Utilisé en synastrie quand un partenaire n'a ni heure ni ville.
  // ──────────────────────────────────────────────────────
  /**
   * @param birthDate      Date de naissance locale (YYYY-MM-DD).
   * @param birthTime      Heure locale (HH:MM). Défaut 12:00 si absente.
   * @param birthTimeKnown Propagé dans meta pour le hedging IA.
   */
  async calculateDecanChart(args: {
    birthDate: string;
    birthTime?: string;
    birthTimeKnown: boolean;
  }): Promise<EnrichedChart> {
    const localBirthTime = args.birthTime ?? "12:00";
    // natalId déterministe (date+heure+known) → cache stable, pas de lieu.
    const key = createHash("sha256")
      .update(`decan:${args.birthDate}:${localBirthTime}:${args.birthTimeKnown}`)
      .digest("hex").slice(0, 12);
    return this.calculateNatalChart({
      natalId:        `decan-${key}`,
      localBirthDate: args.birthDate,
      localBirthTime,
      ianaTz:         "UTC",
      latitude:       0,
      longitude:      0,
      birthTimeKnown: args.birthTimeKnown,
    });
  }

  /** Ciel du moment présent (transits) pour une position. */
  async getCurrentSky(
    latitude: number,
    longitude: number,
    opts: { zodiac?: ZodiacSystem; houseSystem?: HouseSystem } = {},
  ): Promise<EnrichedChart> {
    const result = computeCurrentSky(latitude, longitude, opts);
    const nowIso = new Date().toISOString();
    return enrich(result, {
      localBirthDate: nowIso.slice(0, 10),
      localBirthTime: nowIso.slice(11, 16),
      ianaTz: "UTC",
      offsetMinutes: 0,
      resolution: "valid",
      birthTimeKnown: true,
      utcISO: nowIso,
    });
  }

  /**
   * Ciel à un instant précis (JD UT) pour une position — variante déterministe
   * de `getCurrentSky`.
   *
   * HOROSCOPE-CHIP-COHERENCE-V1 : sert à ancrer les aspects transit→natal qui
   * pilotent les « pastilles d'énergies » et la prose IA sur un MÊME instant
   * stable du jour (midi UTC), au lieu du « maintenant » horaire. Sans cet
   * ancrage, la prose (cachée au premier chargement) et les puces (recalculées
   * en direct à chaque requête) divergeaient dès qu'un corps rapide (Lune,
   * astéroïde) franchissait un seuil d'orbe dans la journée.
   */
  async getSkyAt(
    JD: number,
    latitude: number,
    longitude: number,
    opts: { zodiac?: ZodiacSystem; houseSystem?: HouseSystem } = {},
  ): Promise<EnrichedChart> {
    const result = computeChartFromJD(JD, latitude, longitude, opts);
    const iso = new Date((JD - 2440587.5) * 86400000).toISOString();
    return enrich(result, {
      localBirthDate: iso.slice(0, 10),
      localBirthTime: iso.slice(11, 16),
      ianaTz: "UTC",
      offsetMinutes: 0,
      resolution: "valid",
      birthTimeKnown: true,
      utcISO: iso,
    });
  }

  // ──────────────────────────────────────────────────────
  // LEGACY — conservé pour compat pendant la migration
  // ──────────────────────────────────────────────────────

  /**
   * @deprecated Utilisez `calculateNatalChart({ localBirthDate, localBirthTime, ianaTz, … })`.
   *
   * Ancienne signature : `birthTimeUT` en heures décimales UT.
   * On la garde pour ne pas casser les appelants qui n'ont pas
   * encore migré, mais elle est marquée deprecated.
   */
  async calculateNatalChartLegacy(
    natalId: string,
    birthDate: string,      // YYYY-MM-DD (en UTC ! sinon pourri)
    birthTimeUT: number,    // heures décimales UT
    latitude: number,
    longitude: number,
    opts: { zodiac?: ZodiacSystem; houseSystem?: HouseSystem } = {},
  ): Promise<EnrichedChart> {
    // eslint-disable-next-line no-console
    console.warn(
      `[ephemeris] calculateNatalChartLegacy called for natalId=${natalId}. ` +
      `Migrate to calculateNatalChart({ localBirthDate, localBirthTime, ianaTz, … }).`,
    );

    // On simule l'ancienne convention : on considère les input comme UTC.
    const hh = Math.floor(birthTimeUT);
    const mm = Math.floor((birthTimeUT - hh) * 60);
    const localBirthTime = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;

    return this.calculateNatalChart({
      natalId,
      localBirthDate: birthDate,
      localBirthTime,
      ianaTz: "UTC",          // on impose UTC puisque l'ancienne signature passait déjà en UT
      latitude, longitude,
      birthTimeKnown: true,   // on ne sait pas, on suppose oui par défaut
      zodiac: opts.zodiac,
      houseSystem: opts.houseSystem,
    });
  }

  /**
   * @deprecated EPHEMERIS-DEEP-CONSOLIDATION-V1 — utiliser
   * directement le resolver via setCityResolver() ou appeler
   * calculateFromCityName() qui l'utilise en interne.
   * Conservé pour rétro-compat ; bascule async sur le resolver injecté.
   */
  async getCityCoords(name: string) {
    if (!this._cityResolver) {
      throw new CityNotFoundError(
        name,
        ["(no city resolver injected — check ephemerisService.setCityResolver() at app boot)"],
      );
    }
    const city = await Promise.resolve(this._cityResolver(name));
    if (!city) throw new CityNotFoundError(name, []);
    return city;
  }
}

export const ephemerisService = new EphemerisService();
export { CityNotFoundError } from "./types.js";

// ARCHIVE-EPHEMERIDES-SWISSEPH-V1 applied

// EPHEMERIS-DEEP-CONSOLIDATION-V1 applied

// CI-CONVERGENCE-V1 applied

// SYNASTRY-DECAN-V1 applied
