import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { MarmitasSheet } from '../components/MarmitasSheet';
import { PeopleStepper } from '../components/PeopleStepper';
import { imgUrl } from '../components/Photo';
import { RecipePicker } from '../components/RecipePicker';
import { ConfirmSheet, Sheet } from '../components/Sheet';
import { RECIPES, getRecipe } from '../data';
import { WEEKDAYS, addDays, fmtDM, startOfWeek } from '../lib/dates';
import { ensureShopRecipe, usePeople, usePlan, useShop, useToday } from '../lib/hooks';
import { batchPlan } from '../lib/marmitas';
import {
  GOALS,
  SLOTS,
  addTo,
  clearWeek,
  dayKcal,
  generateWeek,
  recipesIn,
  removeFrom,
  weekDays,
  weekRecipeCounts,
  type Goal,
  type Slot,
} from '../lib/planner';
import { trackEvent } from '../lib/api';
import { useFavorites } from '../lib/store';
import { toast } from '../lib/toast';
import { basisLabel } from '../lib/text';

export function Planner() {
  const today = useToday();
  const { plan, set } = usePlan();
  const shop = useShop();
  const fav = useFavorites();
  const thisWeek = startOfWeek(today);
  const [weekStart, setWeekStart] = useState(thisWeek);
  const [picker, setPicker] = useState<{ date: string; slot: Slot } | null>(null);
  const [auto, setAuto] = useState(false);
  const [goal, setGoal] = useState<Goal>('equilibrado');
  const [freezableOnly, setFreezableOnly] = useState(true);
  const [marmitas, setMarmitas] = useState(false);
  const [people, setPeople] = usePeople();
  const [confirmClear, setConfirmClear] = useState(false);

  const days = weekDays(weekStart);
  const isCurrent = weekStart === thisWeek;
  const fromDate = days.includes(today) ? today : weekStart < today ? addDays(weekStart, 7) : weekStart;
  const counts = useMemo(() => weekRecipeCounts(plan, weekStart, fromDate), [plan, weekStart, fromDate]);
  const total = useMemo(() => weekRecipeCounts(plan, weekStart).size, [plan, weekStart]);
  const batches = useMemo(() => batchPlan(counts, people, getRecipe), [counts, people]);
  const cookTimes = batches.reduce((n, l) => n + l.batches, 0);
  const repeated = batches.filter((l) => l.meals > 1);

  // Ao abrir, rola até hoje só se a semana já tem refeições. Com a semana vazia, a tela fica no topo, onde
  // estão "Marmitas da semana" e "Montar cardápio" (antes pulava direto para hoje e escondia os botões).
  // O total é lido por ref para a tela não rolar de novo quando a pessoa adiciona a primeira receita.
  const totalRef = useRef(total);
  totalRef.current = total;
  // Espera um quadro: o Layout volta ao topo a cada troca de rota e, se a rolagem viesse antes disso, ele a desfazia.
  useEffect(() => {
    if (!isCurrent || totalRef.current === 0) return;
    const id = requestAnimationFrame(() => {
      document.getElementById(`dia-${today}`)?.scrollIntoView({ block: 'start' });
    });
    return () => cancelAnimationFrame(id);
  }, [isCurrent, today]);

  const build = () => {
    const res = generateWeek(plan, {
      weekStart,
      goal,
      recipes: RECIPES,
      favorites: fav.list,
      fromDate: days.includes(today) ? today : undefined,
      variation: Math.floor(Math.random() * 1_000_000),
      freezableOnly,
    });
    set(() => res.plan);
    trackEvent('planner_update', goal, `Cardápio automático (${res.added} refeições)`);
    if (res.added > 0) trackEvent('week_built', 'cardapio', `${res.added} refeições, ${goal}`);
    setAuto(false);
    toast(
      res.added
        ? `Cardápio montado: ${res.added} receitas adicionadas.`
        : 'Todas as refeições já estão preenchidas.',
    );
  };

  const toShopping = () => {
    if (counts.size === 0) return toast('Planeje algumas receitas primeiro.');
    shop.setRec((cur) => batches.reduce((acc, l) => ensureShopRecipe(acc, l.id, l.batches), cur));
    trackEvent('shopping_update', weekStart, `Lista da semana (${counts.size} receitas)`);
    toast(
      `${counts.size} ${counts.size === 1 ? 'receita' : 'receitas'} na lista de compras, para ${people} ${people === 1 ? 'pessoa' : 'pessoas'}.`,
      { to: '/compras', linkLabel: 'Ver lista' },
    );
  };

  return (
    <div className="page">
      <header className="page-head row">
        <div>
          <p className="eyebrow">Planner</p>
          <h1>
            {fmtDM(weekStart)} a {fmtDM(addDays(weekStart, 6))}
          </h1>
          <p>
            {total === 0
              ? 'Planeje suas refeições da semana e gere a lista de compras com um toque.'
              : `${total} ${total === 1 ? 'receita planejada' : 'receitas planejadas'} nesta semana.`}
          </p>
        </div>
        <div className="week-nav" role="group" aria-label="Trocar de semana">
          <button
            type="button"
            className="icon-btn"
            onClick={() => setWeekStart(addDays(weekStart, -7))}
            aria-label="Semana anterior"
          >
            <Icon name="back" />
          </button>
          <button type="button" className="chip" onClick={() => setWeekStart(thisWeek)} disabled={isCurrent}>
            Hoje
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setWeekStart(addDays(weekStart, 7))}
            aria-label="Próxima semana"
          >
            <Icon name="arrow" />
          </button>
        </div>
      </header>

      <div className="toolbar-actions">
        <button type="button" className="btn" onClick={() => setMarmitas(true)}>
          <Icon name="snow" size={18} /> Marmitas da semana
        </button>
        <button type="button" className="btn ghost" onClick={() => setAuto(true)}>
          <Icon name="spark" size={18} /> Montar cardápio
        </button>
        <button type="button" className="btn ghost" onClick={toShopping}>
          <Icon name="cart" size={18} /> Lista de compras da semana
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={() => setConfirmClear(true)}
          aria-label="Limpar a semana"
          disabled={total === 0}
        >
          <Icon name="trash" />
        </button>
      </div>

      <section className="card batch-card" aria-labelledby="b-t">
        <div className="batch-head">
          <h2 id="b-t">Quanto cozinhar</h2>
          <PeopleStepper value={people} onChange={setPeople} />
        </div>
        {counts.size === 0 ? (
          <p className="small">
            Planeje as refeições e o app calcula quantas vezes cozinhar cada receita e quanto comprar para as
            pessoas da casa. Para congelar de uma vez, use <b>Marmitas da semana</b>.
          </p>
        ) : (
          <>
            <p>
              {counts.size} {counts.size === 1 ? 'receita' : 'receitas'} na semana: cozinhe{' '}
              <b>{cookTimes}×</b>
              {repeated.length ? ' e congele o que sobrar.' : '.'}
            </p>
            {repeated.length > 0 && (
              <ul className="batch-list">
                {repeated.map((l) => (
                  <li key={l.id}>
                    <Link to={`/receita/${l.id}`}>{l.title}</Link>
                    <span>
                      {l.meals}× na semana · cozinhar <b>{l.batches}×</b>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>

      <div className="days">
        {days.map((d, i) => {
          const kcal = dayKcal(plan, d, getRecipe);
          const dayEmpty = SLOTS.every((s) => recipesIn(plan, d, s.id).length === 0);
          return (
            <section
              key={d}
              id={`dia-${d}`}
              className={`day ${d === today ? 'today' : ''} ${d < today ? 'past' : ''}`}
              aria-labelledby={`h-${d}`}
            >
              <header>
                <h2 id={`h-${d}`}>
                  {WEEKDAYS[i]} <small>{fmtDM(d)}</small>
                  {d === today && <span className="pill ok">hoje</span>}
                </h2>
                {kcal > 0 && <span className="day-kcal">≈ {kcal} kcal</span>}
              </header>
              {dayEmpty && (
                <div className="slot-quick" role="group" aria-label={`Adicionar refeição em ${WEEKDAYS[i]}`}>
                  {SLOTS.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      className="add-slot"
                      onClick={() => setPicker({ date: d, slot: s.id })}
                    >
                      <Icon name="plus" size={15} /> {s.name}
                      <span className="sr"> de {WEEKDAYS[i]}</span>
                    </button>
                  ))}
                </div>
              )}
              {!dayEmpty &&
                SLOTS.map((s) => {
                  const ids = recipesIn(plan, d, s.id);
                  return (
                    <div key={s.id} className="slot">
                      <h3>{s.name}</h3>
                      <ul>
                        {ids.map((id) => {
                          const r = getRecipe(id);
                          if (!r) return null;
                          return (
                            <li key={id}>
                              <Link to={`/receita/${r.id}`} className="slot-recipe">
                                {r.img ? (
                                  <img
                                    src={imgUrl(r.img, true)}
                                    alt=""
                                    width={56}
                                    height={36}
                                    loading="lazy"
                                    decoding="async"
                                  />
                                ) : (
                                  <span className="thumb-empty" aria-hidden="true" />
                                )}
                                <span>
                                  <b>{r.title}</b>
                                  <small>
                                    {r.kcal} kcal {basisLabel(r.basis)}
                                  </small>
                                </span>
                              </Link>
                              <button
                                type="button"
                                className="icon-btn sm"
                                aria-label={`Tirar ${r.title} de ${s.name} (${WEEKDAYS[i]})`}
                                onClick={() => set((cur) => removeFrom(cur, d, s.id, id))}
                              >
                                <Icon name="close" size={16} />
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                      <button
                        type="button"
                        className="add-slot"
                        onClick={() => setPicker({ date: d, slot: s.id })}
                      >
                        <Icon name="plus" size={15} /> Adicionar
                        <span className="sr">
                          {' '}
                          em {s.name} de {WEEKDAYS[i]}
                        </span>
                      </button>
                    </div>
                  );
                })}
            </section>
          );
        })}
      </div>
      <p className="small foot-note">
        As calorias do dia somam uma porção (ou unidade) de cada receita planejada e são estimativas. A lista
        de compras conta uma porção por pessoa em cada refeição e calcula quantas vezes cozinhar cada receita,
        pelo rendimento dela — por isso a mesma receita repetida na semana não é comprada em dobro.
      </p>

      <RecipePicker
        open={picker !== null}
        title={
          picker
            ? `${SLOTS.find((s) => s.id === picker.slot)?.name} · ${WEEKDAYS[days.indexOf(picker.date)]} ${fmtDM(picker.date)}`
            : ''
        }
        onClose={() => setPicker(null)}
        onPick={(r) => {
          if (picker) {
            set((cur) => addTo(cur, picker.date, picker.slot, r.id));
            trackEvent('planner_update', r.id, r.title);
          }
          setPicker(null);
          toast(`${r.title} adicionada.`);
        }}
      />

      <Sheet open={auto} onClose={() => setAuto(false)} title="Montar cardápio da semana">
        <p className="sheet-msg">
          Escolha o estilo. O app completa só as refeições vazias, sem repetir receita, e você troca o que
          quiser.
        </p>
        <div className="radio-cards" role="radiogroup" aria-label="Estilo do cardápio">
          {GOALS.map((g) => (
            <label key={g.id} className={`radio-card ${goal === g.id ? 'on' : ''}`}>
              <input
                type="radio"
                name="goal"
                value={g.id}
                checked={goal === g.id}
                onChange={() => setGoal(g.id)}
              />
              <b>{g.name}</b>
              <span>{g.hint}</span>
            </label>
          ))}
        </div>
        <label className="check-line">
          <input
            type="checkbox"
            checked={freezableOnly}
            onChange={(e) => setFreezableOnly(e.target.checked)}
          />
          <span>
            <b>Só receitas que congelam bem</b>
            <small>Deixa de fora salada, ovo mexido, suco e iogurte, que não vão ao freezer.</small>
          </span>
        </label>
        {fav.list.length > 0 && <p className="small">Suas receitas favoritas têm prioridade na escolha.</p>}
        <div className="sheet-actions">
          <button type="button" className="btn ghost" onClick={() => setAuto(false)}>
            Cancelar
          </button>
          <button type="button" className="btn" onClick={build}>
            <Icon name="spark" size={18} /> Montar
          </button>
        </div>
      </Sheet>

      <MarmitasSheet
        open={marmitas}
        onClose={() => setMarmitas(false)}
        weekStart={weekStart}
        fromDate={fromDate}
        people={people}
        onPeople={setPeople}
      />

      <ConfirmSheet
        open={confirmClear}
        title="Limpar a semana?"
        message="Todas as refeições planejadas desta semana serão removidas."
        confirmLabel="Limpar"
        onNo={() => setConfirmClear(false)}
        onYes={() => {
          set((cur) => clearWeek(cur, weekStart));
          setConfirmClear(false);
          toast('Semana limpa.');
        }}
      />
    </div>
  );
}
