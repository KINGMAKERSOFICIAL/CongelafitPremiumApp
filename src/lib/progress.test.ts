import { describe, expect, it } from 'vitest';
import type { FreezerItem } from './freezer';
import type { Plan } from './planner';
import {
  STREAK_MIN_MEALS,
  WEEK_MEALS_GOAL,
  achievements,
  mealsPlanned,
  nextStep,
  planStreak,
  weekProgress,
  type WeekInput,
} from './progress';

const MON = '2026-12-14'; // segunda-feira
const TODAY = '2026-12-17'; // quinta-feira da mesma semana

/** `n` almoços/jantares planejados a partir da segunda da semana `start`. */
function planWeek(start: string, n: number): Plan {
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => {
    const d = new Date(`${start}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + i);
    return d.toISOString().slice(0, 10);
  });
  const out: Plan = {};
  let left = n;
  for (const d of days) {
    for (const slot of ['almoco', 'jantar'] as const) {
      if (left-- > 0) out[d] = { ...out[d], [slot]: ['r1'] };
    }
  }
  return out;
}
const merge = (...ps: Plan[]): Plan => Object.assign({}, ...ps);
const week = (offset: number) => {
  const d = new Date(`${MON}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset * 7);
  return d.toISOString().slice(0, 10);
};

const item = (over: Partial<FreezerItem> = {}): FreezerItem => ({
  id: 'i1',
  recipeId: null,
  name: 'Frango',
  portions: 4,
  unit: 'porção',
  frozenOn: TODAY,
  months: 3,
  note: '',
  ...over,
});

const input = (over: Partial<WeekInput> = {}): WeekInput => ({
  plan: {},
  today: TODAY,
  items: [],
  shopLines: 0,
  shopOpen: 0,
  ...over,
});

describe('progress: refeições planejadas', () => {
  it('conta só almoço e jantar com receita, dentro da semana', () => {
    const plan: Plan = {
      [MON]: { almoco: ['a'], jantar: ['b'], cafe: ['c'] },
      '2026-12-15': { lanche: ['d'] },
      '2026-12-21': { almoco: ['e'] }, // semana seguinte
    };
    expect(mealsPlanned(plan, MON)).toBe(2);
  });
});

describe('progress: os 3 passos da semana', () => {
  it('começa com 0 de 3 e sem erro numa conta vazia', () => {
    const p = weekProgress(input());
    expect(p.done).toBe(0);
    expect(p.total).toBe(3);
    expect(p.pct).toBe(0);
    expect(p.steps.map((s) => s.to)).toEqual(['/planner', '/compras', '/freezer']);
  });

  it('cardápio fecha com a meta de refeições', () => {
    const almost = weekProgress(input({ plan: planWeek(MON, WEEK_MEALS_GOAL - 1) }));
    expect(almost.steps[0]).toMatchObject({
      done: false,
      detail: `${WEEK_MEALS_GOAL - 1} de ${WEEK_MEALS_GOAL}`,
    });
    const ok = weekProgress(input({ plan: planWeek(MON, WEEK_MEALS_GOAL) }));
    expect(ok.steps[0].done).toBe(true);
  });

  it('compras só fecham quando há lista e nada falta', () => {
    expect(weekProgress(input({ shopLines: 0, shopOpen: 0 })).steps[1].done).toBe(false);
    expect(weekProgress(input({ shopLines: 8, shopOpen: 3 })).steps[1]).toMatchObject({
      done: false,
      detail: '3 faltam',
    });
    expect(weekProgress(input({ shopLines: 8, shopOpen: 1 })).steps[1].detail).toBe('1 falta');
    expect(weekProgress(input({ shopLines: 8, shopOpen: 0 })).steps[1]).toMatchObject({
      done: true,
      detail: 'tudo comprado',
    });
  });

  it('freezer conta só o que foi congelado nesta semana', () => {
    expect(weekProgress(input({ items: [item({ frozenOn: '2026-12-01' })] })).steps[2].done).toBe(false);
    const p = weekProgress(input({ items: [item({ frozenOn: MON }), item({ id: 'i2', frozenOn: TODAY })] }));
    expect(p.steps[2]).toMatchObject({ done: true, detail: '2 itens' });
  });

  it('tudo feito = 100%', () => {
    const p = weekProgress(input({ plan: planWeek(MON, 6), items: [item()], shopLines: 5, shopOpen: 0 }));
    expect(p.done).toBe(3);
    expect(p.pct).toBe(100);
  });
});

describe('progress: sequência de semanas', () => {
  it('zero sem plano', () => {
    expect(planStreak({}, TODAY)).toBe(0);
  });

  it('semana atual ainda incompleta não zera a sequência das anteriores', () => {
    const plan = merge(planWeek(week(-1), STREAK_MIN_MEALS), planWeek(week(-2), STREAK_MIN_MEALS));
    expect(planStreak(plan, TODAY)).toBe(2);
  });

  it('semana atual completa entra na conta', () => {
    const plan = merge(planWeek(week(0), STREAK_MIN_MEALS), planWeek(week(-1), STREAK_MIN_MEALS));
    expect(planStreak(plan, TODAY)).toBe(2);
  });

  it('uma semana vazia no meio quebra a sequência', () => {
    const plan = merge(planWeek(week(0), 4), planWeek(week(-2), 4), planWeek(week(-3), 4));
    expect(planStreak(plan, TODAY)).toBe(1);
  });

  it('semana com poucas refeições não conta', () => {
    expect(planStreak(planWeek(week(0), STREAK_MIN_MEALS - 1), TODAY)).toBe(0);
  });
});

describe('progress: conquistas', () => {
  it('nenhuma numa conta nova', () => {
    expect(achievements(input()).every((a) => !a.done)).toBe(true);
  });

  it('liberam conforme o uso', () => {
    const a = achievements(
      input({
        plan: merge(planWeek(week(0), 4), planWeek(week(-1), 4)),
        items: [item({ portions: 12 })],
        shopLines: 3,
        shopOpen: 0,
      }),
    );
    expect(Object.fromEntries(a.map((x) => [x.id, x.done]))).toEqual({
      first: true,
      stocked: true,
      shop: true,
      streak: true,
    });
  });
});

describe('progress: próximo passo', () => {
  const base = (over: Partial<WeekInput & { firstWeek: boolean }> = {}) =>
    nextStep({ ...input(), firstWeek: false, ...over });

  it('primeira semana vem antes de tudo', () => {
    expect(base({ firstWeek: true })).toMatchObject({ id: 'first', to: '/comecar' });
  });

  it('item vencendo no freezer tem prioridade sobre o planejamento', () => {
    const vencido = item({ frozenOn: '2026-01-01', months: 1 });
    expect(base({ items: [vencido] })).toMatchObject({ id: 'attention', to: '/freezer' });
  });

  it('segue a ordem cardápio → compras → freezer', () => {
    expect(base().id).toBe('plan');
    expect(base({ plan: planWeek(MON, 5) }).id).toBe('shop');
    expect(base({ plan: planWeek(MON, 5), shopLines: 4, shopOpen: 0 }).id).toBe('freezer');
  });

  it('lista vazia pede para montar; lista com itens pendentes pede para fechar', () => {
    expect(base({ plan: planWeek(MON, 5) }).title).toBe('Monte a lista de compras');
    expect(base({ plan: planWeek(MON, 5), shopLines: 4, shopOpen: 2 }).title).toBe(
      'Feche a lista de compras',
    );
  });

  it('semana completa mostra só um elogio', () => {
    expect(base({ plan: planWeek(MON, 5), shopLines: 4, shopOpen: 0, items: [item()] }).id).toBe('done');
  });
});
