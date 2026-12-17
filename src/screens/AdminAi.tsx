import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Icon } from '../components/Icon';
import { PasswordInput } from '../components/PasswordInput';
import { apiFetch } from '../lib/api';
import { toast } from '../lib/toast';

interface ProviderView {
  id: string;
  label: string;
  needsBaseUrl: boolean;
  defaultModel: string;
  modelHint: string;
  keyUrl: string;
  envVar: string;
  hasKey: boolean;
  fromEnv: boolean;
  keyHint: string;
  model: string;
  baseUrl: string;
}

interface AiPayload {
  settings: {
    enabled: boolean;
    provider: string;
    dailyLimitPerUser: number;
    dailyLimitTotal: number;
    maxOutputTokens: number;
  };
  limits: Record<'perUser' | 'total' | 'tokens', { min: number; max: number }>;
  ready: boolean;
  notReady: { reason: string; text: string } | null;
  providers: ProviderView[];
  usageToday: number;
}

interface Edit {
  key: string;
  model: string;
  baseUrl: string;
  clearKey: boolean;
}

type TestState =
  | { state: 'idle' }
  | { state: 'running' }
  | { state: 'ok'; text: string }
  | { state: 'fail'; text: string; detail?: string };

const emptyEdit = (p: ProviderView): Edit => ({
  key: '',
  model: p.model,
  baseUrl: p.baseUrl,
  clearKey: false,
});

/**
 * Chaves e escolha da IA do assistente. A chave é digitada aqui, vai para o servidor e fica criptografada:
 * ela nunca volta para esta tela (só aparece o final dela).
 */
export function AiPanel() {
  const [data, setData] = useState<AiPayload | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [active, setActive] = useState('gemini');
  const [perUser, setPerUser] = useState('20');
  const [total, setTotal] = useState('500');
  const [tokens, setTokens] = useState('1000');
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [tests, setTests] = useState<Record<string, TestState>>({});

  const apply = useCallback((res: AiPayload, resetForm: boolean) => {
    setData(res);
    setLoadErr('');
    if (resetForm) {
      setEnabled(res.settings.enabled);
      setActive(res.settings.provider);
      setPerUser(String(res.settings.dailyLimitPerUser));
      setTotal(String(res.settings.dailyLimitTotal));
      setTokens(String(res.settings.maxOutputTokens));
      setEdits(Object.fromEntries(res.providers.map((p) => [p.id, emptyEdit(p)])));
    }
  }, []);

  const load = useCallback(async () => {
    try {
      apply(await apiFetch<AiPayload>('/api/admin/ai'), true);
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : 'Não foi possível carregar as configurações da IA.');
    }
  }, [apply]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loadErr && !data) {
    return (
      <section className="card pad-card stack">
        <h2>Inteligência artificial</h2>
        <p className="form-err">{loadErr}</p>
      </section>
    );
  }
  if (!data) {
    return (
      <section className="card pad-card stack">
        <h2>Inteligência artificial</h2>
        <p className="small">Carregando…</p>
      </section>
    );
  }

  const setEdit = (id: string, patch: Partial<Edit>) =>
    setEdits((cur) => ({
      ...cur,
      [id]: { ...(cur[id] ?? { key: '', model: '', baseUrl: '', clearKey: false }), ...patch },
    }));

  const dirty = data.providers.some((p) => {
    const e = edits[p.id];
    return Boolean(e && (e.key.trim() || e.clearKey || e.model !== p.model || e.baseUrl !== p.baseUrl));
  });

  const buildBody = (extra: Record<string, unknown> = {}) => {
    const providers: Record<string, Record<string, unknown>> = {};
    for (const p of data.providers) {
      const e = edits[p.id];
      if (!e) continue;
      const out: Record<string, unknown> = {};
      if (e.key.trim()) out.key = e.key.trim();
      if (e.clearKey) out.clearKey = true;
      if (e.model !== p.model) out.model = e.model.trim();
      if (p.needsBaseUrl && e.baseUrl !== p.baseUrl) out.baseUrl = e.baseUrl.trim();
      if (Object.keys(out).length) providers[p.id] = out;
    }
    return {
      enabled,
      provider: active,
      dailyLimitPerUser: Number(perUser),
      dailyLimitTotal: Number(total),
      maxOutputTokens: Number(tokens),
      providers,
      ...extra,
    };
  };

  const save = async (body: Record<string, unknown>, okText: string, resetForm = true) => {
    setBusy(true);
    try {
      const res = await apiFetch<AiPayload>('/api/admin/ai', { method: 'PUT', body: JSON.stringify(body) });
      apply(res, resetForm);
      setTests({});
      toast(okText);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Não foi possível salvar.');
    } finally {
      setBusy(false);
    }
  };

  const onSave = (e: FormEvent) => {
    e.preventDefault();
    void save(buildBody(), 'Configurações da IA salvas.');
  };

  const toggle = async () => {
    const next = !data.settings.enabled;
    if (dirty && next) {
      toast('Salve as alterações antes de ligar o assistente.');
      return;
    }
    await save({ enabled: next }, next ? 'Assistente ligado.' : 'Assistente desligado.');
  };

  const runTest = async (id: string) => {
    setTests((cur) => ({ ...cur, [id]: { state: 'running' } }));
    try {
      const r = await apiFetch<
        { ok: true; reply: string; ms: number; model: string } | { ok: false; error: string; detail?: string }
      >('/api/admin/ai/test', { method: 'POST', body: JSON.stringify({ provider: id }) });
      setTests((cur) => ({
        ...cur,
        [id]: r.ok
          ? {
              state: 'ok',
              text: `Funcionou com o modelo ${r.model} (${(r.ms / 1000).toFixed(1)} s). Resposta: “${r.reply}”`,
            }
          : { state: 'fail', text: r.error, detail: r.detail },
      }));
    } catch (e) {
      setTests((cur) => ({
        ...cur,
        [id]: { state: 'fail', text: e instanceof Error ? e.message : 'Não foi possível testar.' },
      }));
    }
  };

  const isOn = data.settings.enabled;

  return (
    <section className="card pad-card stack" aria-labelledby="ai-title">
      <div className="dash-head">
        <div>
          <h2 id="ai-title">Inteligência artificial</h2>
          <p className="small">
            Liga o assistente “Pergunte ao CongelaFit” para todos os membros. Você cola aqui a chave da IA que
            quiser usar; ela fica criptografada no servidor e nunca volta para a tela.
          </p>
        </div>
        <button
          type="button"
          className={`btn sm ${isOn ? 'ghost' : ''}`}
          disabled={busy}
          onClick={() => void toggle()}
          aria-pressed={isOn}
        >
          <Icon name={isOn ? 'close' : 'check'} size={15} />{' '}
          {isOn ? 'Desligar assistente' : 'Ligar assistente'}
        </button>
      </div>

      <p className="small" role="status">
        <span className={`pill ${isOn && data.ready ? 'ok' : isOn ? 'expired' : ''}`}>
          {isOn ? (data.ready ? 'Ligado e pronto' : 'Ligado, mas incompleto') : 'Desligado'}
        </span>{' '}
        {isOn && !data.ready && data.notReady ? data.notReady.text : null}
        {isOn && data.ready
          ? ` Hoje: ${data.usageToday} pergunta${data.usageToday === 1 ? '' : 's'} respondida${data.usageToday === 1 ? '' : 's'}.`
          : null}
        {!isOn ? ' Os membros não veem o assistente no app.' : null}
      </p>

      <form className="stack" onSubmit={onSave}>
        <h3>Qual IA responde</h3>
        {data.providers.map((p) => {
          const e = edits[p.id] ?? emptyEdit(p);
          const test = tests[p.id] ?? { state: 'idle' };
          const isActive = active === p.id;
          const savedHasKey = p.hasKey && !e.clearKey;
          return (
            <fieldset key={p.id} className={`ai-prov${isActive ? ' on' : ''}`}>
              <legend className="sr-only">{p.label}</legend>
              <div className="ai-prov-head">
                <label className="ai-radio">
                  <input type="radio" name="ai-active" checked={isActive} onChange={() => setActive(p.id)} />
                  <b>{p.label}</b>
                </label>
                <span className={`pill ${savedHasKey ? 'ok' : ''}`}>
                  {p.fromEnv ? 'Chave do servidor' : savedHasKey ? `Chave salva ${p.keyHint}` : 'Sem chave'}
                </span>
              </div>

              <div className="field">
                <label htmlFor={`ai-key-${p.id}`}>
                  {p.hasKey ? 'Trocar a chave' : 'Colar a chave'}
                  {p.keyUrl ? (
                    <>
                      {' '}
                      ·{' '}
                      <a href={p.keyUrl} target="_blank" rel="noopener noreferrer">
                        criar chave <Icon name="external" size={12} />
                      </a>
                    </>
                  ) : null}
                </label>
                <PasswordInput
                  id={`ai-key-${p.id}`}
                  name={`k-${p.id}`}
                  autoComplete="off"
                  spellCheck={false}
                  data-1p-ignore="true"
                  data-lpignore="true"
                  placeholder={
                    p.fromEnv ? `Vem da variável ${p.envVar} do servidor` : 'Cole aqui e clique em Salvar'
                  }
                  value={e.key}
                  onChange={(ev) => setEdit(p.id, { key: ev.target.value, clearKey: false })}
                />
              </div>

              <div className={p.needsBaseUrl ? 'field-grid' : undefined}>
                <div className="field">
                  <label htmlFor={`ai-model-${p.id}`}>Modelo</label>
                  <input
                    id={`ai-model-${p.id}`}
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={p.defaultModel || p.modelHint}
                    value={e.model}
                    onChange={(ev) => setEdit(p.id, { model: ev.target.value })}
                  />
                  <small className="hint">
                    {p.defaultModel
                      ? `Em branco usa ${p.defaultModel}. Os nomes mudam com o tempo: se der “modelo não encontrado”, troque aqui.`
                      : `Obrigatório: ${p.modelHint}.`}
                  </small>
                </div>
                {p.needsBaseUrl && (
                  <div className="field">
                    <label htmlFor={`ai-url-${p.id}`}>Endereço da API</label>
                    <input
                      id={`ai-url-${p.id}`}
                      type="url"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="https://openrouter.ai/api/v1"
                      value={e.baseUrl}
                      onChange={(ev) => setEdit(p.id, { baseUrl: ev.target.value })}
                    />
                    <small className="hint">
                      Começa com https:// e termina em /v1 (sem /chat/completions).
                    </small>
                  </div>
                )}
              </div>

              <div className="ai-prov-actions">
                <button
                  type="button"
                  className="btn sm ghost"
                  disabled={busy || test.state === 'running' || dirty || !p.hasKey}
                  onClick={() => void runTest(p.id)}
                  title={dirty ? 'Salve antes de testar' : undefined}
                >
                  <Icon name="spark" size={15} /> {test.state === 'running' ? 'Testando…' : 'Testar conexão'}
                </button>
                {p.hasKey && !p.fromEnv && (
                  <button
                    type="button"
                    className="btn sm ghost"
                    disabled={busy}
                    onClick={() => setEdit(p.id, { clearKey: !e.clearKey, key: '' })}
                    aria-pressed={e.clearKey}
                  >
                    <Icon name="trash" size={15} /> {e.clearKey ? 'Desfazer' : 'Apagar chave'}
                  </button>
                )}
              </div>
              {e.clearKey && <p className="small">A chave será apagada quando você clicar em Salvar.</p>}
              {test.state === 'ok' && (
                <p className="small" role="status">
                  <span className="pill ok">Conectou</span> {test.text}
                </p>
              )}
              {test.state === 'fail' && (
                <p className="form-err" role="alert">
                  {test.text}
                  {test.detail ? <small> Detalhe do provedor: {test.detail}</small> : null}
                </p>
              )}
            </fieldset>
          );
        })}

        <h3>Limites (controlam o custo)</h3>
        <div className="field-grid">
          <div className="field">
            <label htmlFor="ai-per-user">Perguntas por pessoa por dia</label>
            <input
              id="ai-per-user"
              type="number"
              inputMode="numeric"
              min={data.limits.perUser.min}
              max={data.limits.perUser.max}
              value={perUser}
              onChange={(e) => setPerUser(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="ai-total">Perguntas de todos por dia</label>
            <input
              id="ai-total"
              type="number"
              inputMode="numeric"
              min={data.limits.total.min}
              max={data.limits.total.max}
              value={total}
              onChange={(e) => setTotal(e.target.value)}
            />
            <small className="hint">
              Ao chegar nesse número, o assistente para até o dia seguinte (Brasília).
            </small>
          </div>
        </div>
        <div className="field">
          <label htmlFor="ai-tokens">Tamanho máximo da resposta (tokens)</label>
          <input
            id="ai-tokens"
            type="number"
            inputMode="numeric"
            min={data.limits.tokens.min}
            max={data.limits.tokens.max}
            value={tokens}
            onChange={(e) => setTokens(e.target.value)}
          />
          <small className="hint">
            Modelos que “pensam” gastam parte disso antes de responder: se vierem respostas vazias, aumente.
          </small>
        </div>

        <div>
          <button type="submit" className="btn" disabled={busy}>
            <Icon name="check" size={16} /> Salvar configurações da IA
          </button>
        </div>
      </form>

      <p className="small">
        <b>Privacidade:</b> o app envia à IA só a pergunta e um resumo do que a pessoa tem no freezer, no
        cardápio e nas receitas citadas. E-mail e dados da conta não vão, e as perguntas não ficam guardadas
        aqui. No plano gratuito do Gemini, o Google pode usar o conteúdo enviado para melhorar os produtos
        dele; para uso com clientes, ative o faturamento no AI Studio.
      </p>
    </section>
  );
}
