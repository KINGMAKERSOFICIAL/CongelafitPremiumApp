/**
 * Progresso visível, meta curta e sequência semanal.
 * Tudo é calculado a partir do que a pessoa já guarda (plano, lista de compras e freezer):
 * nada novo é registrado, então funciona igual para todos os perfis e não cria rastreio extra.
 */
import { addDays, startOfWeek } from './dates';
import { statusOf, summarize, type FreezerItem } from './freezer';
import { recipesIn, weekDays, type Plan } from './planner';

/** Refeições de almoço/jantar com receita que fecham a meta de "semana planejada". */
export const WEEK_MEALS_GOAL = 5;
/** Mínimo de refeições planejadas para a semana contar na sequência. */
export const STREAK_MIN_MEALS = 3;
/** Porções no freezer para a conquista "Freezer abastecido". */
export const STOCKED_PORTIONS = 10;

const MAIN_SLOTS = ['almoco', 'jantar'] as const;

/** Quantos almoços/jantares da semana (que começa em `weekStart`) têm receita. */
export function mealsPlanned(plan: Plan, weekStart: string): number {
  let n = 0;
  for (const d of weekDays(weekStart)) for (const s of MAIN_SLOTS) if (recipesIn(plan, d, s).length) n++;
  return n;
}

export interface WeekStep {
  id: 'plan' | 'shop' | 'freezer';
  label: string;
  /** Texto curto sob o nome: "3 de 5" / "2 faltam" / "nada ainda". */
  detail: string;
  done: boolean;
  to: string;
}

export interface WeekProgress {
  steps: WeekStep[];
  done: number;
  total: number;
  /** 0–100, para a barra de progresso. */
  pct: number;
}

export interface WeekInput {
  plan: Plan;
  today: string;
  items: FreezerItem[];
  /** Linhas da lista de compras e quantas ainda faltam comprar. */
  shopLines: number;
  shopOpen: number;
}

/** Os três passos curtos da semana: cardápio, compras e freezer. */
export function weekProgress({ plan, today, items, shopLines, shopOpen }: WeekInput): WeekProgress {
  const start = startOfWeek(today);
  const end = addDays(start, 6);
  const meals = mealsPlanned(plan, start);
  const frozenThisWeek = items.filter((i) => i.frozenOn >= start && i.frozenOn <= end).length;

  const steps: WeekStep[] = [
    {
      id: 'plan',
      label: 'Cardápio',
      detail: meals >= WEEK_MEALS_GOAL ? `${meals} refeições` : `${meals} de ${WEEK_MEALS_GOAL}`,
      done: meals >= WEEK_MEALS_GOAL,
      to: '/planner',
    },
    {
      id: 'shop',
      label: 'Compras',
      detail:
        shopLines === 0
          ? 'lista vazia'
          : shopOpen === 0
            ? 'tudo comprado'
            : `${shopOpen} ${shopOpen === 1 ? 'falta' : 'faltam'}`,
      done: shopLines > 0 && shopOpen === 0,
      to: '/compras',
    },
    {
      id: 'freezer',
      label: 'Freezer',
      detail:
        frozenThisWeek > 0 ? `${frozenThisWeek} ${frozenThisWeek === 1 ? 'item' : 'itens'}` : 'nada ainda',
      done: frozenThisWeek > 0,
      to: '/freezer',
    },
  ];
  const done = steps.filter((s) => s.done).length;
  return { steps, done, total: steps.length, pct: Math.round((done / steps.length) * 100) };
}

/**
 * Semanas seguidas com cardápio planejado. A semana atual só conta se já bateu o mínimo,
 * mas não zera a sequência enquanto a semana ainda está em andamento.
 */
export function planStreak(plan: Plan, today: string): number {
  let week = startOfWeek(today);
  if (mealsPlanned(plan, week) < STREAK_MIN_MEALS) week = addDays(week, -7);
  let n = 0;
  // 14 semanas é mais do que o app guarda de histórico (90 dias).
  for (let i = 0; i < 14 && mealsPlanned(plan, week) >= STREAK_MIN_MEALS; i++) {
    n++;
    week = addDays(week, -7);
  }
  return n;
}

export interface Achievement {
  id: 'first' | 'stocked' | 'shop' | 'streak';
  label: string;
  hint: string;
  done: boolean;
}

export function achievements(input: WeekInput): Achievement[] {
  const { plan, today, items, shopLines, shopOpen } = input;
  const anyWeek = Object.keys(plan).some((d) => mealsPlanned(plan, startOfWeek(d)) >= STREAK_MIN_MEALS);
  return [
    { id: 'first', label: 'Primeira semana', hint: `Planeje ${STREAK_MIN_MEALS} refeições`, done: anyWeek },
    {
      id: 'stocked',
      label: 'Freezer cheio',
      hint: `${STOCKED_PORTIONS} porções guardadas`,
      done: summarize(items, today).portions >= STOCKED_PORTIONS,
    },
    {
      id: 'shop',
      label: 'Compras em dia',
      hint: 'Marque tudo como comprado',
      done: shopLines > 0 && shopOpen === 0,
    },
    {
      id: 'streak',
      label: '2 semanas seguidas',
      hint: 'Planeje duas semanas em sequência',
      done: planStreak(plan, today) >= 2,
    },
  ];
}

export interface NextStep {
  id: 'first' | 'attention' | 'plan' | 'shop' | 'freezer' | 'done';
  title: string;
  cta: string;
  to: string;
}

/** A única ação que mais ajuda agora; a Home mostra só essa. */
export function nextStep(input: WeekInput & { firstWeek: boolean }): NextStep {
  const { items, today, firstWeek } = input;
  if (firstWeek)
    return {
      id: 'first',
      title: 'Monte sua primeira semana de marmitas',
      cta: 'Começar agora',
      to: '/comecar',
    };
  const urgent = items.filter((i) => {
    const st = statusOf(i, today);
    return st === 'expired' || st === 'soon';
  }).length;
  if (urgent > 0)
    return {
      id: 'attention',
      title: urgent === 1 ? '1 item do freezer pede atenção' : `${urgent} itens do freezer pedem atenção`,
      cta: 'Ver o que consumir',
      to: '/freezer',
    };
  const p = weekProgress(input);
  const pending = p.steps.find((s) => !s.done);
  if (!pending)
    return { id: 'done', title: 'Semana em dia. Bom apetite!', cta: 'Ver o cardápio', to: '/planner' };
  if (pending.id === 'plan')
    return { id: 'plan', title: 'Planeje as refeições da semana', cta: 'Abrir o planner', to: '/planner' };
  if (pending.id === 'shop')
    return {
      id: 'shop',
      title: input.shopLines === 0 ? 'Monte a lista de compras' : 'Feche a lista de compras',
      cta: 'Abrir a lista',
      to: '/compras',
    };
  return {
    id: 'freezer',
    title: 'Registre o que você congelou',
    cta: 'Registrar marmita',
    to: '/freezer/novo',
  };
}
