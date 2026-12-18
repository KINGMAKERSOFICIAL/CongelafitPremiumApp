import { describe, expect, it } from 'vitest';
import {
  CUSTOM_N_START,
  DEFAULT_HOW,
  DEFAULT_MONTHS,
  buildCustomRecipe,
  cleanLines,
  formatTime,
  nextCustomN,
  slugify,
  toCatalogRecipe,
  uniqueId,
  type CustomRecipeContext,
} from '../../server/customRecipes.ts';
import { CATEGORIES, RECIPES } from '../data';
import { isMarmita } from './marmitas';

const ctx = (extra: Partial<CustomRecipeContext> = {}): CustomRecipeContext => ({
  catIds: new Set(CATEGORIES.map((c) => c.id)),
  takenIds: new Set(RECIPES.map((r) => r.id)),
  nextN: CUSTOM_N_START,
  now: '2026-12-17T20:00:00.000Z',
  ...extra,
});

const valid = {
  title: 'Escondidinho de Carne Seca',
  cat: 'almoco-para-congelar',
  kcal: 420,
  rende: 4,
  timeMin: 50,
  items: '500 g de carne seca\n1 kg de mandioca\n- 2 colheres (sopa) de manteiga',
  steps: '1. Cozinhe a mandioca.\n2. Faça o purê.\nMonte e leve ao forno.',
};

describe('marmitas cadastradas: textos auxiliares', () => {
  it('slugify tira acento, símbolos e espaços sobrando', () => {
    expect(slugify('Frango à Parmegiana!')).toBe('frango-a-parmegiana');
    expect(slugify('  Pão  de  Queijo (low carb) ')).toBe('pao-de-queijo-low-carb');
    expect(slugify('???')).toBe('');
  });

  it('uniqueId acrescenta -2, -3 quando já existe', () => {
    expect(uniqueId('Sopa de Abóbora', new Set())).toBe('sopa-de-abobora');
    expect(uniqueId('Sopa de Abóbora', new Set(['sopa-de-abobora']))).toBe('sopa-de-abobora-2');
    expect(uniqueId('Sopa de Abóbora', new Set(['sopa-de-abobora', 'sopa-de-abobora-2']))).toBe(
      'sopa-de-abobora-3',
    );
    expect(uniqueId('???', new Set())).toBe('marmita');
  });

  it('formatTime usa o mesmo formato das receitas do livro', () => {
    expect(formatTime(40)).toBe('40 min');
    expect(formatTime(60)).toBe('1 h');
    expect(formatTime(100)).toBe('1 h 40 min');
    expect(formatTime(1440)).toBe('24 h');
  });

  it('cleanLines aceita texto ou lista, tira marcadores, vazios e corta o excesso', () => {
    expect(cleanLines('  a \n\n- b\n2) c\n• d', 10, 50)).toEqual(['a', 'b', 'c', 'd']);
    expect(cleanLines(['x', ' ', 3, 'y'], 10, 50)).toEqual(['x', 'y']);
    expect(cleanLines('1\n2\n3\n4', 2, 50)).toEqual(['1', '2']);
    expect(cleanLines('abcdefghij', 5, 4)).toEqual(['abcd']);
    expect(cleanLines(42, 5, 5)).toEqual([]);
  });
});

describe('marmitas cadastradas: montar a receita', () => {
  it('monta no mesmo formato das receitas do livro', () => {
    const r = buildCustomRecipe(valid, ctx());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const x = r.recipe;
    expect(x.id).toBe('escondidinho-de-carne-seca');
    expect(x.n).toBe(CUSTOM_N_START);
    expect(x.basis).toBe('porção');
    expect(x.rende).toEqual({ n: 4, one: 'porção', many: 'porções' });
    expect(x.time).toBe('50 min');
    expect(x.timeMin).toBe(50);
    expect(x.items).toEqual(['500 g de carne seca', '1 kg de mandioca', '2 colheres (sopa) de manteiga']);
    expect(x.steps).toEqual(['Cozinhe a mandioca.', 'Faça o purê.', 'Monte e leve ao forno.']);
    expect(x.freeze).toMatchObject({
      months: DEFAULT_MONTHS,
      verdict: 'ok',
      serve: 'reheat',
      how: DEFAULT_HOW,
    });
    expect(x.custom).toBe(true);
    expect(x.groups).toBeNull();
    expect(x.createdAt).toBe('2026-12-17T20:00:00.000Z');
    expect(x.hidden).toBeUndefined();
  });

  it('entra em "Marmitas da semana" quando é prato principal que congela', () => {
    const r = buildCustomRecipe(valid, ctx());
    if (!r.ok) throw new Error(r.error);
    expect(isMarmita(toCatalogRecipe(r.recipe, false))).toBe(true);
  });

  it('não entra em "Marmitas da semana" se for de categoria de base ou tiver poucas calorias', () => {
    const base = buildCustomRecipe({ ...valid, cat: 'molhos-maioneses-e-pates' }, ctx());
    const leve = buildCustomRecipe({ ...valid, kcal: 80 }, ctx());
    if (!base.ok || !leve.ok) throw new Error('esperava montar');
    expect(isMarmita(toCatalogRecipe(base.recipe, false))).toBe(false);
    expect(isMarmita(toCatalogRecipe(leve.recipe, false))).toBe(false);
  });

  it('guarda dica, tamanho da porção, validade e textos de congelamento informados', () => {
    const r = buildCustomRecipe(
      {
        ...valid,
        tip: ' Combina com arroz. ',
        portion: '1 pote de 350 g',
        months: '4',
        how: 'Em potes.',
        reheat: 'No micro-ondas.',
        hidden: true,
      },
      ctx(),
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.recipe.tip).toBe('Combina com arroz.');
    expect(r.recipe.portion).toBe('1 pote de 350 g');
    expect(r.recipe.freeze).toMatchObject({ months: 4, how: 'Em potes.', reheat: 'No micro-ondas.' });
    expect(r.recipe.hidden).toBe(true);
  });

  it('aceita números como texto e vírgula decimal', () => {
    const r = buildCustomRecipe({ ...valid, kcal: '420,4', rende: '4', timeMin: '' }, ctx());
    if (!r.ok) throw new Error(r.error);
    expect(r.recipe.kcal).toBe(420);
    expect(r.recipe.time).toBeNull();
    expect(r.recipe.timeMin).toBeNull();
  });

  it('não repete o id de uma receita do livro nem de outra cadastrada', () => {
    const livro = RECIPES[0];
    const a = buildCustomRecipe({ ...valid, title: livro.title }, ctx());
    if (!a.ok) throw new Error(a.error);
    expect(a.recipe.id).toBe(`${livro.id}-2`);
    const b = buildCustomRecipe(
      valid,
      ctx({ takenIds: new Set([...ctx().takenIds, 'escondidinho-de-carne-seca']) }),
    );
    if (!b.ok) throw new Error(b.error);
    expect(b.recipe.id).toBe('escondidinho-de-carne-seca-2');
  });

  it('ao editar mantém id, número e data de criação', () => {
    const first = buildCustomRecipe(valid, ctx());
    if (!first.ok) throw new Error(first.error);
    const edited = buildCustomRecipe(
      { ...valid, title: 'Escondidinho Novo', kcal: 500 },
      ctx({ existing: first.recipe, nextN: 999, now: '2026-12-18T10:00:00.000Z' }),
    );
    if (!edited.ok) throw new Error(edited.error);
    expect(edited.recipe.id).toBe(first.recipe.id);
    expect(edited.recipe.n).toBe(first.recipe.n);
    expect(edited.recipe.createdAt).toBe(first.recipe.createdAt);
    expect(edited.recipe.updatedAt).toBe('2026-12-18T10:00:00.000Z');
    expect(edited.recipe.title).toBe('Escondidinho Novo');
  });
});

describe('marmitas cadastradas: erros do formulário', () => {
  const erro = (patch: Record<string, unknown>) => {
    const r = buildCustomRecipe({ ...valid, ...patch }, ctx());
    return r.ok ? null : r.error;
  };

  it('pede o que falta, em português', () => {
    expect(erro({ title: ' ' })).toMatch(/nome/i);
    expect(erro({ title: 'ab' })).toMatch(/nome/i);
    expect(erro({ cat: 'nao-existe' })).toMatch(/categoria/i);
    expect(erro({ cat: '' })).toMatch(/categoria/i);
    expect(erro({ kcal: '' })).toMatch(/calorias/i);
    expect(erro({ kcal: 0 })).toMatch(/calorias/i);
    expect(erro({ kcal: 5000 })).toMatch(/calorias/i);
    expect(erro({ rende: 0 })).toMatch(/rende/i);
    expect(erro({ rende: 99 })).toMatch(/rende/i);
    expect(erro({ timeMin: 2000 })).toMatch(/tempo/i);
    expect(erro({ items: '  \n ' })).toMatch(/ingredientes/i);
    expect(erro({ steps: '' })).toMatch(/preparo/i);
    expect(erro({ months: 40 })).toMatch(/freezer/i);
  });

  it('não quebra com lixo no lugar do formulário', () => {
    expect(buildCustomRecipe(null, ctx()).ok).toBe(false);
    expect(buildCustomRecipe('texto', ctx()).ok).toBe(false);
    expect(buildCustomRecipe({ title: { a: 1 }, cat: [] }, ctx()).ok).toBe(false);
  });

  it('corta textos enormes em vez de gravar tudo', () => {
    const r = buildCustomRecipe({ ...valid, title: 'x'.repeat(500), tip: 'y'.repeat(5000) }, ctx());
    if (!r.ok) throw new Error(r.error);
    expect(r.recipe.title.length).toBe(120);
    expect(r.recipe.tip!.length).toBe(600);
  });
});

describe('marmitas cadastradas: catálogo', () => {
  it('nextCustomN começa em 507 e segue o maior número', () => {
    expect(nextCustomN([])).toBe(CUSTOM_N_START);
    expect(nextCustomN([{ n: 507 }, { n: 510 }, { n: 508 }])).toBe(511);
  });

  it('toCatalogRecipe tira os campos do Admin e liga a foto ao id', () => {
    const r = buildCustomRecipe({ ...valid, hidden: true }, ctx());
    if (!r.ok) throw new Error(r.error);
    const com = toCatalogRecipe(r.recipe, true);
    const sem = toCatalogRecipe(r.recipe, false);
    expect(com.img).toBe(r.recipe.id);
    expect(sem.img).toBeNull();
    for (const k of ['hidden', 'createdAt', 'updatedAt']) expect(k in com).toBe(false);
    expect(com.custom).toBe(true);
  });
});
