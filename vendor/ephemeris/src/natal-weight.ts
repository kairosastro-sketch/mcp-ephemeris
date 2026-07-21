// ============================================================
// natal-weight.ts — Poids natal (NATAL-WEIGHT-V1)
// ------------------------------------------------------------
// Détermine les points STRUCTURANTS d'un thème natal : maître
// d'ascendant, maître du Soleil, planètes angulaires ou conjointes
// aux angles, luminaires, planètes engagées dans un aspect natal
// serré, planètes dignifiées.
//
// Sortie : un poids 0..1 par planète + des rôles étiquetés (FR/EN).
// Fait 100 % déterministe (aucune sortie LLM, aucun I/O) : destiné à
// être injecté dans le contexte des prompts (« ── POIDS DU THÈME ── »)
// pour que Kairos NOMME le rôle d'un point quand un transit l'active,
// et — plus tard — à pondérer la hiérarchie des aspects transit→natal.
//
// Convention d'index de signe : 0 = Bélier … 11 = Poissons.
// ============================================================

import { essentialDignity } from "./dignities.js";

// Maîtrises TRADITIONNELLES (7 planètes) — ce sont elles qui définissent
// le « maître » d'un signe en pratique classique (le maître d'ascendant
// d'un Scorpion ascendant est Mars, pas Pluton). Index signe → clé planète.
const TRADITIONAL_RULER: readonly string[] = [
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

// Poids de chaque contribution (cumulables, plafonnés à 1 par planète).
// Calibrés pour que le maître d'ascendant domine, que le maître du Soleil
// et les angulaires suivent, et que les luminaires gardent une base.
const W = {
  ascRuler:        0.45, // maître d'ascendant
  sunRuler:        0.22, // maître du signe solaire
  angular:         0.20, // en maison angulaire (1/4/7/10)
  conjAngle:       0.28, // à ≤ 5° de l'Ascendant ou du MC
  luminary:        0.16, // Soleil / Lune (base)
  tightAspectCore: 0.18, // aspect natal serré (<2°) impliquant un luminaire ou le maître
  tightAspect:     0.10, // aspect natal serré (<2°) sinon
  dignity:         0.10, // domicile ou exaltation
} as const;

const CONJ_ANGLE_ORB = 5;   // orbe conjonction à un angle
const TIGHT_ORB      = 2;   // seuil « aspect natal serré »
const TOP_THRESHOLD  = 0.25; // poids minimal pour figurer dans les points forts
const TOP_MAX        = 3;    // nombre de points forts remontés

const LUMINARIES = new Set(["sun", "moon"]);
const ANGULAR_HOUSES = new Set([1, 4, 7, 10]);

export interface NatalWeightRole {
  /** identifiant de rôle, langue-agnostique */
  key: "ascRuler" | "sunRuler" | "angular" | "conjAsc" | "conjMc" | "luminary" | "tightAspect" | "dignity";
  labelFr: string;
  labelEn: string;
}

export interface NatalWeightEntry {
  planet: string;
  /** poids total 0..1 (plafonné) */
  weight: number;
  roles: NatalWeightRole[];
}

export interface NatalWeightResult {
  /** poids par planète (uniquement celles qui ont au moins un rôle) */
  byPlanet: Record<string, NatalWeightEntry>;
  /** points forts triés par poids décroissant (le plus fort d'abord) */
  top: NatalWeightEntry[];
  /** planète maître d'ascendant, ou null si heure de naissance inconnue */
  chartRuler: string | null;
}

export interface NatalWeightInput {
  planets: Record<string, { longitude: number; signIdx?: number; degree?: number; house?: number | null }>;
  asc?: number | null;
  mc?: number | null;
  aspects?: Array<{ planet1?: string; planet2?: string; p1?: string; p2?: string; orb?: number }>;
  /** défaut true ; si false, les rôles dépendant des angles/maisons sont
   *  DÉSACTIVÉS (Ascendant/MC/maisons non fiables sans heure). */
  birthTimeKnown?: boolean;
}

function angularSep(a: number, b: number): number {
  let d = Math.abs(a - b) % 360;
  if (d > 180) d = 360 - d;
  return d;
}

function signOf(p: { longitude: number; signIdx?: number }): number {
  return p.signIdx ?? Math.floor(((p.longitude % 360) + 360) % 360 / 30);
}

/**
 * Calcule le poids natal de chaque point d'un thème.
 *
 * @param chart positions natales (planets/asc/mc/aspects) + birthTimeKnown.
 * @returns poids par planète, points forts triés, et maître d'ascendant.
 */
export function computeNatalWeight(chart: NatalWeightInput): NatalWeightResult {
  const timeKnown = chart.birthTimeKnown ?? true;
  const planets = chart.planets ?? {};

  const acc: Record<string, { weight: number; roles: NatalWeightRole[] }> = {};
  const add = (planet: string, delta: number, role: NatalWeightRole) => {
    if (!planet || !planets[planet]) return; // n'attribue qu'à des planètes présentes
    const e = acc[planet] ?? (acc[planet] = { weight: 0, roles: [] });
    e.weight += delta;
    if (!e.roles.some(r => r.key === role.key)) e.roles.push(role);
  };

  // 1. Maître d'ascendant (heure requise) + maître du signe solaire.
  let chartRuler: string | null = null;
  if (timeKnown && typeof chart.asc === "number") {
    const ascSign = Math.floor(((chart.asc % 360) + 360) % 360 / 30);
    chartRuler = TRADITIONAL_RULER[ascSign] ?? null;
    if (chartRuler) {
      add(chartRuler, W.ascRuler, { key: "ascRuler", labelFr: "maître d'ascendant", labelEn: "chart ruler" });
    }
  }
  const sun = planets["sun"];
  if (sun) {
    const sunRuler = TRADITIONAL_RULER[signOf(sun)];
    if (sunRuler) {
      add(sunRuler, W.sunRuler, { key: "sunRuler", labelFr: "maître du Soleil", labelEn: "ruler of the Sun" });
    }
  }

  // 2. Luminaires — base d'importance (indépendante de l'heure).
  for (const lum of LUMINARIES) {
    if (planets[lum]) add(lum, W.luminary, { key: "luminary", labelFr: "luminaire", labelEn: "luminary" });
  }

  // 3. Angularité + conjonction aux angles (heure requise).
  if (timeKnown) {
    for (const [key, p] of Object.entries(planets)) {
      if (!p || typeof p.longitude !== "number") continue;
      if (p.house != null && ANGULAR_HOUSES.has(p.house)) {
        add(key, W.angular, { key: "angular", labelFr: "angulaire", labelEn: "angular" });
      }
      if (typeof chart.asc === "number" && angularSep(p.longitude, chart.asc) <= CONJ_ANGLE_ORB) {
        add(key, W.conjAngle, { key: "conjAsc", labelFr: "conjoint à l'Ascendant", labelEn: "conjunct the Ascendant" });
      }
      if (typeof chart.mc === "number" && angularSep(p.longitude, chart.mc) <= CONJ_ANGLE_ORB) {
        add(key, W.conjAngle, { key: "conjMc", labelFr: "conjoint au Milieu du Ciel", labelEn: "conjunct the Midheaven" });
      }
    }
  }

  // 4. Aspects natals serrés (<2°) — les deux planètes gagnent du poids.
  //    Renforcé si l'aspect touche un luminaire ou le maître d'ascendant.
  for (const asp of chart.aspects ?? []) {
    if (typeof asp.orb !== "number" || asp.orb >= TIGHT_ORB) continue;
    const a = asp.planet1 ?? asp.p1;
    const b = asp.planet2 ?? asp.p2;
    if (!a || !b) continue;
    const core = LUMINARIES.has(a) || LUMINARIES.has(b) || a === chartRuler || b === chartRuler;
    const delta = core ? W.tightAspectCore : W.tightAspect;
    const role: NatalWeightRole = { key: "tightAspect", labelFr: "aspect natal serré", labelEn: "tight natal aspect" };
    add(a, delta, role);
    add(b, delta, role);
  }

  // 5. Dignité essentielle (domicile / exaltation) — planète à l'aise.
  for (const [key, p] of Object.entries(planets)) {
    if (!p || typeof p.longitude !== "number") continue;
    const dig = essentialDignity(key, signOf(p));
    if (dig && (dig.kind === "domicile" || dig.kind === "exaltation")) {
      add(key, W.dignity, { key: "dignity", labelFr: dig.labelFr, labelEn: dig.labelEn });
    }
  }

  // Assemblage : plafonne à 1, ordonne les rôles par poids implicite.
  const byPlanet: Record<string, NatalWeightEntry> = {};
  for (const [planet, e] of Object.entries(acc)) {
    byPlanet[planet] = { planet, weight: Math.min(1, Math.round(e.weight * 100) / 100), roles: e.roles };
  }

  const top = Object.values(byPlanet)
    .filter(e => e.weight >= TOP_THRESHOLD)
    .sort((x, y) => y.weight - x.weight)
    .slice(0, TOP_MAX);

  return { byPlanet, top, chartRuler };
}
