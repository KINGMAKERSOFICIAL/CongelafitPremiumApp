import { useMemo, useState } from 'react';
import { RECIPES, getCategory, getRecipe } from '../data';
import { trackEvent } from '../lib/api';
import { fmtDM } from '../lib/dates';
import { ensureShopRecipe, usePlan, useShop } from '../lib/hooks';
import {
  DEFAULT_PICKS,
  MARMITA_SLOTS,
  MAX_PICKS,
  batchPlan,
  fillMarmitas,
  isMarmita,
  suggestMarmitas,
  swapMarmita,
} from '../lib/marmitas';
import { weekDays, weekRecipeCounts, type Slot } from '../lib/planner';
import { useFavorites } from '../lib/store';
import { toast } from '../lib/toast';
import type { Recipe } from '../types';
import { Icon } from './Icon';
import { imgUrl } from './Photo';
import { PeopleStepper } from './PeopleStepper';
import { RecipePicker } from './RecipePicker';
import { Sheet } from './Sheet';

/**
 * "Marmitas da semana": poucas receitas que congelam bem, repetidas pelos dias, com uma lista de
 * compras só. Vale para todos os perfis (admin e membros): não depende de permissão.
 */
export function MarmitasSheet({
  open,
  onClose,
  weekStart,
  fromDate,
  people,
  onPeople,
}: {
  open: boolean;
  onClose: () => void;
  weekStart: string;
  /** Primeiro dia que ainda pode receber refeição (não preenche o que já passou). */
  fromDate?: string;
  people: number;
  onPeople: (n: number) => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Marmitas da semana" wide>
      <MarmitasBuilder
        weekStart={weekStart}
        fromDate={fromDate}
        people={people}
        onPeople={onPeople}
        onCancel={onClose}
        onBuilt={(r) => {
          onClose();
          toast(`Semana montada: ${r.meals} refeições e uma lista de compras só.`, {
            to: '/compras',
            linkLabel: 'Ver lista',
          });
        }}
      />
    </Sheet>
  );
}

export interface BuiltResult {
  meals: number;
  recipes: number;
}

/** O passo a passo das marmitas. Usado na janela do Planner e na tela de primeiro acesso. */
export function MarmitasBuilder({
  weekStart,
  fromDate,
  people,
  onPeople,
  onBuilt,
  onCancel,
}: {
  weekStart: string;
  fromDate?: string;
  people: number;
  onPeople: (n: number) => void;
  onBuilt: (r: BuiltResult) => void;
  /** Sem isto o botão "Cancelar" não aparece. */
  onCancel?: () => void;
}) {
  const { plan, set } = usePlan();
  const shop = useShop();
  const fav = useFavorites();
  const [seed, setSeed] = useState(() => `${weekStart}|${Date.now()}`);
  const [picks, setPicks] = useState<string[]>(() =>
    suggestMarmitas({ recipes: RECIPES, count: DEFAULT_PICKS, favorites: fav.list, seed }).map((r) => r.id),
  );
  const [slots, setSlots] = useState<Slot[]>(['almoco', 'jantar']);
  const [choosing, setChoosing] = useState(false);

  const recipes = picks.flatMap((id) => {
    const r = getRecipe(id);
    return r ? [r] : [];
  });

  const days = weekDays(weekStart).filter((d) => !fromDate || d >= fromDate);
  const preview = useMemo(() => {
    const res = fillMarmitas(plan, { weekStart, picks, slots, fromDate });
    const counts = new Map(
      [...weekRecipeCounts(res.plan, weekStart, fromDate)].filter(([id]) => picks.includes(id)),
    );
    return { ...res, lines: batchPlan(counts, people, getRecipe) };
  }, [plan, weekStart, picks, slots, fromDate, people]);

  const cookTimes = preview.lines.reduce((n, l) => n + l.batches, 0);
  const spare = preview.lines.reduce((n, l) => n + l.spare, 0);

  const nextSeed = () => `${seed}|${picks.join()}|${Math.random()}`;

  const suggestAgain = () => {
    const s = nextSeed();
    setSeed(s);
    setPicks(
      suggestMarmitas({ recipes: RECIPES, count: Math.max(picks.length, 1), favorites: fav.list, seed: s }).map(
        (r) => r.id,
      ),
    );
  };

  const swap = (r: Recipe) => {
    const other = swapMarmita(RECIPES, r, picks, nextSeed());
    if (!other) return toast('Não achei outra receita parecida.');
    setPicks((cur) => cur.map((id) => (id === r.id ? other.id : id)));
  };

  const toggleSlot = (s: Slot) =>
    setSlots((cur) => {
      if (!cur.includes(s)) return [...cur, s];
      return cur.length > 1 ? cur.filter((x) => x !== s) : cur;
    });

  const build = () => {
    if (!picks.length) return toast('Escolha pelo menos uma receita.');
    if (preview.meals === 0) return toast('Não há refeição vazia nesses dias.');
    set(() => preview.plan);
    shop.setRec((cur) => preview.lines.reduce((acc, l) => ensureShopRecipe(acc, l.id, l.batches), cur));
    trackEvent('week_built', 'marmitas', `${picks.length} receitas, ${preview.meals} refeições, ${people} pessoas`);
    trackEvent('shopping_update', weekStart, `Lista das marmitas (${picks.length} receitas)`);
    onBuilt({ meals: preview.meals, recipes: picks.length });
  };

  return (
    <div className="marmitas">
      <p className="sheet-msg">
        Escolha de 1 a {MAX_PICKS} pratos que <b>congelam bem</b>. O app repete cada um pelos dias, mostra
        quantas vezes cozinhar e monta uma lista de compras só — é o “cozinhe uma vez e congele”.
      </p>

      <ul className="marmita-list" aria-label="Receitas escolhidas">
        {recipes.map((r) => (
          <li key={r.id}>
            <span className="marmita-pic">
              {r.img ? (
                <img src={imgUrl(r.img, true)} alt="" width={64} height={42} loading="lazy" decoding="async" />
              ) : (
                <span className="thumb-empty" aria-hidden="true" />
              )}
            </span>
            <span className="t">
              <b>{r.title}</b>
              <small>
                {getCategory(r.cat)?.name} · {r.kcal} kcal por porção
                {r.rende ? ` · rende ${r.rende.n}` : ''}
              </small>
            </span>
            <button
              type="button"
              className="icon-btn sm"
              onClick={() => swap(r)}
              aria-label={`Trocar ${r.title} por outra receita parecida`}
            >
              <Icon name="reset" size={16} />
            </button>
            <button
              type="button"
              className="icon-btn sm"
              onClick={() => setPicks((cur) => cur.filter((id) => id !== r.id))}
              aria-label={`Tirar ${r.title}`}
            >
              <Icon name="close" size={16} />
            </button>
          </li>
        ))}
        {recipes.length === 0 && <li className="empty">Nenhuma receita escolhida ainda.</li>}
      </ul>

      <div className="marmita-actions">
        <button type="button" className="btn ghost sm" onClick={() => setChoosing(true)} disabled={picks.length >= MAX_PICKS}>
          <Icon name="plus" size={16} /> Escolher outra
        </button>
        <button type="button" className="btn ghost sm" onClick={suggestAgain}>
          <Icon name="spark" size={16} /> Sugerir outras
        </button>
      </div>

      <div className="marmita-fields">
        <div className="field">
          <span className="label" id="m-slots">
            Em quais refeições
          </span>
          <div className="chips" role="group" aria-labelledby="m-slots">
            {MARMITA_SLOTS.map((s) => (
              <button
                key={s.id}
                type="button"
                className={`chip ${slots.includes(s.id) ? 'on' : ''}`}
                aria-pressed={slots.includes(s.id)}
                onClick={() => toggleSlot(s.id)}
              >
                {s.name}
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <span className="label" id="m-people">
            Quantas pessoas comem
          </span>
          <PeopleStepper value={people} onChange={onPeople} labelledBy="m-people" />
        </div>
      </div>

      <section className="marmita-summary" aria-live="polite">
        {days.length === 0 ? (
          <p>Esta semana já acabou. Vá para a próxima.</p>
        ) : picks.length === 0 ? (
          <p>Escolha ao menos uma receita para ver quanto cozinhar.</p>
        ) : preview.meals === 0 ? (
          <p>
            Todas as refeições escolhidas de {fmtDM(days[0])} a {fmtDM(days[days.length - 1])} já estão
            preenchidas. Limpe a semana ou escolha outras refeições.
          </p>
        ) : (
          <>
            <p>
              <b>{preview.meals}</b> {preview.meals === 1 ? 'refeição' : 'refeições'} de {fmtDM(days[0])} a{' '}
              {fmtDM(days[days.length - 1])}. Você cozinha <b>{cookTimes}×</b> na semana
              {spare > 0 ? ` e ainda sobram ${spare} ${spare === 1 ? 'porção' : 'porções'} para o freezer` : ''}.
            </p>
            <ul>
              {preview.lines.map((l) => (
                <li key={l.id}>
                  <span>{l.title}</span>
                  <span>
                    {l.meals}× na semana · cozinhar <b>{l.batches}×</b>
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <div className="sheet-actions">
        {onCancel && (
          <button type="button" className="btn ghost" onClick={onCancel}>
            Cancelar
          </button>
        )}
        <button type="button" className="btn" onClick={build} disabled={!picks.length || preview.meals === 0}>
          <Icon name="snow" size={18} /> Montar semana e lista
        </button>
      </div>
      <p className="small">
        O app só preenche refeições vazias — o que você já planejou continua como está.
      </p>

      <RecipePicker
        open={choosing}
        title="Escolher marmita"
        note="Aqui só aparecem pratos que congelam bem."
        filter={isMarmita}
        onClose={() => setChoosing(false)}
        onPick={(r) => {
          setPicks((cur) => (cur.includes(r.id) || cur.length >= MAX_PICKS ? cur : [...cur, r.id]));
          setChoosing(false);
        }}
      />
    </div>
  );
}
