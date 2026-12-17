import { describe, expect, it } from 'vitest';
import { RECIPES, getRecipe } from '../data';
import { freezeRuleFor } from './freezer';
import {
  DECK_BATCH,
  DEFAULT_PEOPLE,
  MARMITA_CATS,
  MAX_PEOPLE,
  MAX_PICKS,
  batchPlan,
  batchesFor,
  clampPeople,
  deckAdd,
  deckDecide,
  deckDrop,
  deckPick,
  deckRevisitSkipped,
  deckStart,
  deckUndo,
  fillMarmitas,
  firstWeek,
  isMarmita,
  marmitaCandidates,
  marmitaDeck,
  needsFirstWeek,
  suggestMarmitas,
  swapMarmita,
  swipeVerdict,
} from './marmitas';
import { MAIN_MIN_KCAL, generateWeek, recipesIn, weekDays, weekRecipeCounts, type Plan } from './planner';

const W = '2026-11-16'; // segunda

describe('marmitas: quais receitas servem', () => {
  const pool = marmitaCandidates(RECIPES);

  it('só entram pratos que congelam bem, em porções, de categoria de prato principal', () => {
    expect(pool.length).toBeGreaterThan(100);
    for (const r of pool) {
      expect(freezeRuleFor(r).verdict).toBe('ok');
      expect(r.basis).toBe('porção');
      expect((MARMITA_CATS as readonly string[]).includes(r.cat)).toBe(true);
      expect(r.kcal).toBeGreaterThanOrEqual(MAIN_MIN_KCAL);
    }
  });

  it('deixa de fora bases como "Massa de couve-flor para pizzas"', () => {
    const base = RECIPES.find((r) => /^massa de couve-flor/i.test(r.title));
    expect(base).toBeTruthy();
    expect(isMarmita(base!)).toBe(false);
    expect(pool.some((r) => /^massa de/i.test(r.title))).toBe(false);
  });

  it('não aceita o que o freezer desaconselha nem salada, ovo mexido ou suco', () => {
    const bad = RECIPES.filter((r) => freezeRuleFor(r).verdict !== 'ok');
    expect(bad.length).toBeGreaterThan(0);
    for (const r of bad) expect(isMarmita(r)).toBe(false);
    for (const cat of ['saladas', 'omeletes-e-ovos', 'bebidas-e-vitaminas']) {
      expect(pool.some((r) => r.cat === cat)).toBe(false);
    }
  });
});

describe('marmitas: sugestão', () => {
  it('sugere o número pedido, sem repetir e sem passar de 5', () => {
    const s = suggestMarmitas({ recipes: RECIPES, count: 4, seed: 'a' });
    expect(s).toHaveLength(4);
    expect(new Set(s.map((r) => r.id)).size).toBe(4);
    expect(suggestMarmitas({ recipes: RECIPES, count: 99, seed: 'a' })).toHaveLength(5);
  });

  it('varia as categorias (não vem tudo da mesma)', () => {
    const s = suggestMarmitas({ recipes: RECIPES, count: 4, seed: 'cats' });
    expect(new Set(s.map((r) => r.cat)).size).toBeGreaterThanOrEqual(3);
  });

  it('é repetível com a mesma semente e muda com outra', () => {
    const a = suggestMarmitas({ recipes: RECIPES, seed: 'x' }).map((r) => r.id);
    const b = suggestMarmitas({ recipes: RECIPES, seed: 'x' }).map((r) => r.id);
    const seeds = ['y', 'z', 'w', 'k'].map((k) =>
      suggestMarmitas({ recipes: RECIPES, seed: k })
        .map((r) => r.id)
        .join(),
    );
    expect(a).toEqual(b);
    expect(seeds.some((s) => s !== a.join())).toBe(true);
  });

  it('respeita o que deve ser evitado', () => {
    const first = suggestMarmitas({ recipes: RECIPES, count: 5, seed: 's' });
    const again = suggestMarmitas({ recipes: RECIPES, count: 5, seed: 's', exclude: first.map((r) => r.id) });
    expect(again.every((r) => !first.some((f) => f.id === r.id))).toBe(true);
  });

  it('troca por outra receita ainda não escolhida, de preferência da mesma categoria', () => {
    const picks = suggestMarmitas({ recipes: RECIPES, count: 3, seed: 'sw' });
    const cur = picks[0];
    const swapped = swapMarmita(
      RECIPES,
      cur,
      picks.map((r) => r.id),
      'novo',
    );
    expect(swapped).toBeTruthy();
    expect(picks.some((r) => r.id === swapped!.id)).toBe(false);
    expect(isMarmita(swapped!)).toBe(true);
    expect(swapped!.cat).toBe(cur.cat);
  });
});

describe('marmitas: repetir pela semana', () => {
  const picks = suggestMarmitas({ recipes: RECIPES, count: 3, seed: 'semana' }).map((r) => r.id);

  it('almoço e jantar da semana inteira usam só as receitas escolhidas, repetidas em rodízio', () => {
    const res = fillMarmitas({}, { weekStart: W, picks, slots: ['almoco', 'jantar'] });
    expect(res.meals).toBe(14);
    const used = new Set<string>();
    for (const d of weekDays(W))
      for (const s of ['almoco', 'jantar'] as const) for (const id of recipesIn(res.plan, d, s)) used.add(id);
    expect([...used].sort()).toEqual([...picks].sort());
    // 14 refeições / 3 receitas: nenhuma passa de 5 nem fica abaixo de 4
    for (const id of picks) expect([4, 5]).toContain(res.perRecipe.get(id));
  });

  it('almoço e jantar do mesmo dia saem diferentes quando há mais de uma receita', () => {
    const { plan } = fillMarmitas({}, { weekStart: W, picks, slots: ['almoco', 'jantar'] });
    for (const d of weekDays(W))
      expect(recipesIn(plan, d, 'almoco')[0]).not.toBe(recipesIn(plan, d, 'jantar')[0]);
  });

  it('nunca troca o que a pessoa já planejou nem mexe em dias que passaram', () => {
    const start: Plan = { [W]: { almoco: ['minha-receita'] } };
    const res = fillMarmitas(start, { weekStart: W, picks, slots: ['almoco'], fromDate: '2026-11-18' });
    expect(recipesIn(res.plan, W, 'almoco')).toEqual(['minha-receita']);
    expect(recipesIn(res.plan, '2026-11-17', 'almoco')).toEqual([]);
    expect(res.meals).toBe(5); // quarta a domingo
  });

  it('não faz nada sem receitas ou sem refeições escolhidas', () => {
    expect(fillMarmitas({}, { weekStart: W, picks: [], slots: ['almoco'] }).meals).toBe(0);
    expect(fillMarmitas({}, { weekStart: W, picks, slots: [] }).meals).toBe(0);
  });

  it('com uma receita só, ela se repete todo dia', () => {
    const res = fillMarmitas({}, { weekStart: W, picks: [picks[0]], slots: ['almoco'] });
    expect(res.perRecipe.get(picks[0])).toBe(7);
  });
});

describe('marmitas: quantas vezes cozinhar', () => {
  it('divide as porções da semana pelo rendimento da receita, arredondando para cima', () => {
    expect(batchesFor(7, 1, { n: 4 })).toBe(2); // 7 porções, rende 4
    expect(batchesFor(5, 2, { n: 4 })).toBe(3); // 10 porções, rende 4
    expect(batchesFor(4, 1, { n: 4 })).toBe(1);
    expect(batchesFor(1, 2, { n: 8 })).toBe(1);
  });

  it('nunca devolve menos de uma vez e aceita receita sem rendimento', () => {
    expect(batchesFor(0, 2, { n: 4 })).toBe(1);
    expect(batchesFor(3, 2, null)).toBe(6);
  });

  it('limita o número de pessoas', () => {
    expect(clampPeople(0)).toBe(1);
    expect(clampPeople(50)).toBe(MAX_PEOPLE);
    expect(clampPeople(3.4)).toBe(3);
    expect(clampPeople('x')).toBe(DEFAULT_PEOPLE);
    expect(clampPeople(undefined)).toBe(DEFAULT_PEOPLE);
  });

  it('resume por receita: refeições, porções, vezes de cozinhar e o que sobra para o freezer', () => {
    const picks = suggestMarmitas({ recipes: RECIPES, count: 3, seed: 'resumo' }).map((r) => r.id);
    const { plan } = fillMarmitas({}, { weekStart: W, picks, slots: ['almoco', 'jantar'] });
    const lines = batchPlan(weekRecipeCounts(plan, W), 2, getRecipe);
    expect(lines).toHaveLength(3);
    for (const l of lines) {
      const r = getRecipe(l.id)!;
      expect(l.portions).toBe(l.meals * 2);
      expect(l.batches * (r.rende?.n ?? 1)).toBeGreaterThanOrEqual(l.portions);
      expect(l.spare).toBe(l.batches * (r.rende?.n ?? 1) - l.portions);
    }
  });

  it('o cardápio de marmitas gera bem menos compra do que 20 receitas diferentes', () => {
    const picks = suggestMarmitas({ recipes: RECIPES, count: 3, seed: 'compras' }).map((r) => r.id);
    const { plan } = fillMarmitas({}, { weekStart: W, picks, slots: ['almoco', 'jantar'] });
    const counts = weekRecipeCounts(plan, W);
    expect(counts.size).toBe(3);
    const total = batchPlan(counts, 2, getRecipe).reduce((n, l) => n + l.batches, 0);
    expect(total).toBeLessThanOrEqual(10);
  });
});

describe('cardápio automático: só o que congela bem', () => {
  const base = { weekStart: W, recipes: RECIPES };

  it('com "só congeláveis" todas as receitas têm veredito ok', () => {
    const { plan } = generateWeek({}, { ...base, goal: 'equilibrado', freezableOnly: true });
    const ids = weekDays(W).flatMap((d) =>
      (['cafe', 'almoco', 'lanche', 'jantar'] as const).flatMap((s) => recipesIn(plan, d, s)),
    );
    expect(ids.length).toBeGreaterThan(20);
    for (const id of ids) expect(freezeRuleFor(getRecipe(id)!).verdict).toBe('ok');
  });

  it('o prato principal do almoço nunca é uma base de poucas calorias', () => {
    for (const variation of [0, 1, 2, 3, 4, 5, 6, 7]) {
      const { plan } = generateWeek(
        {},
        { ...base, goal: 'leve', variation, freezableOnly: variation % 2 === 0 },
      );
      for (const d of weekDays(W)) {
        const main = getRecipe(recipesIn(plan, d, 'almoco')[0] ?? '');
        if (main) {
          expect(main.kcal).toBeGreaterThanOrEqual(MAIN_MIN_KCAL);
          expect(main.title).not.toMatch(/^massa de/i);
        }
      }
    }
  });
});

describe('primeiro acesso guiado', () => {
  it('usa a semana atual quando ainda restam 3 dias ou mais', () => {
    expect(firstWeek('2026-11-16')).toEqual({ weekStart: '2026-11-16', fromDate: '2026-11-16' }); // segunda
    expect(firstWeek('2026-11-19')).toEqual({ weekStart: '2026-11-16', fromDate: '2026-11-19' }); // quinta: qui, sex, sáb, dom
  });

  it('pula para a próxima semana quando restam só 1 ou 2 dias', () => {
    expect(firstWeek('2026-11-22')).toEqual({ weekStart: '2026-11-23' }); // domingo
    expect(firstWeek('2026-11-21')).toEqual({ weekStart: '2026-11-23' }); // sábado
  });

  it('só oferece o primeiro cardápio a quem ainda não planejou nem montou lista', () => {
    expect(needsFirstWeek({}, 0)).toBe(true);
    expect(needsFirstWeek({ [W]: { almoco: ['a'] } }, 0)).toBe(false);
    expect(needsFirstWeek({}, 2)).toBe(false);
  });
});

describe('marmitas: baralho para deslizar', () => {
  it('só mostra marmitas, sem repetir, e respeita o limite e as exclusões', () => {
    const deck = marmitaDeck({ recipes: RECIPES, seed: 'a' });
    expect(deck).toHaveLength(DECK_BATCH);
    expect(new Set(deck.map((r) => r.id)).size).toBe(deck.length);
    expect(deck.every(isMarmita)).toBe(true);

    const some = deck.slice(0, 5).map((r) => r.id);
    const without = marmitaDeck({ recipes: RECIPES, seed: 'a', exclude: some, limit: 10 });
    expect(without).toHaveLength(10);
    expect(without.some((r) => some.includes(r.id))).toBe(false);
    expect(marmitaDeck({ recipes: RECIPES, limit: 0 })).toEqual([]);
    expect(marmitaDeck({ recipes: [], seed: 'a' })).toEqual([]);
  });

  it('é igual para a mesma semente e muda com outra', () => {
    const ids = (seed: string) => marmitaDeck({ recipes: RECIPES, seed }).map((r) => r.id);
    expect(ids('x')).toEqual(ids('x'));
    expect(ids('x')).not.toEqual(ids('y'));
  });

  it('não põe duas receitas da mesma categoria em seguida enquanto há outra categoria', () => {
    for (const seed of ['1', '2', '3']) {
      const deck = marmitaDeck({ recipes: RECIPES, seed, limit: 30 });
      for (let i = 1; i < deck.length; i++) expect(deck[i].cat).not.toBe(deck[i - 1].cat);
    }
  });

  it('as favoritas saem primeiro dentro da sua categoria', () => {
    const pool = marmitaCandidates(RECIPES);
    const fav = pool.filter((r) => r.cat === 'aves').slice(0, 1);
    expect(fav).toHaveLength(1);
    for (const seed of ['1', '2', '3']) {
      const deck = marmitaDeck({ recipes: RECIPES, seed, favorites: [fav[0].id], limit: 400 });
      const firstAves = deck.find((r) => r.cat === 'aves');
      expect(firstAves?.id).toBe(fav[0].id);
    }
  });

  it('entende arrastos: passou de um terço ou foi rápido vale; o resto volta', () => {
    expect(swipeVerdict(120, 0.1, 300)).toBe('quero');
    expect(swipeVerdict(-120, -0.1, 300)).toBe('pular');
    expect(swipeVerdict(40, 0.1, 300)).toBe('volta');
    expect(swipeVerdict(-40, 0, 300)).toBe('volta');
    expect(swipeVerdict(45, 0.9, 300)).toBe('quero');
    expect(swipeVerdict(-45, -0.9, 300)).toBe('pular');
    expect(swipeVerdict(10, 2, 300)).toBe('volta');
    expect(swipeVerdict(0, 5, 300)).toBe('volta');
    expect(swipeVerdict(Number.NaN, 1, 300)).toBe('volta');
    expect(swipeVerdict(200, 0, 0)).toBe('quero');
  });

  it('quero guarda, pular descarta e desfazer devolve o cartão ao topo', () => {
    let s = deckStart(['a', 'b', 'c', 'd']);
    s = deckDecide(s, 'quero');
    s = deckDecide(s, 'pular');
    expect(s.picks).toEqual(['a']);
    expect(s.queue).toEqual(['c', 'd']);

    s = deckUndo(s);
    expect(s.queue).toEqual(['b', 'c', 'd']);
    expect(s.picks).toEqual(['a']);
    s = deckUndo(s);
    expect(s.picks).toEqual([]);
    expect(s.queue).toEqual(['a', 'b', 'c', 'd']);
    expect(deckUndo(s)).toBe(s);
  });

  it('não passa do máximo de escolhidas e não quebra com o baralho vazio', () => {
    const ids = Array.from({ length: MAX_PICKS + 2 }, (_, i) => `r${i}`);
    let s = deckStart(ids);
    for (let i = 0; i < MAX_PICKS; i++) s = deckDecide(s, 'quero');
    expect(s.picks).toHaveLength(MAX_PICKS);
    expect(deckDecide(s, 'quero')).toBe(s);
    expect(deckDecide(s, 'pular').queue).toHaveLength(1);
    expect(deckDecide(deckStart([]), 'quero').picks).toEqual([]);
  });

  it('tirar uma escolhida devolve o cartão para o topo; novos cartões não repetem os vistos', () => {
    let s = deckStart(['a', 'b', 'c']);
    s = deckDecide(deckDecide(s, 'quero'), 'quero');
    s = deckDrop(s, 'a');
    expect(s.picks).toEqual(['b']);
    expect(s.queue).toEqual(['a', 'c']);
    expect(deckDrop(s, 'zzz')).toBe(s);

    s = deckDecide(s, 'pular'); // pula "a"
    const more = deckAdd(s, ['a', 'b', 'c', 'x', 'y']);
    expect(more.queue).toEqual(['c', 'x', 'y']);
    expect(deckAdd(more, ['x'])).toBe(more);
  });

  it('rever as puladas põe só as puladas de volta, no fim', () => {
    let s = deckStart(['a', 'b', 'c']);
    s = deckDecide(s, 'pular');
    s = deckDecide(s, 'quero');
    s = deckRevisitSkipped(s);
    expect(s.queue).toEqual(['c', 'a']);
    expect(s.picks).toEqual(['b']);
    expect(deckRevisitSkipped(deckStart(['a']))).toEqual(deckStart(['a']));
  });

  it('escolher de fora do baralho respeita o limite e pode ser desfeito', () => {
    let s = deckStart(['a', 'b', 'c']);
    s = deckPick(s, 'b');
    expect(s.picks).toEqual(['b']);
    expect(s.queue).toEqual(['a', 'c']);
    expect(deckPick(s, 'b')).toBe(s);
    expect(deckPick(s, 'zzz').picks).toEqual(['b', 'zzz']);
    expect(deckUndo(s).picks).toEqual([]);

    let full = deckStart([]);
    for (let i = 0; i < MAX_PICKS; i++) full = deckPick(full, `r${i}`);
    expect(deckPick(full, 'outra')).toBe(full);
  });
});
