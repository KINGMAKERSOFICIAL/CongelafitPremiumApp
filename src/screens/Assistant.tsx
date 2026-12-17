import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { getRecipe, search } from '../data';
import { ApiError } from '../lib/api';
import { askAssistantApi, useAssistantStatus } from '../lib/assistant';
import { buildAssistantContext, citedRecipes, plainAnswer } from '../lib/assistantContext';
import { useFreezer, useOnline, usePeople, usePlan, useToday } from '../lib/hooks';
import type { Recipe } from '../types';

interface Msg {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  recipes?: Recipe[];
  error?: boolean;
}

const MAX_Q = 500;
const SUGGESTIONS = [
  'O que vence primeiro no meu freezer?',
  'O que posso jantar hoje?',
  'Como descongelar com segurança?',
  'Posso congelar abobrinha?',
];

let nextId = 1;

export function Assistant() {
  const today = useToday();
  const online = useOnline();
  const { items } = useFreezer();
  const { plan } = usePlan();
  const [people] = usePeople();
  const { status, loading, refresh, setRemaining } = useAssistantStatus();
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [msgs, busy]);

  const ask = async (raw: string) => {
    const question = raw.replace(/\s+/g, ' ').trim();
    if (busy || question.length < 2 || question.length > MAX_Q) return;
    const ctx = buildAssistantContext({ question, today, people, items, plan, find: search, getRecipe });
    const history = msgs
      .filter((m) => !m.error)
      .slice(-6)
      .map(({ role, content }) => ({ role, content }));
    setMsgs((cur) => [...cur, { id: nextId++, role: 'user', content: question }]);
    setText('');
    setBusy(true);
    try {
      const res = await askAssistantApi({ question, context: ctx.text, history });
      const answer = plainAnswer(res.answer);
      setMsgs((cur) => [
        ...cur,
        {
          id: nextId++,
          role: 'assistant',
          content: answer,
          recipes: citedRecipes(answer, ctx.recipes).slice(0, 3),
        },
      ]);
      setRemaining(res.remaining);
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Não consegui responder agora.';
      setMsgs((cur) => [...cur, { id: nextId++, role: 'assistant', content: msg, error: true }]);
      if (e instanceof ApiError && (e.status === 429 || e.status === 503)) void refresh();
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void ask(text);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void ask(text);
    }
  };

  if (!loading && status && !status.enabled) {
    return (
      <div className="page narrow">
        <div className="empty-state">
          <Icon name="spark" size={34} />
          <h1>Assistente indisponível</h1>
          <p>O assistente ainda não está ligado. Enquanto isso, use a busca para achar receitas.</p>
          <div className="empty-actions">
            <Link to="/buscar" className="btn">
              Buscar receitas
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const out = status ? status.remaining <= 0 : false;
  const canSend = online && !busy && !out && text.trim().length >= 2;

  return (
    <div className="page chat-page">
      <header className="page-head">
        <p className="eyebrow">Assistente</p>
        <h1>Pergunte ao CongelaFit</h1>
        <p>Tire dúvidas sobre congelar, descongelar e o que cozinhar com o que você já tem.</p>
      </header>

      {msgs.length === 0 && (
        <div className="chat-chips" aria-label="Sugestões de pergunta">
          {SUGGESTIONS.map((s) => (
            <button
              key={s}
              type="button"
              className="chip"
              disabled={busy || out || !online}
              onClick={() => void ask(s)}
            >
              {s}
            </button>
          ))}
        </div>
      )}

      <div className="chat-log" role="log" aria-live="polite" aria-label="Conversa">
        {msgs.map((m) => (
          <div key={m.id} className={`bubble ${m.role}${m.error ? ' err' : ''}`}>
            <p>{m.content}</p>
            {m.recipes && m.recipes.length > 0 && (
              <div className="bubble-links">
                {m.recipes.map((r) => (
                  <Link key={r.id} to={`/receita/${r.id}`} className="chip">
                    <Icon name="book" size={14} /> {r.title}
                  </Link>
                ))}
              </div>
            )}
          </div>
        ))}
        {busy && (
          <div className="bubble assistant" role="status">
            <p className="small">Pensando…</p>
          </div>
        )}
        <div ref={endRef} />
      </div>

      <form className="chat-form" onSubmit={onSubmit}>
        {!online && <p className="small">Sem internet: o assistente precisa de conexão.</p>}
        {out && <p className="small">Você usou todas as perguntas de hoje. Volte amanhã.</p>}
        <div className="chat-input">
          <label htmlFor="chat-q" className="sr-only">
            Sua pergunta
          </label>
          <textarea
            id="chat-q"
            rows={1}
            maxLength={MAX_Q}
            placeholder="Escreva sua pergunta…"
            value={text}
            disabled={busy || out}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKey}
          />
          <button type="submit" className="btn" disabled={!canSend} aria-label="Enviar pergunta">
            <Icon name="send" size={18} />
          </button>
        </div>
        <p className="chat-note">
          {status && !out ? `Restam ${status.remaining} de ${status.limit} perguntas hoje. ` : ''}
          Respostas geradas por IA podem errar e não substituem nutricionista ou médico.
        </p>
      </form>
    </div>
  );
}
