// ============================================================
// EVENT-HIERARCHY-V1 (chantier HORO-HIERARCHY-V1)
// ------------------------------------------------------------
// Score d'importance UNIQUE d'un événement céleste du jour, d'où toutes les
// surfaces tirent une vue (headline #1, Forces top-3, drivers de pôle, alertes…).
// Déterministe et pur. L'ORDRE reproduit le corpus ; les nombres sont des
// molettes — réglages consignés dans chantiers/HORO-HIERARCHY-V1.md §11, à
// garder alignés avec les constantes ci-dessous. `factors{}` renvoyé à chaque
// événement pour finetuner sur cas réels sans deviner.
//
//   importance = ( S + N + X + H + C ) × cadenceFit   (+ garde-fou éclipse)
//
// Convention planète : clés EN MINUSCULES ("sun","mars",…), homogène avec
// natal-weight.byPlanet et les profections.
// ============================================================

export type EventCategory =
  | "slowIngress" | "lunation" | "lunationQuarter" | "station" | "eclipse"
  | "slowAspect" | "fastIngress" | "fastAspect" | "retro"
  | "moonAspect" | "moonSign" | "void";

export type Cadence = "day" | "week" | "month" | "year";
export type Tone = "harmony" | "tension" | "neutral";
export type Phase = "applying" | "exact" | "separating";

// ── S : strate de type (0–40) · corpus règle 1 (hiérarchie maîtresse) ──
export const CATEGORY_S: Record<EventCategory, number> = {
  slowIngress: 40,
  lunation: 36,
  station: 34,
  eclipse: 34,       // bridée, cf. ECLIPSE_CAP
  slowAspect: 30,
  fastIngress: 24,
  fastAspect: 22,
  lunationQuarter: 20,
  retro: 18,
  moonAspect: 16,
  moonSign: 10,
  void: 10,
};

// ── cadenceFit : filtre éliminatoire (×0 à 1) · corpus règle 2 ──
// « La Lune ne justifie jamais l'année ; Saturne jamais le jour. »
export const CADENCE_FIT: Record<EventCategory, Record<Cadence, number>> = {
  moonAspect:      { day: 1,    week: 1,   month: 0,   year: 0 },
  moonSign:        { day: 1,    week: 1,   month: 0,   year: 0 },
  void:            { day: 1,    week: 1,   month: 0,   year: 0 },
  fastAspect:      { day: 1,    week: 1,   month: 0.8, year: 0 },
  station:         { day: 1,    week: 1,   month: 1,   year: 0.5 },
  retro:           { day: 1,    week: 1,   month: 1,   year: 0.5 },
  lunation:        { day: 1,    week: 1,   month: 1,   year: 0.3 },
  lunationQuarter: { day: 1,    week: 1,   month: 1,   year: 0.3 },
  fastIngress:     { day: 0.4,  week: 0.7, month: 1,   year: 0.6 },
  slowAspect:      { day: 0.5,  week: 0.6, month: 0.8, year: 1 },
  slowIngress:     { day: 0.25, week: 0.4, month: 0.6, year: 1 },
  eclipse:         { day: 0.5,  week: 0.6, month: 0.7, year: 0.7 },
};

// ── caps des autres composantes (les molettes de dosage relatif) ──
export const N_MAX = 25;                       // poids du point natal (× natalWeight 0..1)
export const H_TONE: Record<Tone, number> = { tension: 10, harmony: 7, neutral: 3 };
export const C_YEARLORD = 15;                  // convergence : yearLord touché
export const C_PROFECTED = 10;                 // convergence : maison/signe profecté
export const ECLIPSE_CAP_FACTOR = 0.7;         // éclipse ≤ 0,7 × lunaison équivalente

// X : bande d'exactitude par orbe (degrés, ou proxy temporel pour événements datés).
export function orbBand(orbDeg: number | undefined): number {
  if (orbDeg == null) return 0;
  const o = Math.abs(orbDeg);
  if (o <= 0.5) return 20;
  if (o <= 1)   return 16;
  if (o <= 3)   return 10;
  if (o <= 6)   return 4;
  return 0;
}

export interface CelestialEventInput {
  id?: string;
  category: EventCategory;
  transiting?: string;    // clé planète transitante (minuscule)
  natalTarget?: string;   // clé point natal touché (pour N + convergence)
  natalHouse?: number;    // 1..12, maison natale de la cible (convergence profection)
  ingressSign?: number;   // 0..11 (convergence profection sur ingrès)
  tone?: Tone;
  orbDeg?: number;        // exactitude (aspects) / proxy temporel (datés)
  phase?: Phase;
  label?: string;         // libellé humain (facultatif, transporté tel quel)
  variant?: string;       // nuance du type, transportée telle quelle et
                          // indépendante de la locale : "retrograde" | "direct"
                          // (stations), "new" | "full" | … (lunaisons).
  date?: string;          // "YYYY-MM-DD" de l'événement daté (ingrès, station,
                          // lunaison, éclipse) — transporté tel quel, sert à
                          // l'affichage (« depuis le 13 juillet »).
}

export interface RankContext {
  cadence: Cadence;
  natalWeight?: Record<string, number>;   // 0..1 par point natal (computeNatalWeight.byPlanet)
  profection?: { yearLord: string; profectedHouse: number; profectedSign: number } | null;
}

export interface EventFactors {
  category: EventCategory;
  S: number; N: number; X: number; H: number; C: number; cadenceFit: number;
}
export interface RankedEvent extends CelestialEventInput {
  importance: number;
  factors: EventFactors;
}

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
const round1  = (n: number) => Math.round(n * 10) / 10;

function convergence(ev: CelestialEventInput, ctx: RankContext): number {
  const p = ctx.profection;
  if (!p) return 0;
  if (ev.transiting === p.yearLord || ev.natalTarget === p.yearLord) return C_YEARLORD;
  if ((ev.natalHouse != null && ev.natalHouse === p.profectedHouse)
   || (ev.ingressSign != null && ev.ingressSign === p.profectedSign)) return C_PROFECTED;
  return 0;
}

// Score d'un événement : importance + trace auditable.
export function scoreEvent(ev: CelestialEventInput, ctx: RankContext): { importance: number; factors: EventFactors } {
  const S = CATEGORY_S[ev.category];
  const N = ev.natalTarget ? N_MAX * clamp01(ctx.natalWeight?.[ev.natalTarget] ?? 0) : 0;
  const X = orbBand(ev.orbDeg) * (ev.phase === "separating" ? 0.5 : 1);
  const H = H_TONE[ev.tone ?? "neutral"];
  const C = convergence(ev, ctx);

  const cadenceFit = CADENCE_FIT[ev.category][ctx.cadence];
  let imp = (S + N + X + H + C) * cadenceFit;

  // Garde-fou éclipse : jamais au-dessus d'une lunaison équivalente (× 0,7).
  if (ev.category === "eclipse") {
    const lunationRef = (CATEGORY_S.lunation + N + X + H + C) * cadenceFit * ECLIPSE_CAP_FACTOR;
    imp = Math.min(imp, lunationRef);
  }

  const factors: EventFactors = { category: ev.category, S, N: round1(N), X: round1(X), H, C, cadenceFit };
  return { importance: Math.round(imp), factors };
}

// Classe les événements du jour par importance décroissante (déterministe).
// Départage : X puis S (les plus exacts/structurants d'abord à importance égale).
export function rankDayEvents(events: CelestialEventInput[], ctx: RankContext): RankedEvent[] {
  return events
    .map(ev => {
      const { importance, factors } = scoreEvent(ev, ctx);
      return { ...ev, importance, factors };
    })
    .sort((a, b) =>
      b.importance - a.importance
      || b.factors.X - a.factors.X
      || b.factors.S - a.factors.S,
    );
}
