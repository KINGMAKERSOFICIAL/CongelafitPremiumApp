import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { getCategory } from '../data';
import { freezeRuleFor } from '../lib/freezer';
import { swipeVerdict, type DeckVerdict } from '../lib/marmitas';
import type { Recipe } from '../types';
import { Icon } from './Icon';
import { imgUrl } from './Photo';

/** Tempo da animação do cartão saindo da tela. */
const FLY_MS = 220;

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function DeckCardBody({ r, eager = false }: { r: Recipe; eager?: boolean }) {
  const months = freezeRuleFor(r).months;
  return (
    <>
      <div className="deck-photo">
        {r.img ? (
          <img
            src={imgUrl(r.img, false)}
            alt=""
            width={800}
            height={520}
            draggable={false}
            loading={eager ? 'eager' : 'lazy'}
            decoding="async"
          />
        ) : (
          <span className="thumb-empty" aria-hidden="true" />
        )}
      </div>
      <div className="deck-info">
        <span className="deck-cat">{getCategory(r.cat)?.name}</span>
        <h3>{r.title}</h3>
        <p>
          {r.kcal} kcal por porção
          {r.rende ? ` · rende ${r.rende.n}` : ''}
        </p>
        <p className="deck-freeze">
          Congela bem por até {months} {months === 1 ? 'mês' : 'meses'}
        </p>
      </div>
    </>
  );
}

/**
 * Cartão grande de uma receita para escolher deslizando: direita = quero, esquerda = pular.
 * Os botões e as setas do teclado fazem o mesmo, para quem não arrasta.
 */
export function MarmitaDeck({
  top,
  next,
  full,
  canUndo,
  onDecide,
  onUndo,
}: {
  top: Recipe;
  next?: Recipe;
  /** Já chegou ao máximo de escolhidas: "quero" fica desligado. */
  full: boolean;
  canUndo: boolean;
  onDecide: (v: DeckVerdict) => void;
  onUndo: () => void;
}) {
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [leaving, setLeaving] = useState<DeckVerdict | null>(null);
  const start = useRef<{ x: number; t: number } | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const width = () => card.current?.offsetWidth || 300;

  const fling = (v: DeckVerdict) => {
    if (leaving) return;
    if (v === 'quero' && full) {
      setDragging(false);
      setDx(0);
      return;
    }
    setLeaving(v);
    setDragging(false);
    setDx((v === 'quero' ? 1 : -1) * width() * 1.4);
    timer.current = window.setTimeout(
      () => {
        onDecide(v);
        setLeaving(null);
        setDx(0);
      },
      prefersReducedMotion() ? 0 : FLY_MS,
    );
  };

  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (leaving || (e.pointerType === 'mouse' && e.button !== 0)) return;
    start.current = { x: e.clientX, t: performance.now() };
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (start.current) setDx(e.clientX - start.current.x);
  };
  const onUp = (e: PointerEvent<HTMLDivElement>) => {
    const s = start.current;
    start.current = null;
    if (!s) return;
    const d = e.clientX - s.x;
    const v = swipeVerdict(d, d / Math.max(1, performance.now() - s.t), width());
    if (v === 'volta') {
      setDragging(false);
      setDx(0);
    } else {
      fling(v);
    }
  };
  const onCancel = () => {
    start.current = null;
    setDragging(false);
    setDx(0);
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      fling('quero');
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      fling('pular');
    }
  };

  const reduce = prefersReducedMotion();
  const force = Math.min(1, Math.abs(dx) / 90);
  const style = {
    transform: `translate3d(${dx}px, 0, 0)${reduce ? '' : ` rotate(${dx / 24}deg)`}`,
    transition: dragging || reduce ? 'none' : `transform ${FLY_MS}ms ease-out`,
  };

  return (
    <div
      className="deck"
      role="group"
      aria-label="Receitas para escolher. Seta para a direita escolhe, seta para a esquerda pula."
      tabIndex={0}
      onKeyDown={onKey}
    >
      <div className="deck-stack">
        {next && (
          <div className="deck-card next" aria-hidden="true">
            <DeckCardBody r={next} eager />
          </div>
        )}
        <div
          key={top.id}
          ref={card}
          className={`deck-card top ${dragging ? 'drag' : ''}`}
          style={style}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onCancel}
        >
          <DeckCardBody r={top} eager />
          <span className="deck-stamp yes" style={{ opacity: dx > 0 ? force : 0 }} aria-hidden="true">
            Quero
          </span>
          <span className="deck-stamp no" style={{ opacity: dx < 0 ? force : 0 }} aria-hidden="true">
            Pular
          </span>
        </div>
      </div>

      <div className="deck-buttons">
        <button
          type="button"
          className="icon-btn"
          onClick={onUndo}
          disabled={!canUndo || !!leaving}
          aria-label="Desfazer a última escolha"
        >
          <Icon name="reset" size={20} />
        </button>
        <button
          type="button"
          className="deck-btn no"
          onClick={() => fling('pular')}
          disabled={!!leaving}
          aria-label={`Pular ${top.title}`}
        >
          <span className="ring">
            <Icon name="close" size={26} />
          </span>
          <span>Pular</span>
        </button>
        <button
          type="button"
          className="deck-btn yes"
          onClick={() => fling('quero')}
          disabled={full || !!leaving}
          aria-label={`Quero ${top.title}`}
        >
          <span className="ring">
            <Icon name="check" size={26} />
          </span>
          <span>Quero</span>
        </button>
      </div>
    </div>
  );
}
