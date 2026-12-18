/**
 * Marmitas cadastradas pelo administrador.
 *
 * Aqui fica só a lógica pura (validar o formulário, montar a receita, gerar o id): quem guarda no
 * banco, salva a foto e responde ao navegador é o `server.ts`. Assim dá para testar sem subir o servidor.
 *
 * A receita sai no mesmo formato das do livro (`Recipe`), então aparece em Receitas, na busca, no
 * Planner, no Freezer e em "Marmitas da semana" sem nenhum tratamento especial.
 */
import type { Recipe } from '../src/types.ts';
import type { StoredCustomRecipe } from './types.ts';

/** Primeiro número de receita cadastrada (as do livro vão de 1 a 506). */
export const CUSTOM_N_START = 507;

export const LIMITS = {
  title: { min: 3, max: 120 },
  kcal: { min: 1, max: 3000 },
  rende: { min: 1, max: 50 },
  timeMin: { min: 1, max: 1440 },
  months: { min: 1, max: 12 },
  items: { max: 60, each: 200 },
  steps: { max: 30, each: 1200 },
  tip: 600,
  portion: 80,
  how: 600,
  reheat: 600,
} as const;

export const DEFAULT_MONTHS = 3;
export const DEFAULT_HOW = 'Deixe esfriar por 30 minutos, divida em potes e congele com 2 cm livres no topo.';
export const DEFAULT_REHEAT =
  'Descongele na geladeira de um dia para o outro e aqueça em panela ou no micro-ondas até ficar bem quente, mexendo na metade.';

export interface CustomRecipeContext {
  /** Ids das categorias que existem no catálogo. */
  catIds: ReadonlySet<string>;
  /** Ids já usados (receitas do livro e as cadastradas). */
  takenIds: ReadonlySet<string>;
  /** Número da próxima receita cadastrada. */
  nextN: number;
  /** Ao editar: a receita que está sendo alterada (mantém id e número). */
  existing?: StoredCustomRecipe;
  /** Data e hora de agora (ISO). */
  now?: string;
}

export type CustomRecipeResult = { ok: true; recipe: StoredCustomRecipe } | { ok: false; error: string };

/** "Frango à Parmegiana!" → "frango-a-parmegiana". */
export function slugify(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
}

/** Id que não colide com nenhum dos já usados (acrescenta -2, -3…). */
export function uniqueId(title: string, taken: ReadonlySet<string>): string {
  const base = slugify(title) || 'marmita';
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const id = `${base}-${i}`;
    if (!taken.has(id)) return id;
  }
  return `${base}-${Date.now().toString(36)}`;
}

/** 40 → "40 min", 60 → "1 h", 100 → "1 h 40 min" (mesmo formato das receitas do livro). */
export function formatTime(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** Aceita texto com uma linha por item ou uma lista; tira vazios e corta o excesso. */
export function cleanLines(value: unknown, maxLines: number, maxLen: number): string[] {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/\r?\n/) : [];
  const out: string[] = [];
  for (const line of raw) {
    if (typeof line !== 'string') continue;
    const t = line
      .replace(/^\s*(?:[-•*·]|\d{1,2}[.)])\s+/, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, maxLen);
    if (t) out.push(t);
    if (out.length >= maxLines) break;
  }
  return out;
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function multiline(value: unknown, max: number): string {
  return typeof value === 'string'
    ? value
        .replace(/[ \t]+/g, ' ')
        .trim()
        .slice(0, max)
    : '';
}

function whole(value: unknown): number | null {
  const n =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value.replace(',', '.')) : NaN;
  return Number.isFinite(n) ? Math.round(n) : null;
}

function inRange(n: number | null, lim: { min: number; max: number }): n is number {
  return n !== null && n >= lim.min && n <= lim.max;
}

/**
 * Confere o formulário e monta a marmita. Devolve a mensagem de erro em português para o primeiro problema.
 * Nunca confia no que veio do navegador: tudo é cortado, convertido e conferido aqui.
 */
export function buildCustomRecipe(body: unknown, ctx: CustomRecipeContext): CustomRecipeResult {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const now = ctx.now ?? new Date().toISOString();

  const title = text(b.title, LIMITS.title.max);
  if (title.length < LIMITS.title.min) return { ok: false, error: 'Informe o nome da marmita.' };

  const cat = text(b.cat, 80);
  if (!cat || !ctx.catIds.has(cat)) return { ok: false, error: 'Escolha uma categoria da lista.' };

  const kcal = whole(b.kcal);
  if (!inRange(kcal, LIMITS.kcal)) {
    return {
      ok: false,
      error: `Informe as calorias por porção (de ${LIMITS.kcal.min} a ${LIMITS.kcal.max} kcal).`,
    };
  }

  const rendeN = whole(b.rende);
  if (!inRange(rendeN, LIMITS.rende)) {
    return {
      ok: false,
      error: `Informe quantas porções a receita rende (de ${LIMITS.rende.min} a ${LIMITS.rende.max}).`,
    };
  }

  let timeMin: number | null = null;
  if (b.timeMin !== undefined && b.timeMin !== null && b.timeMin !== '') {
    const t = whole(b.timeMin);
    if (!inRange(t, LIMITS.timeMin)) {
      return { ok: false, error: 'O tempo de preparo deve ficar entre 1 minuto e 24 horas (1440 min).' };
    }
    timeMin = t;
  }

  const items = cleanLines(b.items, LIMITS.items.max, LIMITS.items.each);
  if (items.length === 0) return { ok: false, error: 'Liste os ingredientes (um por linha).' };

  const steps = cleanLines(b.steps, LIMITS.steps.max, LIMITS.steps.each);
  if (steps.length === 0) return { ok: false, error: 'Escreva o modo de preparo (um passo por linha).' };

  let months = DEFAULT_MONTHS;
  if (b.months !== undefined && b.months !== null && b.months !== '') {
    const m = whole(b.months);
    if (!inRange(m, LIMITS.months)) {
      return {
        ok: false,
        error: `A validade no freezer deve ficar entre ${LIMITS.months.min} e ${LIMITS.months.max} meses.`,
      };
    }
    months = m;
  }

  const portion = text(b.portion, LIMITS.portion);
  const tip = multiline(b.tip, LIMITS.tip);
  const how = multiline(b.how, LIMITS.how) || DEFAULT_HOW;
  const reheat = multiline(b.reheat, LIMITS.reheat) || DEFAULT_REHEAT;

  const id = ctx.existing?.id ?? uniqueId(title, ctx.takenIds);
  const recipe: StoredCustomRecipe = {
    id,
    n: ctx.existing?.n ?? ctx.nextN,
    title,
    cat,
    img: null, // o servidor preenche na hora de entregar o catálogo, conforme a foto exista
    kcal,
    basis: 'porção',
    rende: { n: rendeN, one: 'porção', many: 'porções' },
    time: timeMin ? formatTime(timeMin) : null,
    timeMin,
    rest: null,
    items,
    groups: null,
    steps,
    ...(portion ? { portion } : {}),
    ...(tip ? { tip } : {}),
    freeze: { months, verdict: 'ok', how, reheat, serve: 'reheat' },
    custom: true,
    ...(b.hidden === true ? { hidden: true } : {}),
    createdAt: ctx.existing?.createdAt ?? now,
    updatedAt: now,
  };
  return { ok: true, recipe };
}

/** Número da próxima receita cadastrada. */
export function nextCustomN(list: readonly Pick<Recipe, 'n'>[]): number {
  return list.reduce((max, r) => Math.max(max, r.n), CUSTOM_N_START - 1) + 1;
}

/**
 * Receita como o membro enxerga: sem os campos de controle do Admin, e com `img` apontando para o
 * próprio id quando existe foto (assim a foto enviada no Admin aparece em todas as telas).
 */
export function toCatalogRecipe(r: StoredCustomRecipe, hasPhoto: boolean): Recipe {
  const { hidden: _hidden, createdAt: _c, updatedAt: _u, ...rest } = r;
  return { ...rest, img: hasPhoto ? r.id : null };
}
