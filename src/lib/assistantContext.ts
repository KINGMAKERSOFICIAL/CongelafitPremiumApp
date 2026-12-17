/**
 * O que o assistente "enxerga" quando a pessoa pergunta: um resumo curto do freezer, do cardápio da semana
 * e das receitas citadas na pergunta. Montado no aparelho e enviado junto da pergunta.
 * Não inclui e-mail, nome nem dados da conta, e não manda o passo a passo das receitas (só nome, calorias e
 * como congelar), para não virar um jeito de copiar o conteúdo.
 */
import { addDays, fmtDM, startOfWeek, WEEKDAYS_SHORT } from './dates';
import {
  expiryOf,
  freezeRuleFor,
  sortFifo,
  statusOf,
  statusText,
  unitText,
  type FreezerItem,
  type Verdict,
} from './freezer';
import { SLOTS, recipesIn, type Plan } from './planner';
import { norm } from './text';
import type { Recipe } from '../types';

export const CONTEXT_BUDGET = 3800;
const MAX_FREEZER = 14;
const MAX_RECIPES = 6;

const STOP = new Set(
  (
    'posso podem pode como fazer feito fazem esta estao esse essa isso para pela pelo com sem uma uns umas dos das nos nas ' +
    'qual quais quanto quantos quantas tempo dura durar dias meses mes meus minha minhas meu tenho temos tem hoje amanha ' +
    'semana receita receitas congelar congelado congelada congelados descongelar descongelo freezer cardapio ' +
    'almoco jantar cafe lanche comer fazer preparar prato pratos algo alguma algum sobre onde quando porque ' +
    'vale quero preciso ajuda ajudar dica dicas guardar guardo geladeira'
  ).split(' '),
);

/** Palavras da pergunta que valem como assunto (sem acento, sem "palavras de ligação"). */
export function keywords(question: string): string[] {
  const out: string[] = [];
  for (const w of norm(question).split(' ')) {
    if (w.length < 4 || STOP.has(w)) continue;
    // plural simples: "abobrinhas" → "abobrinha", "pães" já vem sem acento
    const s = w.length > 5 && w.endsWith('s') ? w.slice(0, -1) : w;
    if (!out.includes(s)) out.push(s);
  }
  return out.slice(0, 5);
}

/** Receitas ligadas ao assunto: primeiro as que têm todas as palavras, depois as que têm cada uma. */
export function relatedRecipes(
  question: string,
  find: (q: string) => Recipe[],
  limit = MAX_RECIPES,
): Recipe[] {
  const words = keywords(question);
  if (!words.length) return [];
  const seen = new Set<string>();
  const out: Recipe[] = [];
  const add = (list: Recipe[], max: number) => {
    let n = 0;
    for (const r of list) {
      if (out.length >= limit || n >= max) break;
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      out.push(r);
      n++;
    }
  };
  if (words.length > 1) add(find(words.join(' ')), limit);
  const per = Math.max(2, Math.ceil(limit / words.length));
  for (const w of words) add(find(w), per);
  return out;
}

const VERDICT_TEXT: Record<Verdict, string> = {
  ok: 'congela bem',
  caution: 'congela com cuidado',
  no: 'não é indicada para congelar',
};

export function recipeLine(r: Recipe): string {
  const rule = freezeRuleFor(r);
  const unit = r.basis === 'porção' ? 'porção' : r.basis === 'unidade' ? 'unidade' : 'colher';
  const how = rule.note ? `; ${rule.note}` : '';
  return `- ${r.title}: ${r.kcal} kcal por ${unit}; ${VERDICT_TEXT[rule.verdict]}${rule.verdict === 'no' ? '' : `, até ${rule.months} ${rule.months === 1 ? 'mês' : 'meses'}`}${how}`;
}

export function freezerLines(items: FreezerItem[], today: string): string[] {
  const sorted = sortFifo(items);
  const lines = sorted.slice(0, MAX_FREEZER).map((it) => {
    const st = statusOf(it, today);
    const flag = st === 'expired' ? ' [PASSOU DO PRAZO]' : st === 'soon' ? ' [consumir logo]' : '';
    return `- ${it.name}: ${it.portions} ${unitText(it.unit, it.portions)}, ${statusText(it, today)} (até ${fmtDM(expiryOf(it))})${flag}`;
  });
  if (sorted.length > MAX_FREEZER) lines.push(`- e mais ${sorted.length - MAX_FREEZER} itens`);
  return lines;
}

export function planLines(plan: Plan, today: string, title: (id: string) => string | undefined): string[] {
  const start = startOfWeek(today);
  const lines: string[] = [];
  for (let i = 0; i < 7; i++) {
    const date = addDays(start, i);
    const parts: string[] = [];
    for (const s of SLOTS) {
      const names = recipesIn(plan, date, s.id).flatMap((id) => {
        const t = title(id);
        return t ? [t] : [];
      });
      if (names.length) parts.push(`${s.name.toLowerCase()}: ${names.join(', ')}`);
    }
    if (parts.length)
      lines.push(
        `- ${WEEKDAYS_SHORT[i]} ${fmtDM(date)}${date === today ? ' (hoje)' : ''}: ${parts.join('; ')}`,
      );
  }
  return lines;
}

export interface ContextInput {
  question: string;
  today: string;
  people: number;
  items: FreezerItem[];
  plan: Plan;
  find: (q: string) => Recipe[];
  getRecipe: (id: string) => Recipe | undefined;
}

export interface AssistantContext {
  text: string;
  /** Receitas citadas no contexto: usadas para mostrar atalhos "Abrir receita" sob a resposta. */
  recipes: Recipe[];
}

export function buildAssistantContext(i: ContextInput): AssistantContext {
  const recipes = relatedRecipes(i.question, i.find);
  const fz = freezerLines(i.items, i.today);
  const pl = planLines(i.plan, i.today, (id) => i.getRecipe(id)?.title);
  const sections = [
    `Hoje: ${fmtDM(i.today)}. Pessoas na casa: ${i.people}.`,
    fz.length ? `FREEZER (o que vence primeiro vem antes):\n${fz.join('\n')}` : 'FREEZER: vazio.',
    pl.length ? `CARDÁPIO DESTA SEMANA:\n${pl.join('\n')}` : 'CARDÁPIO DESTA SEMANA: ainda não montado.',
    recipes.length ? `RECEITAS RELACIONADAS À PERGUNTA:\n${recipes.map(recipeLine).join('\n')}` : '',
  ].filter(Boolean);
  let text = sections.join('\n\n');
  if (text.length > CONTEXT_BUDGET) text = `${text.slice(0, CONTEXT_BUDGET - 1)}…`;
  return { text, recipes };
}

/** Tira marcações de markdown que o app não desenha (**negrito**, # títulos) e arruma as listas. */
export function plainAnswer(text: string): string {
  return text
    .replace(/\r/g, '')
    .replace(/\*\*(.+?)\*\*/gs, '$1')
    .replace(/__(.+?)__/gs, '$1')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]*[*-][ \t]+/gm, '• ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Receitas do contexto que a resposta cita pelo nome. */
export function citedRecipes(answer: string, recipes: Recipe[]): Recipe[] {
  const a = norm(answer);
  return recipes.filter((r) => a.includes(norm(r.title)));
}
