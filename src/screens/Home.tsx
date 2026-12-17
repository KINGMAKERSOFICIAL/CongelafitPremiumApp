import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { InstallAppButton } from '../components/InstallAppButton';
import { RecipeCard } from '../components/RecipeCard';
import { RECIPES, getRecipe } from '../data';
import { WEEKDAYS, fmtDM, weekdayIndex } from '../lib/dates';
import { STATUS_LABEL, sortFifo, statusOf, statusText, summarize, unitText } from '../lib/freezer';
import { useAssistantStatus } from '../lib/assistant';
import { useFreezer, usePlan, useShopLines, useToday } from '../lib/hooks';
import { needsFirstWeek } from '../lib/marmitas';
import { SLOTS, recipesIn } from '../lib/planner';
import { achievements, nextStep, planStreak, weekProgress } from '../lib/progress';
import { useFavorites } from '../lib/store';
import type { Recipe } from '../types';

const ASK_SHORTCUT = { to: '/assistente', label: 'Perguntar', icon: 'spark' };
const SHORTCUTS = [
  { to: '/buscar', label: 'Buscar', icon: 'search' },
  { to: '/favoritos', label: 'Favoritas', icon: 'heart' },
  { to: '/guias', label: 'Guias', icon: 'shield' },
];

export function Home() {
  const today = useToday();
  const { items } = useFreezer();
  const { plan } = usePlan();
  const shop = useShopLines();
  const fav = useFavorites();
  const { status: ai } = useAssistantStatus();

  const sum = summarize(items, today);
  const next = useMemo(() => sortFifo(items).slice(0, 3), [items]);
  const meals = SLOTS.flatMap((s) => {
    const rs = recipesIn(plan, today, s.id).flatMap((id) => {
      const r = getRecipe(id);
      return r ? [r] : [];
    });
    return rs.length ? [{ slot: s, recipes: rs }] : [];
  });

  const daily = useMemo(() => {
    const day = Math.floor(Date.parse(`${today}T12:00:00Z`) / 86_400_000);
    const pool = RECIPES.filter((r) => r.img && r.basis === 'porção');
    const picks: Recipe[] = [];
    for (let k = 0; picks.length < 3 && k < 30; k++) {
      const r = pool[(day * 37 + k * 131) % pool.length];
      if (!picks.includes(r)) picks.push(r);
    }
    return picks;
  }, [today]);

  const firstWeek = needsFirstWeek(plan, shop.recipes.length);
  const alerts = sum.soon + sum.expired;
  const weekInput = { plan, today, items, shopLines: shop.lines.length, shopOpen: shop.open };
  const progress = weekProgress(weekInput);
  const streak = planStreak(plan, today);
  const badges = achievements(weekInput);
  const step = nextStep({ ...weekInput, firstWeek });

  return (
    <div className="page dash">
      <header className="page-head">
        <p className="eyebrow">{WEEKDAYS[weekdayIndex(today)]}</p>
        <div className="dash-date-row">
          <h1>Hoje, {fmtDM(today)}</h1>
          <div className="dash-head-actions">
            <InstallAppButton variant="home" />
            <Link to="/receitas" className="dash-recipe-count">
              <Icon name="book" size={16} />
              <b>{RECIPES.length}</b> receitas
            </Link>
          </div>
        </div>
      </header>

      {firstWeek ? (
        <section className="card start-card" aria-labelledby="d-start">
          <div>
            <p className="eyebrow">Comece por aqui · 2 minutos</p>
            <h2 id="d-start">{step.title}</h2>
            <p>3 pratos, quanto cozinhar e a lista no WhatsApp.</p>
          </div>
          <Link to={step.to} className="btn">
            <Icon name="snow" size={18} /> {step.cta}
          </Link>
        </section>
      ) : (
        <section className={`card next-card ${step.id}`} aria-labelledby="d-next">
          <div>
            <p className="eyebrow">Agora</p>
            <h2 id="d-next">{step.title}</h2>
          </div>
          <Link to={step.to} className={step.id === 'done' ? 'btn ghost' : 'btn'}>
            {step.cta} <Icon name="arrow" size={16} />
          </Link>
        </section>
      )}

      {!firstWeek && (
        <section className="card week-card" aria-labelledby="d-week">
          <div className="week-head">
            <h2 id="d-week">Sua semana</h2>
            {streak > 0 && (
              <span className="streak" title="Semanas seguidas com cardápio planejado">
                <Icon name="flame" size={16} /> {streak} {streak === 1 ? 'semana' : 'semanas'}
              </span>
            )}
            <span className="week-count" aria-label={`${progress.done} de ${progress.total} passos`}>
              {progress.done}/{progress.total}
            </span>
          </div>
          <div
            className="week-bar"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress.pct}
            aria-label="Progresso da semana"
          >
            <i style={{ width: `${progress.pct}%` }} />
          </div>
          <ul className="week-steps">
            {progress.steps.map((st) => (
              <li key={st.id}>
                <Link to={st.to} className={st.done ? 'done' : ''}>
                  <span className="week-tick" aria-hidden="true">
                    {st.done && <Icon name="check" size={14} />}
                  </span>
                  <b>{st.label}</b>
                  <small>{st.detail}</small>
                </Link>
              </li>
            ))}
          </ul>
          <ul className="badges" aria-label="Conquistas">
            {badges.map((b) => (
              <li
                key={b.id}
                className={b.done ? 'on' : ''}
                title={b.done ? b.label : `${b.label}: ${b.hint}`}
              >
                <Icon name={b.done ? 'check' : 'lock'} size={12} /> {b.label}
                <span className="sr-only">{b.done ? ' (conquistada)' : ` (${b.hint})`}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="dash-grid">
        <section className="card dash-card" aria-labelledby="d-fz">
          <div className="dash-head">
            <h2 id="d-fz">
              <Icon name="snow" size={20} /> Meu Freezer
            </h2>
            <Link to="/freezer" className="link-btn">
              Abrir <Icon name="arrow" size={14} />
            </Link>
          </div>
          {items.length === 0 ? (
            <div className="dash-empty">
              <p>Registre o que congelou e o app avisa o que consumir primeiro.</p>
              <Link to="/freezer/novo" className="btn sm">
                <Icon name="plus" size={16} /> Registrar marmita
              </Link>
            </div>
          ) : (
            <>
              <p className="dash-sum">
                <b>{sum.portions}</b> {sum.portions === 1 ? 'porção' : 'porções'} em <b>{sum.items}</b>{' '}
                {sum.items === 1 ? 'item' : 'itens'}
                {alerts > 0 && (
                  <span className={`pill ${sum.expired ? 'expired' : 'soon'}`}>
                    {alerts} {alerts === 1 ? 'pede atenção' : 'pedem atenção'}
                  </span>
                )}
              </p>
              <p className="dash-sub">Consumir primeiro</p>
              <ul className="dash-list">
                {next.map((it) => {
                  const st = statusOf(it, today);
                  return (
                    <li key={it.id}>
                      <div>
                        <b>{it.name}</b>
                        <small>
                          {it.portions} {unitText(it.unit, it.portions)} · {statusText(it, today)}
                        </small>
                      </div>
                      <span className={`pill ${st}`}>{STATUS_LABEL[st]}</span>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </section>

        <section className="card dash-card" aria-labelledby="d-pl">
          <div className="dash-head">
            <h2 id="d-pl">
              <Icon name="calendar" size={20} /> Cardápio de hoje
            </h2>
            <Link to="/planner" className="link-btn">
              Abrir <Icon name="arrow" size={14} />
            </Link>
          </div>
          {meals.length === 0 ? (
            <div className="dash-empty">
              <p>Nada planejado para hoje.</p>
              <Link to="/planner" className="btn sm">
                <Icon name="spark" size={16} /> Planejar
              </Link>
            </div>
          ) : (
            <ul className="dash-list">
              {meals.map(({ slot, recipes }) => (
                <li key={slot.id}>
                  <div>
                    <small className="slot-name">{slot.name}</small>
                    {recipes.map((r) => (
                      <Link key={r.id} to={`/receita/${r.id}`} className="dash-recipe">
                        {r.title}
                      </Link>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <ul className="shortcuts" aria-label="Atalhos">
        {(ai?.enabled ? [ASK_SHORTCUT, ...SHORTCUTS] : SHORTCUTS).map((s) => (
          <li key={s.to}>
            <Link to={s.to} className="card shortcut">
              <Icon name={s.icon} size={22} />
              <span>
                {s.label}
                {s.to === '/favoritos' && fav.list.length > 0 ? ` (${fav.list.length})` : ''}
              </span>
            </Link>
          </li>
        ))}
      </ul>

      <section className="block" aria-labelledby="s-hoje">
        <div className="block-head">
          <h2 id="s-hoje">Para hoje</h2>
        </div>
        <div className="recipe-grid">
          {daily.map((r) => (
            <RecipeCard key={r.id} r={r} showCat />
          ))}
        </div>
      </section>
    </div>
  );
}
