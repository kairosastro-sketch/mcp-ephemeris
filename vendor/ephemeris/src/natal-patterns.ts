// ============================================================
// natal-patterns.ts — Configurations (NATAL-PATTERNS-V1 / Chantier 3)
// ------------------------------------------------------------
// Détection déterministe des MOTIFS multi-planètes d'un thème :
//   • stellium      — ≥3 planètes dans un même signe (ou une même maison)
//   • grand trigone — 3 planètes en trigone mutuel (souvent même élément)
//   • T-carré       — opposition + 2 carrés vers une planète focale (apex)
//   • grande croix  — 2 oppositions dont les 4 planètes se carrent
//   • yod           — sextile + 2 quinconces vers une planète focale (apex)
//
// + activation par transit : quand un transit touche ≥2 membres d'un motif
//   (ou son apex), le motif est « activé en bloc » — un événement à remonter
//   comme UN tout, pas comme N aspects séparés.
//
// Module pur (aucune sortie LLM, aucun I/O) : injecté en fait déterministe
// dans le contexte des prompts. Orbes volontairement SERRÉS — on préfère
// rater un motif limite que sur-détecter (bruit = perte de sens).
//
// Convention d'index de signe : 0 = Bélier … 11 = Poissons.
// Élément d'un signe = signIdx % 4 (0 feu, 1 terre, 2 air, 3 eau).
// ============================================================

// Les 10 corps majeurs : seuls retenus pour les motifs (astéroïdes/nœuds =
// bruit dans une figure). Ordre = ordre d'affichage stable.
const MAJORS = ["sun", "moon", "mercury", "venus", "mars", "jupiter", "saturn", "uranus", "neptune", "pluto"] as const;

// Orbes des figures (degrés). Serrés par choix — cf. en-tête.
const ORB = {
  grandTrine: 8,
  square:     7,  // T-carré / grande croix
  opposition: 7,
  yodSextile: 4,
  yodQuincunx: 3,
} as const;

const STELLIUM_MIN = 3;

export type PatternKind = "stellium" | "grandTrine" | "tSquare" | "grandCross" | "yod";

export interface NatalPattern {
  kind: PatternKind;
  /** membres du motif (clés planète). Pour tSquare/yod, l'apex est aussi dans `apex`. */
  planets: string[];
  /** planète focale (T-carré, yod). */
  apex?: string;
  /** stellium : signe (0-11) ou maison (1-12) concentrant les planètes. */
  signIdx?: number;
  house?: number;
  /** stellium : mode de regroupement. */
  by?: "sign" | "house";
  /** grand trigone : élément commun (0-3) si les 3 planètes le partagent. */
  element?: number;
  /** descripteur de type, langue-agnostique (les noms de planètes sont
   *  composés côté appelant qui dispose des libellés). */
  typeFr: string;
  typeEn: string;
}

interface PatternInput {
  planets: Record<string, { longitude: number; signIdx?: number; house?: number | null }>;
  birthTimeKnown?: boolean;
}

function sep(a: number, b: number): number {
  let d = Math.abs(a - b) % 360;
  if (d > 180) d = 360 - d;
  return d;
}
function isAspect(a: number, b: number, angle: number, orb: number): boolean {
  return Math.abs(sep(a, b) - angle) <= orb;
}
function signOf(p: { longitude: number; signIdx?: number }): number {
  return p.signIdx ?? Math.floor(((p.longitude % 360) + 360) % 360 / 30);
}
const ELEMENT_FR = ["Feu", "Terre", "Air", "Eau"];
const ELEMENT_EN = ["Fire", "Earth", "Air", "Water"];

/**
 * Détecte les configurations d'un thème natal.
 * Retourne les motifs MAXIMAUX (une grande croix supprime ses T-carrés
 * internes ; un stellium de 4 n'est pas re-listé en sous-groupes de 3).
 */
export function detectNatalPatterns(input: PatternInput): NatalPattern[] {
  const timeKnown = input.birthTimeKnown ?? true;
  // Ne garde que les majeurs réellement présents, avec une longitude valide.
  const bodies = MAJORS.filter(k => {
    const p = input.planets?.[k];
    return p && typeof p.longitude === "number";
  });
  const lon = (k: string) => input.planets[k]!.longitude;

  const out: NatalPattern[] = [];

  // ── 1. Stelliums (par signe, et par maison si l'heure est connue) ──
  const bySign = new Map<number, string[]>();
  for (const k of bodies) {
    const s = signOf(input.planets[k]!);
    (bySign.get(s) ?? bySign.set(s, []).get(s)!).push(k);
  }
  for (const [s, members] of bySign) {
    if (members.length >= STELLIUM_MIN) {
      out.push({
        kind: "stellium", by: "sign", signIdx: s, planets: members,
        typeFr: "stellium", typeEn: "stellium",
      });
    }
  }
  if (timeKnown) {
    const byHouse = new Map<number, string[]>();
    for (const k of bodies) {
      const h = input.planets[k]!.house;
      if (h != null) (byHouse.get(h) ?? byHouse.set(h, []).get(h)!).push(k);
    }
    for (const [h, members] of byHouse) {
      if (members.length >= STELLIUM_MIN) {
        // Évite le doublon si ces mêmes planètes sont déjà un stellium de signe.
        const sameAsSign = out.some(p =>
          p.kind === "stellium" && p.by === "sign" &&
          p.planets.length === members.length &&
          members.every(m => p.planets.includes(m)));
        if (!sameAsSign) {
          out.push({
            kind: "stellium", by: "house", house: h, planets: members,
            typeFr: "stellium", typeEn: "stellium",
          });
        }
      }
    }
  }

  // ── 2. Grands trigones (triplets en trigone mutuel) ──
  const grandTrines: string[][] = [];
  for (let i = 0; i < bodies.length; i++)
    for (let j = i + 1; j < bodies.length; j++)
      for (let k = j + 1; k < bodies.length; k++) {
        const [a, b, c] = [bodies[i]!, bodies[j]!, bodies[k]!];
        if (isAspect(lon(a), lon(b), 120, ORB.grandTrine) &&
            isAspect(lon(b), lon(c), 120, ORB.grandTrine) &&
            isAspect(lon(a), lon(c), 120, ORB.grandTrine)) {
          const els = [a, b, c].map(x => signOf(input.planets[x]!) % 4);
          const element = els.every(e => e === els[0]) ? els[0] : undefined;
          grandTrines.push([a, b, c]);
          out.push({
            kind: "grandTrine", planets: [a, b, c], element,
            typeFr: element != null ? `grand trigone de ${ELEMENT_FR[element]}` : "grand trigone",
            typeEn: element != null ? `grand trine in ${ELEMENT_EN[element]}` : "grand trine",
          });
        }
      }

  // ── 3. Oppositions (base des T-carrés / grandes croix) ──
  const opps: Array<[string, string]> = [];
  for (let i = 0; i < bodies.length; i++)
    for (let j = i + 1; j < bodies.length; j++)
      if (isAspect(lon(bodies[i]!), lon(bodies[j]!), 180, ORB.opposition))
        opps.push([bodies[i]!, bodies[j]!]);

  const squares = (x: string, y: string) => isAspect(lon(x), lon(y), 90, ORB.square);

  // ── 4. Grandes croix (2 oppositions dont les 4 planètes se carrent) ──
  const crossSets: Set<string>[] = [];
  for (let i = 0; i < opps.length; i++)
    for (let j = i + 1; j < opps.length; j++) {
      const [a, b] = opps[i]!, [c, d] = opps[j]!;
      const four = [a, b, c, d];
      if (new Set(four).size !== 4) continue;
      // les 4 carrés croisés (a-c, a-d, b-c, b-d)
      if (squares(a, c) && squares(a, d) && squares(b, c) && squares(b, d)) {
        crossSets.push(new Set(four));
        out.push({ kind: "grandCross", planets: four, typeFr: "grande croix", typeEn: "grand cross" });
      }
    }

  // ── 5. T-carrés (opposition + apex carré aux deux), hors grandes croix ──
  for (const [a, b] of opps) {
    for (const c of bodies) {
      if (c === a || c === b) continue;
      if (squares(a, c) && squares(b, c)) {
        // Supprime si {a,b,c} est déjà couvert par une grande croix.
        if (crossSets.some(s => s.has(a) && s.has(b) && s.has(c))) continue;
        out.push({ kind: "tSquare", planets: [a, b, c], apex: c, typeFr: "T-carré", typeEn: "T-square" });
      }
    }
  }

  // ── 6. Yods (sextile + apex quinconce aux deux) ──
  for (let i = 0; i < bodies.length; i++)
    for (let j = i + 1; j < bodies.length; j++) {
      const a = bodies[i]!, b = bodies[j]!;
      if (!isAspect(lon(a), lon(b), 60, ORB.yodSextile)) continue;
      for (const c of bodies) {
        if (c === a || c === b) continue;
        if (isAspect(lon(a), lon(c), 150, ORB.yodQuincunx) &&
            isAspect(lon(b), lon(c), 150, ORB.yodQuincunx)) {
          out.push({ kind: "yod", planets: [a, b, c], apex: c, typeFr: "yod", typeEn: "yod" });
        }
      }
    }

  return out;
}

// ──────────────────────────────────────────────────────────
// Activation par transit
// ──────────────────────────────────────────────────────────

export interface ActivatedPattern {
  pattern: NatalPattern;
  /** membres du motif touchés par un transit cette période. */
  hitPlanets: string[];
  /** true si l'apex (T-carré/yod) est touché — activation la plus forte. */
  apexHit: boolean;
}

interface MinimalTransitAspect { natalPlanet: string }

/**
 * Détecte les motifs activés EN BLOC : un motif dont ≥2 membres (ou l'apex)
 * sont touchés par un transit de la période. Trié par nombre de membres
 * touchés décroissant (le plus « allumé » d'abord).
 *
 * @param patterns motifs natals (cf. detectNatalPatterns).
 * @param transitAspects aspects transit→natal de la période (seul `natalPlanet` est lu).
 */
export function activatedPatterns(
  patterns: NatalPattern[],
  transitAspects: MinimalTransitAspect[],
): ActivatedPattern[] {
  const hitNatal = new Set(transitAspects.map(a => a.natalPlanet));
  const activated: ActivatedPattern[] = [];
  for (const pattern of patterns) {
    const hitPlanets = pattern.planets.filter(p => hitNatal.has(p));
    const apexHit = pattern.apex != null && hitNatal.has(pattern.apex);
    // Activé si ≥2 membres touchés, OU l'apex d'un T-carré/yod touché.
    if (hitPlanets.length >= 2 || apexHit) {
      activated.push({ pattern, hitPlanets, apexHit });
    }
  }
  return activated.sort((x, y) =>
    Number(y.apexHit) - Number(x.apexHit) || y.hitPlanets.length - x.hitPlanets.length);
}
