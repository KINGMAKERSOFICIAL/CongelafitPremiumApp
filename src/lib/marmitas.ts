/**
 * "Marmitas da semana": a pessoa escolhe poucas receitas que congelam bem, o app as repete
 * pelos dias da semana e calcula quantas vezes cozinhar. É o "cozinhe uma vez e congele".
 * Funções puras: quem guarda o plano e a lista de compras são os hooks.
 */
import { addDays, startOfWeek, weekdayIndex } from './dates';
import { freezeRuleFor } from './freezer';
import { addTo, hash, isMealMain, mulberry32, recipesIn, weekDays, type Plan, type Slot } from './planner';
import type { Recipe, Rende } from '../types';

/** Categorias de prato principal que costumam ir bem ao freezer. */
export const MARMITA_CATS = [
  'aves',
  'carnes',
  'almoco-para-congelar',
  'sufles-e-tortas',
  'peixes-e-frutos-do-mar',
  'sopas-caldos-e-cremes',
  'pizzas-e-massas',
] as const;

/** Refeições que podem receber marmita (o café e o lanche ficam livres). */
export const MARMITA_SLOTS: { id: Extract<Slot, 'almoco' | 'jantar'>; name: string }[] = [
  { id: 'almoco', name: 'Almoço' },
  { id: 'jantar', name: 'Jantar' },
];

export const MIN_PICKS = 1;
export const MAX_PICKS = 5;
export const DEFAULT_PICKS = 3;
export const MIN_PEOPLE = 1;
export const MAX_PEOPLE = 8;
export const DEFAULT_PEOPLE = 2;

/**
 * Serve como marmita: rende porções, congela bem pela regra do freezer, é prato de refeição
 * (não base nem acompanhamento de poucas calorias) e está numa categoria de prato principal.
 */
export function isMarmita(r: Recipe): boolean {
  return (
    r.basis === 'porção' &&
    (MARMITA_CATS as readonly string[]).includes(r.cat) &&
    isMealMain(r) &&
    freezeRuleFor(r).verdict === 'ok'
  );
}

export function marmitaCandidates(recipes: readonly Recipe[]): Recipe[] {
  return recipes.filter(isMarmita);
}

/** Quantas vezes cozinhar a receita para as refeições da semana (nunca menos que 1). */
export function batchesFor(appearances: number, people: number, rende: Pick<Rende, 'n'> | null): number {
  const per = rende && rende.n > 0 ? rende.n : 1;
  const meals = Math.max(0, Math.floor(appearances)) * Math.max(MIN_PEOPLE, Math.floor(people) || MIN_PEOPLE);
  return Math.max(1, Math.ceil(meals / per));
}

export function clampPeople(n: unknown): number {
  const v = typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : DEFAULT_PEOPLE;
  return Math.min(MAX_PEOPLE, Math.max(MIN_PEOPLE, v));
}

export interface SuggestOptions {
  recipes: readonly Recipe[];
  count?: number;
  /** Receitas já escolhidas ou a evitar. */
  exclude?: readonly string[];
  favorites?: readonly string[];
  /** Mesmo texto = mesma sugestão. */
  seed?: string;
}

/**
 * Sugere receitas variadas (uma categoria por vez, sem três frangos seguidos).
 * As favoritas têm um empurrão, mas nunca viram a lista inteira.
 */
export function suggestMarmitas(o: SuggestOptions): Recipe[] {
  const want = Math.max(0, Math.min(o.count ?? DEFAULT_PICKS, MAX_PICKS));
  const rng = mulberry32(hash(`marmitas|${o.seed ?? ''}`));
  const skip = new Set(o.exclude ?? []);
  const fav = new Set(o.favorites ?? []);
  const byCat = new Map<string, Recipe[]>();
  for (const r of o.recipes) {
    if (skip.has(r.id) || !isMarmita(r)) continue;
    (byCat.get(r.cat) ?? byCat.set(r.cat, []).get(r.cat)!).push(r);
  }
  const cats = MARMITA_CATS.filter((c) => byCat.has(c));
  if (!cats.length) return [];
  const start = Math.floor(rng() * cats.length);
  const out: Recipe[] = [];
  for (let i = 0; out.length < want && i < cats.length * 4; i++) {
    const pool = byCat.get(cats[(start + i) % cats.length]) ?? [];
    const left = pool.filter((r) => !out.includes(r));
    if (!left.length) continue;
    const favs = left.filter((r) => fav.has(r.id));
    const from = favs.length && rng() < 0.5 ? favs : left;
    out.push(from[Math.floor(rng() * from.length)]);
  }
  return out;
}

/** Troca uma receita por outra de uma categoria parecida, que ainda não foi escolhida. */
export function swapMarmita(recipes: readonly Recipe[], current: Recipe, picks: readonly string[], seed: string): Recipe | null {
  const taken = [...picks];
  const sameCat = suggestMarmitas({
    recipes: recipes.filter((r) => r.cat === current.cat),
    count: 1,
    exclude: taken,
    seed,
  });
  if (sameCat[0]) return sameCat[0];
  return suggestMarmitas({ recipes, count: 1, exclude: taken, seed })[0] ?? null;
}

export interface FillOptions {
  weekStart: string;
  /** Receitas escolhidas (ids), na ordem de rodízio. */
  picks: readonly string[];
  slots: readonly Slot[];
  /** Não preenche dias anteriores a esta data. */
  fromDate?: string;
}

export interface Filled {
  plan: Plan;
  /** Refeições colocadas agora. */
  meals: number;
  /** Quantas refeições novas cada receita recebeu. */
  perRecipe: Map<string, number>;
}

/**
 * Repete as receitas escolhidas pelos dias da semana, em rodízio, só nas refeições vazias
 * (o que a pessoa já planejou nunca é trocado). Com duas ou mais receitas, o almoço e o jantar do mesmo
 * dia saem diferentes, porque o rodízio avança a cada refeição.
 */
export function fillMarmitas(plan: Plan, o: FillOptions): Filled {
  const perRecipe = new Map<string, number>();
  const picks = [...new Set(o.picks)];
  const slots = o.slots.filter((s, i, a) => a.indexOf(s) === i);
  if (!picks.length || !slots.length) return { plan, meals: 0, perRecipe };

  let next = plan;
  let meals = 0;
  let turn = 0;
  for (const date of weekDays(o.weekStart)) {
    if (o.fromDate && date < o.fromDate) continue;
    for (const slot of slots) {
      if (recipesIn(next, date, slot).length) continue;
      const id = picks[turn % picks.length];
      turn++;
      const placed = addTo(next, date, slot, id);
      if (placed === next) continue;
      next = placed;
      meals++;
      perRecipe.set(id, (perRecipe.get(id) ?? 0) + 1);
    }
  }
  return { plan: next, meals, perRecipe };
}

export interface BatchLine {
  id: string;
  title: string;
  /** Refeições da semana com esta receita (por pessoa). */
  meals: number;
  /** Porções que a casa come na semana. */
  portions: number;
  /** Quantas vezes cozinhar a receita. */
  batches: number;
  /** Porções que sobram depois do planejado (vão para o freezer). */
  spare: number;
}

/** Resumo "quanto cozinhar" para a lista de compras da semana. */
export function batchPlan(
  counts: ReadonlyMap<string, number>,
  people: number,
  get: (id: string) => Recipe | undefined,
): BatchLine[] {
  const out: BatchLine[] = [];
  for (const [id, meals] of counts) {
    const r = get(id);
    if (!r) continue;
    const portions = meals * clampPeople(people);
    const batches = batchesFor(meals, people, r.rende);
    const per = r.rende && r.rende.n > 0 ? r.rende.n : 1;
    out.push({ id, title: r.title, meals, portions, batches, spare: Math.max(0, batches * per - portions) });
  }
  return out.sort((a, b) => b.batches - a.batches || b.meals - a.meals || a.title.localeCompare(b.title, 'pt-BR'));
}

/**
 * Semana do primeiro cardápio: a atual, se ainda restam pelo menos 3 dias (contando hoje);
 * senão a próxima, para a pessoa não montar uma "semana" de 1 ou 2 dias.
 */
export function firstWeek(today: string): { weekStart: string; fromDate?: string } {
  const weekStart = startOfWeek(today);
  const daysLeft = 7 - weekdayIndex(today);
  return daysLeft >= 3 ? { weekStart, fromDate: today } : { weekStart: addDays(weekStart, 7) };
}

/** A pessoa ainda não montou nada: sem refeição planejada e sem receita na lista de compras. */
export function needsFirstWeek(plan: Plan, shopRecipes: number): boolean {
  return Object.keys(plan).length === 0 && shopRecipes === 0;
}
