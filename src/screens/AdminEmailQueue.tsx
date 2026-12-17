import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Icon } from '../components/Icon';
import { ConfirmSheet } from '../components/Sheet';
import { apiFetch } from '../lib/api';
import { toast } from '../lib/toast';

interface QueueSettings {
  dailyLimit: number;
  windowStart: string;
  windowEnd: string;
  spread: boolean;
  paused: boolean;
  activationEnabled: boolean;
}

interface QueueJob {
  id: string;
  to: string;
  name: string;
  type: string;
  campaign: string;
  status: 'pending' | 'sent' | 'failed' | 'canceled';
  attempts: number;
  createdAt: string;
  sentAt: string | null;
  nextTryAt: string | null;
  error: string | null;
}

interface QueuePayload {
  settings: QueueSettings;
  stats: {
    pending: number;
    sentToday: number;
    remainingToday: number;
    failed: number;
    windowOpen: boolean;
    waiting: 'paused' | 'outbox' | 'outside_window' | 'daily_limit' | 'spread' | 'empty' | null;
  };
  provider: 'smtp' | 'resend' | 'outbox';
  appBaseUrlSet: boolean;
  /** Membros que pediram para não receber avisos nem lembretes. */
  optedOut?: number;
  audiences: Array<{ id: string; label: string; count: number }>;
  types: Array<{ type: string; label: string }>;
  jobs: QueueJob[];
}

const WAITING_TEXT: Record<string, string> = {
  paused: 'Pausada: nada sai até você retomar.',
  outbox: 'Sem provedor de envio (Resend ou SMTP) configurado: a fila fica parada e nada é enviado.',
  outside_window: 'Fora do horário de envio: volta a sair quando a janela abrir.',
  daily_limit: 'Limite de hoje atingido: o resto sai amanhã.',
  spread: 'No ritmo: os envios são espalhados pelo dia.',
  empty: 'Fila vazia.',
};

const STATUS_PILL: Record<QueueJob['status'], { cls: string; text: string }> = {
  pending: { cls: 'soon', text: 'Na fila' },
  sent: { cls: 'ok', text: 'Enviado' },
  failed: { cls: 'expired', text: 'Falhou' },
  canceled: { cls: '', text: 'Cancelado' },
};

const TYPE_TEXT: Record<string, string> = {
  announcement: 'Aviso',
  activation_day1: 'Ativação · dia 1',
  activation_day3: 'Ativação · dia 3',
  activation_day6: 'Ativação · dia 6',
};

const fmt = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—';

/**
 * Disparo organizado de e-mails: fila com limite por dia, janela de horário, pausa e cancelamento.
 * Só aparece no Admin; os e-mails de acesso (boas-vindas e senha) continuam saindo na hora.
 */
export function EmailQueuePanel() {
  const [data, setData] = useState<QueuePayload | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<QueueSettings | null>(null);
  const [limit, setLimit] = useState('90');
  const [audience, setAudience] = useState('no_week');
  const [type, setType] = useState('announcement');
  const [confirmEnqueue, setConfirmEnqueue] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<QueuePayload>('/api/admin/email/queue');
      setData(res);
      setLoadErr('');
      setForm((cur) => cur ?? res.settings);
      setLimit((cur) =>
        cur === '90' && res.settings.dailyLimit !== 90 ? String(res.settings.dailyLimit) : cur,
      );
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : 'Não foi possível carregar a fila.');
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    if (data) setLimit(String(data.settings.dailyLimit));
  }, [data?.settings.dailyLimit]); // eslint-disable-line react-hooks/exhaustive-deps

  if (loadErr && !data) {
    return (
      <section className="card pad-card stack">
        <h2>Disparo organizado de e-mails</h2>
        <p className="form-err">{loadErr}</p>
      </section>
    );
  }
  if (!data || !form) {
    return (
      <section className="card pad-card stack">
        <h2>Disparo organizado de e-mails</h2>
        <p className="small">Carregando a fila…</p>
      </section>
    );
  }

  const { stats } = data;
  const pct = Math.min(100, Math.round((stats.sentToday / Math.max(1, data.settings.dailyLimit)) * 100));
  const chosenAudience = data.audiences.find((a) => a.id === audience);
  const pending = data.jobs.filter((j) => j.status === 'pending');
  const finished = data.jobs.filter((j) => j.status !== 'pending');

  const saveSettings = async (patch: Partial<QueueSettings>, okText: string) => {
    setBusy(true);
    try {
      const res = await apiFetch<{ settings: QueueSettings }>('/api/admin/email/queue/settings', {
        method: 'PUT',
        body: JSON.stringify(patch),
      });
      setForm(res.settings);
      toast(okText);
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Não foi possível salvar.');
    } finally {
      setBusy(false);
    }
  };

  const onSave = (e: FormEvent) => {
    e.preventDefault();
    void saveSettings(
      {
        dailyLimit: Number(limit),
        windowStart: form.windowStart,
        windowEnd: form.windowEnd,
        spread: form.spread,
        activationEnabled: form.activationEnabled,
      },
      'Configurações da fila salvas.',
    );
  };

  const enqueue = async () => {
    setConfirmEnqueue(false);
    setBusy(true);
    try {
      const res = await apiFetch<{ added: number; skipped: number; audienceSize: number }>(
        '/api/admin/email/queue/enqueue',
        { method: 'POST', body: JSON.stringify({ type, audience }) },
      );
      toast(
        res.added
          ? `${res.added} e-mail${res.added === 1 ? '' : 's'} na fila${res.skipped ? ` (${res.skipped} já estavam na fila ou receberam há pouco)` : ''}. Eles saem aos poucos, dentro do limite do dia.`
          : `Nada novo para enfileirar${res.skipped ? `: ${res.skipped} já estavam na fila ou receberam há pouco` : ': ninguém neste público'}.`,
      );
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Não foi possível enfileirar.');
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (ids?: string[]) => {
    setConfirmCancel(false);
    setBusy(true);
    try {
      const res = await apiFetch<{ canceled: number }>('/api/admin/email/queue/cancel', {
        method: 'POST',
        body: JSON.stringify(ids ? { ids } : { all: true }),
      });
      toast(
        `${res.canceled} e-mail${res.canceled === 1 ? '' : 's'} cancelado${res.canceled === 1 ? '' : 's'}.`,
      );
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Não foi possível cancelar.');
    } finally {
      setBusy(false);
    }
  };

  const runNow = async () => {
    setBusy(true);
    try {
      const res = await apiFetch<{
        busy: boolean;
        summary: { sent: number; failed: number; canceled: number; reason?: string } | null;
      }>('/api/admin/email/queue/run', { method: 'POST' });
      const s = res.summary;
      toast(
        res.busy
          ? 'A fila já está sendo processada. Tente de novo em instantes.'
          : s?.reason === 'outbox'
            ? 'Provedor de envio não configurado: nada foi enviado.'
            : s?.reason === 'paused'
              ? 'A fila está pausada: retome para enviar.'
              : s?.reason === 'daily_limit'
                ? 'O limite de hoje já foi atingido: o resto sai amanhã.'
                : s && s.sent + s.failed + s.canceled > 0
                  ? `${s.sent} enviado(s), ${s.failed} com falha, ${s.canceled} cancelado(s) por mudança de situação.`
                  : 'Nada para enviar agora.',
      );
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Não foi possível processar a fila.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card pad-card stack" aria-labelledby="q-title">
      <div className="dash-head">
        <div>
          <h2 id="q-title">Disparo organizado de e-mails</h2>
          <p className="small">
            Fila que manda os e-mails aos poucos, dentro de um limite por dia e de um horário. Os e-mails de
            acesso (boas-vindas e nova senha) continuam saindo na hora, mas também contam no limite do dia.
          </p>
        </div>
        <button
          type="button"
          className={`btn sm ${form.paused ? '' : 'ghost'}`}
          disabled={busy}
          onClick={() =>
            void saveSettings({ paused: !form.paused }, form.paused ? 'Fila retomada.' : 'Fila pausada.')
          }
        >
          <Icon name={form.paused ? 'arrow' : 'close'} size={15} />{' '}
          {form.paused ? 'Retomar fila' : 'Pausar fila'}
        </button>
      </div>

      {data.provider === 'outbox' && (
        <p className="expiry-line" role="status">
          <b>Provedor de envio não configurado.</b> Configure o Resend ou o SMTP acima: enquanto isso a fila
          fica parada e nenhum e-mail é enviado nem marcado como enviado.
        </p>
      )}
      {!data.appBaseUrlSet && (
        <p className="small">
          Dica: defina o endereço público do app nas configurações para os links dos e-mails apontarem sempre
          para ele.
        </p>
      )}

      <div className="queue-stats">
        <div>
          <b>
            {stats.sentToday} <small>de {data.settings.dailyLimit}</small>
          </b>
          <span>enviados hoje</span>
          <div className="adopt-bar" aria-hidden="true">
            <div className="adopt-fill" style={{ width: `${pct}%` }} />
          </div>
        </div>
        <div>
          <b>{stats.remainingToday}</b>
          <span>ainda cabem hoje</span>
        </div>
        <div>
          <b>{stats.pending}</b>
          <span>na fila</span>
        </div>
        <div>
          <b>{stats.failed}</b>
          <span>com falha</span>
        </div>
      </div>
      <p className="small" role="status">
        {stats.waiting ? WAITING_TEXT[stats.waiting] : 'Enviando aos poucos, dentro do limite e do horário.'}
        {data.optedOut
          ? ` ${data.optedOut} ${data.optedOut === 1 ? 'pessoa pediu' : 'pessoas pediram'} para não receber avisos e ficam fora da fila.`
          : ''}
      </p>

      <div className="admin-two">
        <form className="stack" onSubmit={onSave}>
          <h3>Regras do disparo</h3>
          <div className="field">
            <label htmlFor="q-limit">Máximo de e-mails por dia</label>
            <input
              id="q-limit"
              type="number"
              inputMode="numeric"
              min={1}
              max={500}
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
            />
            <small className="hint">
              Padrão 90, para ficar abaixo dos 100 por dia do plano gratuito do Resend. O dia vai da
              meia-noite à meia-noite, no horário de Brasília.
            </small>
          </div>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="q-start">Começa às</label>
              <input
                id="q-start"
                type="time"
                value={form.windowStart}
                onChange={(e) => setForm({ ...form, windowStart: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="q-end">Termina às</label>
              <input
                id="q-end"
                type="time"
                value={form.windowEnd}
                onChange={(e) => setForm({ ...form, windowEnd: e.target.value })}
              />
            </div>
          </div>
          <label className="check-line">
            <input
              type="checkbox"
              checked={form.spread}
              onChange={(e) => setForm({ ...form, spread: e.target.checked })}
            />
            <span>
              <b>Espalhar os envios pelo horário</b>
              <small>
                Em vez de mandar tudo de uma vez, distribui ao longo da janela (cerca de 1 e-mail a cada 8
                minutos com o limite de 90).
              </small>
            </span>
          </label>
          <label className="check-line">
            <input
              type="checkbox"
              checked={form.activationEnabled}
              onChange={(e) => setForm({ ...form, activationEnabled: e.target.checked })}
            />
            <span>
              <b>Lembretes automáticos de ativação (dia 1, 3 e 6)</b>
              <small>
                Para quem comprou há 1, 3 ou 6 dias e ainda não abriu o app ou não montou a primeira semana.
                Quem já montou não recebe. Desligado até você ligar.
              </small>
            </span>
          </label>
          <div>
            <button type="submit" className="btn" disabled={busy}>
              <Icon name="check" size={16} /> Salvar regras
            </button>
          </div>
        </form>

        <div className="stack">
          <h3>Disparar um e-mail agora</h3>
          <div className="field">
            <label htmlFor="q-aud">Quem recebe</label>
            <select id="q-aud" value={audience} onChange={(e) => setAudience(e.target.value)}>
              {data.audiences.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label} ({a.count})
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="q-type">Qual e-mail</label>
            <select id="q-type" value={type} onChange={(e) => setType(e.target.value)}>
              {data.types.map((t) => (
                <option key={t.type} value={t.type}>
                  {t.label}
                </option>
              ))}
            </select>
            <small className="hint">
              O texto é o do modelo, que você edita no editor de e-mails logo abaixo.
            </small>
          </div>
          <div className="stack">
            <button
              type="button"
              className="btn"
              disabled={busy || !chosenAudience?.count}
              onClick={() => setConfirmEnqueue(true)}
            >
              <Icon name="send" size={16} /> Colocar na fila ({chosenAudience?.count ?? 0})
            </button>
            <small className="hint">
              Nada sai de uma vez: os e-mails entram na fila e saem aos poucos, até o limite do dia.
            </small>
          </div>
          <div className="queue-actions">
            <button
              type="button"
              className="btn ghost sm"
              disabled={busy || stats.pending === 0}
              onClick={() => void runNow()}
            >
              <Icon name="spark" size={15} /> Enviar agora (até 5)
            </button>
            <button
              type="button"
              className="btn ghost sm danger"
              disabled={busy || stats.pending === 0}
              onClick={() => setConfirmCancel(true)}
            >
              <Icon name="trash" size={15} /> Cancelar a fila
            </button>
          </div>
        </div>
      </div>

      <h3>Fila ({pending.length})</h3>
      {pending.length === 0 ? (
        <p className="small">Nenhum e-mail esperando.</p>
      ) : (
        <div className="table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Destinatário</th>
                <th>E-mail</th>
                <th>Entrou</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {pending.map((j) => (
                <tr key={j.id}>
                  <td>
                    <div>{j.name}</div>
                    <div className="small">{j.to}</div>
                  </td>
                  <td className="small">
                    {TYPE_TEXT[j.type] ?? j.type}
                    <div>{j.campaign}</div>
                  </td>
                  <td className="small">
                    {fmt(j.createdAt)}
                    {j.error && (
                      <div>
                        Tentativa {j.attempts}: {j.error}
                        {j.nextTryAt ? ` · nova tentativa ${fmt(j.nextTryAt)}` : ''}
                      </div>
                    )}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="icon-btn sm"
                      disabled={busy}
                      aria-label={`Cancelar o e-mail para ${j.to}`}
                      onClick={() => void cancel([j.id])}
                    >
                      <Icon name="close" size={16} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {finished.length > 0 && (
        <details>
          <summary>Últimos resolvidos ({finished.length})</summary>
          <div className="table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Quando</th>
                  <th>Destinatário</th>
                  <th>E-mail</th>
                  <th>Situação</th>
                </tr>
              </thead>
              <tbody>
                {finished.map((j) => (
                  <tr key={j.id}>
                    <td className="small">{fmt(j.sentAt ?? j.createdAt)}</td>
                    <td className="small">{j.to}</td>
                    <td className="small">{TYPE_TEXT[j.type] ?? j.type}</td>
                    <td>
                      <span className={`pill ${STATUS_PILL[j.status].cls}`}>
                        {STATUS_PILL[j.status].text}
                      </span>
                      {j.error && <div className="small">{j.error}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}

      <ConfirmSheet
        open={confirmEnqueue}
        title="Colocar na fila?"
        message={`${chosenAudience?.count ?? 0} pessoas (${chosenAudience?.label.toLowerCase() ?? ''}) vão receber “${data.types.find((t) => t.type === type)?.label ?? ''}”. Os e-mails saem aos poucos, até ${data.settings.dailyLimit} por dia, e você pode pausar ou cancelar a qualquer momento.`}
        confirmLabel="Colocar na fila"
        danger={false}
        onNo={() => setConfirmEnqueue(false)}
        onYes={() => void enqueue()}
      />
      <ConfirmSheet
        open={confirmCancel}
        title="Cancelar a fila?"
        message={`Os ${stats.pending} e-mails que ainda não saíram serão cancelados. Quem já recebeu não é afetado.`}
        confirmLabel="Cancelar a fila"
        onNo={() => setConfirmCancel(false)}
        onYes={() => void cancel()}
      />
    </section>
  );
}
