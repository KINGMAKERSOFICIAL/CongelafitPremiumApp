import { useEffect, useMemo, useRef, useState } from 'react';
import { RECIPES, getCategory, getRecipe } from '../data';
import { trackEvent } from '../lib/api';
import { fmtDM } from '../lib/dates';
import { ensureShopRecipe, usePlan, useShop } from '../lib/hooks';
import {
  DEFAULT_PICKS,
  MARMITA_SLOTS,
  MAX_PICKS,
  batchPlan,
  deckAdd,
  deckDecide,
  deckDrop,
  deckPick,
  deckRevisitSkipped,
  deckStart,
  deckUndo,
  fillMarmitas,
  isMarmita,
  marmitaDeck,
  suggestMarmitas,
  type DeckState,
  type DeckVerdict,
} from '../lib/marmitas';
import { weekDays, weekRecipeCounts, type Slot } from '../lib/planner';
import { useFavorites } from '../lib/store';
import { toast } from '../lib/toast';
import { Icon } from './Icon';
import { MarmitaDeck } from './MarmitaDeck';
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

/** Quando restam poucos cartões no baralho, entram mais. */
const DECK_LOW = 6;

/** O passo a passo das marmitas. Usado na janela do Planner e na tela de primeiro acesso. */
export function MarmitasBuilder({
  weekStart,
  fromDate,
  people,
  onPeople,
  onBuilt,
}: {
  weekStart: string;
  fromDate?: string;
  people: number;
  onPeople: (n: number) => void;
  onBuilt: (r: BuiltResult) => void;
}) {
  const { plan, set } = usePlan();
  const shop = useShop();
  const fav = useFavorites();
  const [seed] = useState(() => `${weekStart}|${Date.now()}`);
  const [deck, setDeck] = useState<DeckState>(() =>
    deckStart(marmitaDeck({ recipes: RECIPES, favorites: fav.list, seed }).map((r) => r.id)),
  );
  const deckRef = useRef(deck);
  deckRef.current = deck;
  const batchNo = useRef(0);
  const [stage, setStage] = useState<'escolher' | 'montar'>('escolher');
  const [slots, setSlots] = useState<Slot[]>(['almoco', 'jantar']);
  const [choosing, setChoosing] = useState(false);
  const [announce, setAnnounce] = useState('');

  const picks = deck.picks;
  const recipes = picks.flatMap((id) => {
    const r = getRecipe(id);
    return r ? [r] : [];
  });
  const top = getRecipe(deck.queue[0] ?? '');
  const next = getRecipe(deck.queue[1] ?? '');
  const skipped = deck.history.filter((h) => h.verdict === 'pular').length;

  // Poucos cartões na fila: entram mais, sem repetir o que a pessoa já viu.
  useEffect(() => {
    if (deck.queue.length >= DECK_LOW) return;
    const seen = [...deck.queue, ...deck.picks, ...deck.history.map((h) => h.id)];
    batchNo.current += 1;
    const ids = marmitaDeck({
      recipes: RECIPES,
      favorites: fav.list,
      exclude: seen,
      seed: `${seed}|${batchNo.current}`,
    }).map((r) => r.id);
    if (ids.length) setDeck((d) => deckAdd(d, ids));
  }, [deck, seed, fav.list]);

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

  const decide = (v: DeckVerdict) => {
    const cur = deckRef.current;
    const r = getRecipe(cur.queue[0] ?? '');
    if (!r) return;
    const nd = deckDecide(cur, v);
    setDeck(nd);
    if (v === 'quero') {
      setAnnounce(`${r.title} escolhida. ${nd.picks.length} de ${MAX_PICKS}.`);
      if (nd.picks.length >= MAX_PICKS) {
        toast(`Você chegou a ${MAX_PICKS} marmitas.`);
        setStage('montar');
      }
    } else {
      setAnnounce(`${r.title} pulada.`);
    }
  };

  const undo = () => {
    const cur = deckRef.current;
    const last = cur.history[cur.history.length - 1];
    if (!last) return;
    setDeck(deckUndo(cur));
    setAnnounce(`Voltou: ${getRecipe(last.id)?.title ?? 'receita'}.`);
  };

  const drop = (id: string) => {
    const nd = deckDrop(deckRef.current, id);
    setDeck(nd);
    setAnnounce(`${getRecipe(id)?.title ?? 'Receita'} saiu das escolhidas.`);
    if (nd.picks.length === 0) setStage('escolher');
  };

  // "Escolher por mim": completa até 3 pratos variados e já mostra a conferência.
  const autoPick = () => {
    let d = deckRef.current;
    const need = Math.max(0, DEFAULT_PICKS - d.picks.length);
    const sug = suggestMarmitas({
      recipes: RECIPES,
      count: need,
      exclude: d.picks,
      favorites: fav.list,
      seed: `${seed}|auto|${d.history.length}|${Date.now()}`,
    });
    for (const r of sug) d = deckPick(d, r.id);
    setDeck(d);
    if (d.picks.length) setStage('montar');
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
    trackEvent(
      'week_built',
      'marmitas',
      `${picks.length} receitas, ${preview.meals} refeições, ${people} pessoas`,
    );
    trackEvent('shopping_update', weekStart, `Lista das marmitas (${picks.length} receitas)`);
    onBuilt({ meals: preview.meals, recipes: picks.length });
  };

  const picker = (
    <RecipePicker
      open={choosing}
      title="Escolher marmita"
      note="Aqui só aparecem pratos que congelam bem."
      filter={isMarmita}
      onClose={() => setChoosing(false)}
      onPick={(r) => {
        const nd = deckPick(deckRef.current, r.id);
        setDeck(nd);
        setChoosing(false);
        if (nd.picks.length >= MAX_PICKS) setStage('montar');
      }}
    />
  );

  const live = (
    <p className="sr" role="status" aria-live="polite">
      {announce}
    </p>
  );

  /* ───────── etapa 1: escolher deslizando ───────── */
  if (stage === 'escolher') {
    return (
      <div className="marmitas deck-stage">
        <div className="deck-head">
          <p className="deck-count">
            <b>{picks.length}</b> de {MAX_PICKS} escolhidas
          </p>
          <div className="deck-head-actions">
            <button
              type="button"
              className="icon-btn sm"
              onClick={() => setChoosing(true)}
              aria-label="Procurar um prato na lista"
            >
              <Icon name="search" size={16} />
            </button>
            <button type="button" className="link-btn" onClick={autoPick}>
              <Icon name="spark" size={15} /> Escolher por mim
            </button>
          </div>
        </div>
        <p className="deck-hint">
          Arraste: <b>direita</b> escolhe · <b>esquerda</b> pula
        </p>

        {top ? (
          <MarmitaDeck
            top={top}
            next={next}
            full={picks.length >= MAX_PICKS}
            canUndo={deck.history.length > 0}
            onDecide={decide}
            onUndo={undo}
          />
        ) : (
          <div className="deck-empty">
            <p>
              <b>Você viu todas as sugestões.</b>
            </p>
            <div className="marmita-actions">
              {skipped > 0 && (
                <button
                  type="button"
                  className="btn ghost sm"
                  onClick={() => setDeck(deckRevisitSkipped(deckRef.current))}
                >
                  <Icon name="reset" size={16} /> Rever as {skipped} puladas
                </button>
              )}
              <button type="button" className="btn ghost sm" onClick={() => setChoosing(true)}>
                <Icon name="search" size={16} /> Procurar na lista
              </button>
            </div>
          </div>
        )}

        <div className="deck-foot">
          <div className="deck-foot-info">
            {recipes.length > 0 ? (
              <>
                <ul className="deck-picks" aria-label="Receitas escolhidas">
                  {recipes.map((r) => (
                    <li key={r.id}>
                      <button
                        type="button"
                        onClick={() => drop(r.id)}
                        aria-label={`Tirar ${r.title}`}
                        title={r.title}
                      >
                        {r.img ? (
                          <img src={imgUrl(r.img, true)} alt="" width={44} height={44} decoding="async" />
                        ) : (
                          <span className="thumb-empty" aria-hidden="true" />
                        )}
                        <span className="x" aria-hidden="true">
                          <Icon name="close" size={11} />
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                <p className="deck-cook">
                  {preview.meals > 0
                    ? `${recipes.length} ${recipes.length === 1 ? 'prato' : 'pratos'} · cozinhar ${cookTimes}×`
                    : `${recipes.length} ${recipes.length === 1 ? 'prato' : 'pratos'}`}
                </p>
              </>
            ) : (
              <p className="deck-cook empty">Nenhuma escolhida ainda.</p>
            )}
          </div>
          <button type="button" className="btn" onClick={() => setStage('montar')} disabled={!picks.length}>
            Continuar
          </button>
        </div>
        {live}
        {picker}
      </div>
    );
  }

  /* ───────── etapa 2: conferir e montar ───────── */
  return (
    <div className="marmitas">
      <p className="sheet-msg">
        Confira os pratos, as refeições e quantas pessoas comem. O app repete cada prato pelos dias, mostra
        quantas vezes cozinhar e monta uma lista de compras só — é o “cozinhe uma vez e congele”.
      </p>

      <ul className="marmita-list" aria-label="Receitas escolhidas">
        {recipes.map((r) => (
          <li key={r.id}>
            <span className="marmita-pic">
              {r.img ? (
                <img
                  src={imgUrl(r.img, true)}
                  alt=""
                  width={64}
                  height={42}
                  loading="lazy"
                  decoding="async"
                />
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
              onClick={() => drop(r.id)}
              aria-label={`Tirar ${r.title}`}
            >
              <Icon name="close" size={16} />
            </button>
          </li>
        ))}
      </ul>

      <div className="marmita-actions">
        <button
          type="button"
          className="btn ghost sm"
          onClick={() => setStage('escolher')}
          disabled={picks.length >= MAX_PICKS}
        >
          <Icon name="plus" size={16} /> Escolher mais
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
              {spare > 0
                ? ` e ainda sobram ${spare} ${spare === 1 ? 'porção' : 'porções'} para o freezer`
                : ''}
              .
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
        <button type="button" className="btn ghost" onClick={() => setStage('escolher')}>
          Voltar
        </button>
        <button type="button" className="btn" onClick={build} disabled={!picks.length || preview.meals === 0}>
          <Icon name="snow" size={18} /> Montar semana e lista
        </button>
      </div>
      <p className="small">O app só preenche refeições vazias — o que você já planejou continua como está.</p>
      {live}
      {picker}
    </div>
  );
}
