import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { MarmitasBuilder, type BuiltResult } from '../components/MarmitasSheet';
import { addDays, fmtDM } from '../lib/dates';
import { useToday, usePeople, useShopLines } from '../lib/hooks';
import { firstWeek } from '../lib/marmitas';
import { shareShoppingList } from '../lib/share';
import { groupBySection, shareText } from '../lib/shopping';
import { toast } from '../lib/toast';

const STEPS = ['Escolha 3 marmitas', 'Veja quanto cozinhar', 'Mande a lista no WhatsApp'];

/**
 * Primeiro acesso guiado, para todos os perfis: em poucos toques a pessoa escolhe as marmitas,
 * vê quanto cozinhar e já leva a lista de compras para o WhatsApp.
 */
export function Start() {
  const today = useToday();
  const [people, setPeople] = usePeople();
  const { weekStart, fromDate } = useMemo(() => firstWeek(today), [today]);
  const [built, setBuilt] = useState<BuiltResult | null>(null);
  const step = built ? 3 : 1;

  return (
    <div className="page start">
      <header className="page-head">
        <p className="eyebrow">Comece por aqui</p>
        <h1>Sua primeira semana em 2 minutos</h1>
        <p>
          Semana de {fmtDM(weekStart)} a {fmtDM(addDays(weekStart, 6))}
          {fromDate && fromDate !== weekStart ? `, a partir de hoje (${fmtDM(fromDate)})` : ''}.
        </p>
      </header>

      <ol className="start-steps" aria-label="Passos">
        {STEPS.map((t, i) => (
          <li
            key={t}
            className={i + 1 < step ? 'done' : i + 1 === step ? 'now' : ''}
            aria-current={i + 1 === step ? 'step' : undefined}
          >
            <span className="n">{i + 1 < step ? <Icon name="check" size={14} /> : i + 1}</span>
            <span className="t">{t}</span>
          </li>
        ))}
      </ol>

      {!built ? (
        <section className="card pad-card">
          <MarmitasBuilder
            weekStart={weekStart}
            fromDate={fromDate}
            people={people}
            onPeople={setPeople}
            onBuilt={setBuilt}
          />
        </section>
      ) : (
        <Done built={built} />
      )}
    </div>
  );
}

function Done({ built }: { built: BuiltResult }) {
  const { lines, checked, groups } = useDoneList();
  const message = useMemo(() => shareText(groups, checked), [groups, checked]);

  // O PDF fica pronto antes do toque: o menu de compartilhar do celular exige que o envio saia logo após o toque.
  const pdf = useRef<{ key: string; blob: Promise<Blob> } | null>(null);
  const pdfFor = (): Promise<Blob> => {
    if (pdf.current?.key === message) return pdf.current.blob;
    const blob = import('../lib/shoppingPdf').then((m) => m.buildShoppingPdf(groups, checked));
    pdf.current = { key: message, blob };
    blob.catch(() => {
      if (pdf.current?.blob === blob) pdf.current = null;
    });
    return blob;
  };
  useEffect(() => {
    if (lines === 0) return;
    void pdfFor().catch(() => undefined);
  }, [message]);

  return (
    <section className="card pad-card start-done" aria-live="polite">
      <h2>
        <Icon name="check" size={22} /> Semana montada!
      </h2>
      <p>
        {built.meals} {built.meals === 1 ? 'refeição planejada' : 'refeições planejadas'} com {built.recipes}{' '}
        {built.recipes === 1 ? 'receita' : 'receitas'} e uma lista de compras só, com {lines}{' '}
        {lines === 1 ? 'item' : 'itens'}. Agora é só levar para o mercado.
      </p>
      <div className="start-actions">
        <button
          type="button"
          className="btn"
          disabled={lines === 0}
          onClick={() =>
            void shareShoppingList(message, pdfFor()).catch(() =>
              toast('Não foi possível gerar o PDF agora. Tente de novo.'),
            )
          }
        >
          <Icon name="send" size={18} /> Mandar a lista no WhatsApp
        </button>
        <Link to="/compras" className="btn ghost">
          <Icon name="cart" size={18} /> Ver lista de compras
        </Link>
        <Link to="/planner" className="btn ghost">
          <Icon name="calendar" size={18} /> Ver o planner
        </Link>
      </div>
    </section>
  );
}

function useDoneList() {
  const { lines, checked } = useShopLines();
  const groups = useMemo(() => groupBySection(lines), [lines]);
  return { lines: lines.length, checked, groups };
}
