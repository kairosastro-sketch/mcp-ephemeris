// ============================================================
// planting-calendar.ts — PLANTING-CALENDAR-V1
// ------------------------------------------------------------
// Calendrier de plantation POTAGER + ORNEMENT pour la France
// (climat tempéré, zone ~7-8). Source de vérité déterministe qui
// remplace les conseils de saison approximatifs de la carte
// « Au jardin » : au lieu de « semez des haricots » en plein été,
// la carte lit les VRAIS mois d'action de chaque espèce.
//
// Chaque entrée porte sa catégorie biodynamique (racine / feuille /
// fleur / fruit) — la même que le « type de jour » lunaire — donc le
// filtrage par jour lunaire est immédiat.
//
// Mois en base 1 (1 = janvier … 12 = décembre). Les plages qui
// enjambent l'année (ex. récolte du poireau 9→3) sont gérées par R().
//
// ⚠️ Contenu agronomique : mois indicatifs pour la France métropolitaine.
// À affiner/étendre en PR (c'est une donnée curée, pas une vérité figée).
// ============================================================

export type GardenCategory = "root" | "leaf" | "flower" | "fruit";

export interface PlantingEntry {
  key: string;
  fr: string;
  en: string;
  category: GardenCategory;
  /** Semis sous abri / au chaud (châssis, serre, intérieur). */
  sowUnder?: number[];
  /** Semis en pleine terre / en place. */
  sow?: number[];
  /** Plantation / repiquage de plants (ou bulbes pour les fleurs). */
  plant?: number[];
  /** Récolte (légumes) ou floraison / cueillette (fleurs). */
  harvest?: number[];
}

/** Plage de mois inclusive, enjambant l'année si b < a (ex. R(9,3)). */
function R(a: number, b: number): number[] {
  const out: number[] = [];
  let m = a;
  for (let i = 0; i < 12; i++) {
    out.push(m);
    if (m === b) break;
    m = m === 12 ? 1 : m + 1;
  }
  return out;
}

// ── LÉGUMES ───────────────────────────────────────────────────
const VEGETABLES: PlantingEntry[] = [
  // Racines / bulbes
  { key: "carrot",    fr: "carottes",     en: "carrots",       category: "root", sow: R(3, 7), harvest: R(6, 11) },
  { key: "radish",    fr: "radis",        en: "radishes",      category: "root", sow: R(3, 9), harvest: R(4, 10) },
  { key: "beetroot",  fr: "betteraves",   en: "beetroot",      category: "root", sow: R(4, 6), harvest: R(7, 11) },
  { key: "turnip",    fr: "navets",       en: "turnips",       category: "root", sow: R(3, 9), harvest: R(5, 11) },
  { key: "parsnip",   fr: "panais",       en: "parsnips",      category: "root", sow: R(3, 5), harvest: R(10, 2) },
  { key: "potato",    fr: "pommes de terre", en: "potatoes",   category: "root", plant: R(3, 5), harvest: R(6, 9) },
  { key: "onion",     fr: "oignons",      en: "onions",        category: "root", sow: R(2, 4), plant: R(3, 4), harvest: R(7, 9) },
  { key: "garlic",    fr: "ail",          en: "garlic",        category: "root", plant: [10, 11, 12, 2, 3], harvest: R(6, 7) },
  { key: "shallot",   fr: "échalotes",    en: "shallots",      category: "root", plant: R(10, 3), harvest: R(6, 7) },
  { key: "celeriac",  fr: "céleri-rave",  en: "celeriac",      category: "root", sowUnder: R(3, 4), plant: R(5, 6), harvest: R(9, 11) },
  { key: "jerusalem_artichoke", fr: "topinambours", en: "Jerusalem artichokes", category: "root", plant: R(2, 4), harvest: R(10, 3) },
  { key: "salsify",   fr: "salsifis",     en: "salsify",       category: "root", sow: R(4, 5), harvest: R(10, 2) },

  // Feuilles
  { key: "lettuce",   fr: "salades",      en: "lettuces",      category: "leaf", sowUnder: R(2, 3), sow: R(3, 9), harvest: R(4, 11) },
  { key: "spinach",   fr: "épinards",     en: "spinach",       category: "leaf", sow: [3, 4, 8, 9], harvest: R(10, 6) },
  { key: "leek",      fr: "poireaux",     en: "leeks",         category: "leaf", sow: R(2, 4), plant: R(6, 8), harvest: R(9, 3) },
  { key: "chard",     fr: "blettes",      en: "chard",         category: "leaf", sow: R(4, 6), harvest: R(7, 11) },
  { key: "lambs_lettuce", fr: "mâche",    en: "lamb's lettuce", category: "leaf", sow: R(8, 9), harvest: R(10, 3) },
  { key: "cabbage",   fr: "choux pommés", en: "cabbages",      category: "leaf", sowUnder: R(3, 4), plant: R(5, 7), harvest: R(9, 2) },
  { key: "kale",      fr: "chou frisé",   en: "kale",          category: "leaf", sow: R(4, 6), plant: R(6, 7), harvest: R(10, 2) },
  { key: "brussels",  fr: "choux de Bruxelles", en: "Brussels sprouts", category: "leaf", sowUnder: R(3, 4), plant: R(5, 6), harvest: R(10, 2) },
  { key: "rocket",    fr: "roquette",     en: "rocket",        category: "leaf", sow: R(3, 9), harvest: R(4, 10) },
  { key: "parsley",   fr: "persil",       en: "parsley",       category: "leaf", sow: R(3, 7), harvest: R(5, 11) },
  { key: "chicory",   fr: "endives",      en: "chicory",       category: "leaf", sow: R(5, 6), harvest: R(10, 2) },
  { key: "fennel",    fr: "fenouil",      en: "fennel",        category: "leaf", sow: R(5, 7), harvest: R(8, 11) },
  { key: "basil",     fr: "basilic",      en: "basil",         category: "leaf", sowUnder: R(3, 4), plant: [5], harvest: R(6, 9) },
  { key: "chives",    fr: "ciboulette",   en: "chives",        category: "leaf", plant: R(3, 5), harvest: R(4, 10) },
  { key: "sorrel",    fr: "oseille",      en: "sorrel",        category: "leaf", sow: R(3, 5), harvest: R(5, 10) },

  // Fleurs (comestibles / inflorescences)
  { key: "cauliflower", fr: "choux-fleurs", en: "cauliflowers", category: "flower", sowUnder: R(3, 4), plant: R(5, 6), harvest: R(9, 11) },
  { key: "broccoli",  fr: "brocolis",     en: "broccoli",      category: "flower", sow: R(3, 5), plant: R(5, 6), harvest: R(8, 11) },
  { key: "artichoke", fr: "artichauts",   en: "artichokes",    category: "flower", plant: R(3, 4), harvest: R(6, 9) },

  // Fruits (légumes-fruits)
  { key: "tomato",    fr: "tomates",      en: "tomatoes",      category: "fruit", sowUnder: R(2, 4), plant: [5], harvest: R(7, 10) },
  { key: "courgette", fr: "courgettes",   en: "courgettes",    category: "fruit", sowUnder: R(3, 4), sow: [5], plant: R(5, 6), harvest: R(6, 10) },
  { key: "cucumber",  fr: "concombres",   en: "cucumbers",     category: "fruit", sowUnder: R(3, 4), plant: R(5, 6), harvest: R(7, 9) },
  { key: "gherkin",   fr: "cornichons",   en: "gherkins",      category: "fruit", sow: [5], harvest: R(7, 9) },
  { key: "squash",    fr: "courges",      en: "squash",        category: "fruit", sowUnder: [4], sow: [5], harvest: R(9, 11) },
  { key: "green_bean", fr: "haricots verts", en: "green beans", category: "fruit", sow: R(5, 7), harvest: R(7, 10) },
  { key: "shell_bean", fr: "haricots à écosser", en: "shelling beans", category: "fruit", sow: R(5, 6), harvest: R(8, 10) },
  { key: "pea",       fr: "petits pois",  en: "peas",          category: "fruit", sow: [2, 3, 4, 10, 11], harvest: R(5, 7) },
  { key: "broad_bean", fr: "fèves",       en: "broad beans",   category: "fruit", sow: [2, 3, 4, 10, 11], harvest: R(5, 7) },
  { key: "pepper",    fr: "poivrons",     en: "peppers",       category: "fruit", sowUnder: R(2, 3), plant: [5], harvest: R(7, 10) },
  { key: "eggplant",  fr: "aubergines",   en: "eggplants",     category: "fruit", sowUnder: R(2, 3), plant: [5], harvest: R(7, 10) },
  { key: "chilli",    fr: "piments",      en: "chillies",      category: "fruit", sowUnder: R(2, 3), plant: [5], harvest: R(8, 10) },
  { key: "melon",     fr: "melons",       en: "melons",        category: "fruit", sowUnder: R(3, 4), plant: [5], harvest: R(7, 9) },
  { key: "sweetcorn", fr: "maïs doux",    en: "sweetcorn",     category: "fruit", sow: R(4, 6), harvest: R(8, 10) },
  { key: "strawberry", fr: "fraises",     en: "strawberries",  category: "fruit", plant: [3, 4, 8, 9], harvest: R(5, 7) },
];

// ── FLEURS D'ORNEMENT ─────────────────────────────────────────
// harvest = floraison / cueillette (l'« intérêt aérien » de la fleur).
const FLOWERS: PlantingEntry[] = [
  // Annuelles (semis)
  { key: "cosmos",     fr: "cosmos",           en: "cosmos",          category: "flower", sow: R(4, 6), harvest: R(7, 10) },
  { key: "zinnia",     fr: "zinnias",          en: "zinnias",         category: "flower", sowUnder: R(3, 4), sow: [5], harvest: R(7, 10) },
  { key: "calendula",  fr: "soucis",           en: "marigolds (calendula)", category: "flower", sow: R(3, 6), harvest: R(5, 10) },
  { key: "nasturtium", fr: "capucines",        en: "nasturtiums",     category: "flower", sow: R(4, 6), harvest: R(6, 10) },
  { key: "sunflower",  fr: "tournesols",       en: "sunflowers",      category: "flower", sow: R(4, 6), harvest: R(7, 9) },
  { key: "tagetes",    fr: "œillets d'Inde",   en: "French marigolds", category: "flower", sowUnder: R(3, 4), plant: [5], harvest: R(6, 10) },
  { key: "sweet_pea",  fr: "pois de senteur",  en: "sweet peas",      category: "flower", sow: R(2, 4), harvest: R(6, 9) },
  { key: "cornflower", fr: "bleuets",          en: "cornflowers",     category: "flower", sow: [3, 4, 5, 9], harvest: R(6, 8) },
  { key: "poppy",      fr: "coquelicots",      en: "poppies",         category: "flower", sow: [3, 4, 5, 9], harvest: R(5, 7) },
  { key: "nigella",    fr: "nigelles",         en: "love-in-a-mist",  category: "flower", sow: [3, 4, 5, 9], harvest: R(6, 8) },
  { key: "aster",      fr: "reines-marguerites", en: "asters",        category: "flower", sow: R(4, 5), harvest: R(8, 10) },

  // Bisannuelles
  { key: "hollyhock",  fr: "roses trémières",  en: "hollyhocks",      category: "flower", sow: R(5, 7), harvest: R(6, 8) },
  { key: "foxglove",   fr: "digitales",        en: "foxgloves",       category: "flower", sow: R(5, 7), harvest: R(6, 7) },
  { key: "forget_me_not", fr: "myosotis",      en: "forget-me-nots",  category: "flower", sow: R(6, 7), harvest: R(3, 5) },
  { key: "pansy",      fr: "pensées",          en: "pansies",         category: "flower", sow: R(6, 8), plant: [9, 10, 3], harvest: [3, 4, 5, 10, 11] },

  // Vivaces / bulbes (plantation)
  { key: "dahlia",     fr: "dahlias",          en: "dahlias",         category: "flower", plant: R(4, 5), harvest: R(7, 10) },
  { key: "gladiolus",  fr: "glaïeuls",         en: "gladioli",        category: "flower", plant: R(3, 6), harvest: R(7, 9) },
  { key: "tulip",      fr: "tulipes",          en: "tulips",          category: "flower", plant: R(10, 12), harvest: R(3, 5) },
  { key: "daffodil",   fr: "narcisses",        en: "daffodils",       category: "flower", plant: R(9, 11), harvest: R(3, 4) },
  { key: "crocus",     fr: "crocus",           en: "crocuses",        category: "flower", plant: R(9, 11), harvest: R(2, 3) },
  { key: "hyacinth",   fr: "jacinthes",        en: "hyacinths",       category: "flower", plant: R(9, 11), harvest: R(3, 4) },
  { key: "lily",       fr: "lys",              en: "lilies",          category: "flower", plant: R(10, 4), harvest: R(6, 8) },
  { key: "peony",      fr: "pivoines",         en: "peonies",         category: "flower", plant: R(9, 11), harvest: R(5, 6) },
  { key: "iris",       fr: "iris",             en: "irises",          category: "flower", plant: R(7, 9), harvest: R(5, 6) },
  { key: "lily_valley", fr: "muguet",          en: "lily of the valley", category: "flower", plant: R(10, 11), harvest: [5] },
  { key: "rose",       fr: "rosiers",          en: "roses",           category: "flower", plant: [11, 12, 1, 2, 3], harvest: R(5, 10) },
  { key: "lavender",   fr: "lavande",          en: "lavender",        category: "flower", plant: [3, 4, 5, 9, 10], harvest: R(6, 8) },
  { key: "chrysanthemum", fr: "chrysanthèmes", en: "chrysanthemums",  category: "flower", plant: R(5, 6), harvest: R(9, 11) },
];

export const PLANTING_CALENDAR: PlantingEntry[] = [...VEGETABLES, ...FLOWERS];

// ── Requête ───────────────────────────────────────────────────

export interface PlantingForMonth {
  /** À récolter (légumes) / en fleurs (fleurs) ce mois, pour la catégorie. */
  harvest: string[];
  /** À semer ou planter ce mois, pour la catégorie. */
  sowPlant: string[];
}

/**
 * Espèces à récolter et à semer/planter pour un `month` (1-12) et une
 * `category` (type de jour lunaire) donnés. On limite à `max` noms pour
 * garder une carte lisible. Noms localisés (fr/en).
 */
export function plantingForMonth(
  month: number,
  category: GardenCategory,
  locale: string = "fr",
  max: number = 5,
): PlantingForMonth {
  const isEn = locale === "en";
  const name = (e: PlantingEntry) => (isEn ? e.en : e.fr);

  const inCat = PLANTING_CALENDAR.filter((e) => e.category === category);

  const harvest = inCat
    .filter((e) => e.harvest?.includes(month))
    .map(name)
    .slice(0, max);

  const sowPlant = inCat
    .filter((e) =>
      (e.sow?.includes(month) ?? false) ||
      (e.sowUnder?.includes(month) ?? false) ||
      (e.plant?.includes(month) ?? false),
    )
    .map(name)
    .slice(0, max);

  return { harvest, sowPlant };
}

// PLANTING-CALENDAR-V1
