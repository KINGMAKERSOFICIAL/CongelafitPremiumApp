import { describe, expect, it } from 'vitest';
import { RECIPES, getRecipe, search } from '../data';
import {
  CONTEXT_BUDGET,
  buildAssistantContext,
  citedRecipes,
  freezerLines,
  keywords,
  plainAnswer,
  planLines,
  relatedRecipes,
} from './assistantContext';
import type { FreezerItem } from './freezer';
import type { Plan } from './planner';

const TODAY = '2026-12-17'; // quinta-feira

const item = (o: Partial<FreezerItem>): FreezerItem => ({
  id: 'i1',
  recipeId: null,
  name: 'Frango desfiado',
  portions: 4,
  unit: 'porção',
  frozenOn: '2026-11-01',
  months: 3,
  note: '',
  ...o,
});

describe('palavras da pergunta', () => {
  it('fica só com o assunto, sem acento e sem palavras de ligação', () => {
    expect(keywords('Posso congelar abobrinha recheada?')).toEqual(['abobrinha', 'recheada']);
    expect(keywords('Quanto tempo dura o frango no freezer?')).toEqual(['frango']);
    expect(keywords('e aí?')).toEqual([]);
  });
});

describe('receitas relacionadas', () => {
  it('acha receitas pelo assunto e não passa do limite', () => {
    const r = relatedRecipes('posso congelar abobrinha?', search);
    expect(r.length).toBeGreaterThan(0);
    expect(r.length).toBeLessThanOrEqual(6);
    expect(new Set(r.map((x) => x.id)).size).toBe(r.length);
  });
  it('sem assunto, nenhuma receita', () => {
    expect(relatedRecipes('oi, tudo bem?', search)).toEqual([]);
  });
});

describe('freezer e cardápio no contexto', () => {
  it('marca o que passou do prazo e o que vence logo', () => {
    const lines = freezerLines(
      [
        item({ id: 'a', name: 'Sopa', frozenOn: '2026-01-01', months: 3 }),
        item({ id: 'b', name: 'Molho', frozenOn: '2026-09-20', months: 3 }),
        item({ id: 'c', name: 'Bolo', frozenOn: '2026-12-10', months: 3 }),
      ],
      TODAY,
    );
    expect(lines[0]).toContain('Sopa');
    expect(lines[0]).toContain('PASSOU DO PRAZO');
    expect(lines[1]).toContain('consumir logo');
    expect(lines[2]).not.toContain('[');
  });

  it('limita a lista e avisa quantos ficaram de fora', () => {
    const many = Array.from({ length: 20 }, (_, n) => item({ id: `x${n}`, name: `Item ${n}` }));
    const lines = freezerLines(many, TODAY);
    expect(lines).toHaveLength(15);
    expect(lines[14]).toContain('e mais 6 itens');
  });

  it('lista a semana de segunda a domingo e marca hoje', () => {
    const id = RECIPES[0].id;
    const plan: Plan = { '2026-12-14': { almoco: [id] }, [TODAY]: { jantar: [id] } };
    const lines = planLines(plan, TODAY, (x) => getRecipe(x)?.title);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('seg 14/12');
    expect(lines[1]).toContain('(hoje)');
    expect(lines[1]).toContain('jantar');
  });
});

describe('contexto completo', () => {
  const base = {
    today: TODAY,
    people: 2,
    items: [item({})],
    plan: {} as Plan,
    find: search,
    getRecipe,
  };

  it('cabe no limite, cita receitas e não leva o passo a passo', () => {
    const ctx = buildAssistantContext({ ...base, question: 'Posso congelar abobrinha?' });
    expect(ctx.text.length).toBeLessThanOrEqual(CONTEXT_BUDGET);
    expect(ctx.text).toContain('Pessoas na casa: 2');
    expect(ctx.text).toContain('Frango desfiado');
    expect(ctx.text).toContain('RECEITAS RELACIONADAS');
    expect(ctx.text).toContain('kcal');
    for (const r of ctx.recipes) expect(ctx.text).not.toContain(r.steps[0]);
    expect(ctx.text).not.toMatch(/@/);
  });

  it('freezer vazio e cardápio vazio viram frases claras', () => {
    const ctx = buildAssistantContext({ ...base, items: [], question: 'oi' });
    expect(ctx.text).toContain('FREEZER: vazio.');
    expect(ctx.text).toContain('ainda não montado');
    expect(ctx.recipes).toEqual([]);
  });
});

describe('resposta da IA', () => {
  it('tira marcações que o app não desenha', () => {
    expect(plainAnswer('**Pode sim.**\n\n* Embale bem\n* Etiquete\n\n\n\n## Dica\nUse pote.')).toBe(
      'Pode sim.\n\n• Embale bem\n• Etiquete\n\nDica\nUse pote.',
    );
  });

  it('acha as receitas citadas pelo nome', () => {
    const [a, b] = RECIPES;
    expect(citedRecipes(`Que tal ${a.title.toUpperCase()}?`, [a, b]).map((r) => r.id)).toEqual([a.id]);
    expect(citedRecipes('nada aqui', [a, b])).toEqual([]);
  });
});
