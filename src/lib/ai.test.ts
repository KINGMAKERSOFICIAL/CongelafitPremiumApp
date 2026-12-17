import { describe, expect, it } from 'vitest';
import {
  adminAiView,
  aiUsage,
  applyAiSettingsInput,
  bumpAiUsage,
  callModel,
  cleanApiKey,
  cleanBaseUrl,
  cleanModel,
  resolveAi,
  resolveAiSettings,
  type AiSettings,
  type ResolvedAi,
} from '../../server/ai';
import {
  askAssistant,
  assistantStatus,
  buildMessages,
  cleanContext,
  cleanHistory,
  cleanQuestion,
  testAiConnection,
} from '../../server/assistant';
import type { AppSettings, Database } from '../../server/types';

const SECRET = 'segredo-de-teste-com-mais-de-16-caracteres';
const KEY = 'chave-falsa-de-teste-123456789';
const NOON = new Date('2026-12-17T15:00:00Z');
const NO_ENV: NodeJS.ProcessEnv = {};

type Db = Pick<Database, 'settings' | 'aiUsageByDay'>;
const dbWith = (ai: AppSettings['ai']): Db => ({ settings: { ai } as AppSettings, aiUsageByDay: {} });

/** Configuração salva do jeito que o Admin salva. */
function savedAi(extra: Record<string, unknown> = {}, provider = 'gemini'): AppSettings['ai'] {
  const r = applyAiSettingsInput(
    undefined,
    { enabled: true, provider, providers: { [provider]: { key: KEY } }, ...extra },
    SECRET,
  );
  if (!r.ok) throw new Error(r.error);
  return r.ai;
}

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

type Call = { url: string; init: RequestInit };
function fakeFetch(responses: Array<Response | Error>) {
  const calls: Call[] = [];
  const fn = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses.shift() ?? jsonRes({}, 500);
    if (next instanceof Error) throw next;
    return next;
  };
  return { fn, calls };
}

const geminiOk = (text: string) => jsonRes({ candidates: [{ content: { parts: [{ text }] } }] });

describe('entradas do Admin', () => {
  it('limpa a chave colada e recusa o que não parece chave', () => {
    expect(cleanApiKey('  "abcdefgh12345678"  ')).toBe('abcdefgh12345678');
    expect(cleanApiKey('Bearer abcdefgh12345678')).toBe('abcdefgh12345678');
    expect(cleanApiKey('curta')).toBeNull();
    expect(cleanApiKey('tem espaço no meio 12345')).toBeNull();
    expect(cleanApiKey(42)).toBeNull();
  });

  it('aceita só endereços https públicos para a IA compatível', () => {
    expect(cleanBaseUrl('https://openrouter.ai/api/v1/')).toBe('https://openrouter.ai/api/v1');
    for (const bad of [
      'http://openrouter.ai/api/v1',
      'https://localhost/v1',
      'https://127.0.0.1/v1',
      'https://10.0.0.5/v1',
      'https://192.168.0.2/v1',
      'https://169.254.169.254/latest',
      'https://servidor.local/v1',
      'https://[::1]/v1',
      'https://user:pass@exemplo.com/v1',
      'https://exemplo.com/v1?x=1',
      'não é endereço',
    ]) {
      expect(cleanBaseUrl(bad), bad).toBeNull();
    }
  });

  it('aceita nomes de modelo normais', () => {
    expect(cleanModel('gemini-3.5-flash-lite')).toBe('gemini-3.5-flash-lite');
    expect(cleanModel('models/gemini-3.5-flash')).toBe('gemini-3.5-flash');
    expect(cleanModel('nome com espaço')).toBeNull();
    expect(cleanModel('a'.repeat(101))).toBeNull();
  });
});

describe('salvar a configuração', () => {
  it('guarda a chave criptografada e só o final dela à vista', () => {
    const ai = savedAi();
    const stored = JSON.stringify(ai);
    expect(stored).not.toContain(KEY);
    expect(ai?.providers?.gemini?.keyHint).toBe('…6789');
    expect(ai?.providers?.gemini?.keyEnc).toBeTruthy();
  });

  it('campo de chave vazio mantém a chave salva; clearKey apaga', () => {
    const ai = savedAi();
    const kept = applyAiSettingsInput(ai, { providers: { gemini: { key: '', model: 'gemini-x' } } }, SECRET);
    expect(kept.ok && kept.ai.providers.gemini?.keyHint).toBe('…6789');
    expect(kept.ok && kept.ai.providers.gemini?.model).toBe('gemini-x');
    const cleared = applyAiSettingsInput(ai, { providers: { gemini: { clearKey: true } } }, SECRET);
    expect(cleared.ok && cleared.ai.providers.gemini?.keyEnc).toBeUndefined();
  });

  it('recusa valores inválidos com mensagem clara', () => {
    expect(applyAiSettingsInput(undefined, { provider: 'xpto' }, SECRET).ok).toBe(false);
    expect(applyAiSettingsInput(undefined, { dailyLimitPerUser: 0 }, SECRET).ok).toBe(false);
    expect(applyAiSettingsInput(undefined, { dailyLimitTotal: 999999 }, SECRET).ok).toBe(false);
    expect(applyAiSettingsInput(undefined, { providers: { gemini: { key: 'x y z' } } }, SECRET).ok).toBe(
      false,
    );
    expect(
      applyAiSettingsInput(undefined, { providers: { compatible: { baseUrl: 'http://x.com' } } }, SECRET).ok,
    ).toBe(false);
    expect(applyAiSettingsInput(undefined, { enabled: 'sim' }, SECRET).ok).toBe(false);
  });

  it('a visão do Admin nunca contém a chave', () => {
    const view = adminAiView(savedAi(), SECRET, NO_ENV);
    expect(JSON.stringify(view)).not.toContain(KEY);
    const g = view.providers.find((p) => p.id === 'gemini');
    expect(g).toMatchObject({ hasKey: true, fromEnv: false, keyHint: '…6789' });
    expect(view.ready).toBe(true);
  });

  it('a chave do ambiente tem prioridade e também não aparece', () => {
    const env = { GEMINI_API_KEY: 'chave-do-ambiente-987654321' } as NodeJS.ProcessEnv;
    const view = adminAiView(undefined, SECRET, env);
    expect(JSON.stringify(view)).not.toContain('chave-do-ambiente');
    expect(view.providers.find((p) => p.id === 'gemini')).toMatchObject({ hasKey: true, fromEnv: true });
  });
});

describe('resolver a IA ativa', () => {
  it('explica por que não está pronta', () => {
    expect(resolveAi(undefined, SECRET, { env: NO_ENV })).toEqual({ ok: false, reason: 'disabled' });
    const off = resolveAi({ enabled: true }, SECRET, { env: NO_ENV });
    expect(off).toEqual({ ok: false, reason: 'no_key' });
    const noModel = resolveAi(savedAi({}, 'openai'), SECRET, { env: NO_ENV });
    expect(noModel).toEqual({ ok: false, reason: 'no_model' });
    const noUrl = resolveAi(
      savedAi({ providers: { compatible: { key: KEY, model: 'm' } } }, 'compatible'),
      SECRET,
      {
        env: NO_ENV,
      },
    );
    expect(noUrl).toEqual({ ok: false, reason: 'no_base_url' });
  });

  it('usa o modelo padrão do Gemini quando o Admin não escolheu', () => {
    const r = resolveAi(savedAi(), SECRET, { env: NO_ENV });
    expect(r.ok && r.ai.model).toBe('gemini-3.5-flash-lite');
  });

  it('padrões e limites dos números', () => {
    expect(resolveAiSettings(undefined)).toMatchObject({
      enabled: false,
      dailyLimitPerUser: 20,
      dailyLimitTotal: 500,
    });
    expect(resolveAiSettings({ dailyLimitPerUser: 99999 } as Partial<AiSettings>).dailyLimitPerUser).toBe(
      200,
    );
  });
});

describe('falar com cada provedor', () => {
  const base = (over: Partial<ResolvedAi>): ResolvedAi => ({
    provider: 'gemini',
    info: {} as ResolvedAi['info'],
    apiKey: KEY,
    model: 'modelo-x',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    maxOutputTokens: 300,
    ...over,
  });
  const msgs = [{ role: 'user' as const, content: 'oi' }];

  it('Gemini: chave só no cabeçalho, nunca no endereço', async () => {
    const f = fakeFetch([geminiOk('Olá!')]);
    const out = await callModel(base({}), { system: 'sys', messages: msgs, fetchImpl: f.fn });
    expect(out).toBe('Olá!');
    expect(f.calls[0].url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/modelo-x:generateContent',
    );
    expect(f.calls[0].url).not.toContain(KEY);
    expect((f.calls[0].init.headers as Record<string, string>)['x-goog-api-key']).toBe(KEY);
    const body = JSON.parse(String(f.calls[0].init.body));
    expect(body.systemInstruction.parts[0].text).toBe('sys');
    expect(body.contents[0]).toEqual({ role: 'user', parts: [{ text: 'oi' }] });
  });

  it('OpenAI e compatíveis: Bearer e /chat/completions', async () => {
    const f = fakeFetch([jsonRes({ choices: [{ message: { content: 'ok!' } }] })]);
    const out = await callModel(base({ provider: 'compatible', baseUrl: 'https://api.exemplo.com/v1' }), {
      system: 'sys',
      messages: msgs,
      fetchImpl: f.fn,
    });
    expect(out).toBe('ok!');
    expect(f.calls[0].url).toBe('https://api.exemplo.com/v1/chat/completions');
    expect((f.calls[0].init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    const body = JSON.parse(String(f.calls[0].init.body));
    expect(body.messages[0]).toEqual({ role: 'system', content: 'sys' });
  });

  it('Anthropic: x-api-key e versão', async () => {
    const f = fakeFetch([jsonRes({ content: [{ type: 'text', text: 'Oi' }] })]);
    const out = await callModel(base({ provider: 'anthropic', baseUrl: 'https://api.anthropic.com/v1' }), {
      system: 'sys',
      messages: msgs,
      fetchImpl: f.fn,
    });
    expect(out).toBe('Oi');
    const h = f.calls[0].init.headers as Record<string, string>;
    expect(h['x-api-key']).toBe(KEY);
    expect(h['anthropic-version']).toBe('2023-06-01');
    expect(JSON.parse(String(f.calls[0].init.body)).system).toBe('sys');
  });

  it('traduz os erros do provedor, sem vazar a chave', async () => {
    const cases: Array<[number, string]> = [
      [401, 'auth'],
      [403, 'auth'],
      [404, 'model'],
      [429, 'rate'],
      [503, 'server'],
      [400, 'bad_request'],
    ];
    for (const [status, kind] of cases) {
      const f = fakeFetch([jsonRes({ error: { message: `falhou com ${KEY}` } }, status)]);
      const err = await callModel(base({}), { system: 's', messages: msgs, fetchImpl: f.fn }).catch((e) => e);
      expect(err.kind, String(status)).toBe(kind);
      expect(String(err.detail)).not.toContain(KEY);
    }
  });

  it('rede fora do ar e resposta vazia', async () => {
    const down = fakeFetch([new Error('ECONNRESET')]);
    expect(
      await callModel(base({}), { system: 's', messages: msgs, fetchImpl: down.fn }).catch((e) => e.kind),
    ).toBe('network');
    const empty = fakeFetch([jsonRes({ candidates: [] })]);
    expect(
      await callModel(base({}), { system: 's', messages: msgs, fetchImpl: empty.fn }).catch((e) => e.kind),
    ).toBe('empty');
  });
});

describe('perguntas ao assistente', () => {
  it('limpa pergunta, contexto e histórico', () => {
    expect(cleanQuestion('  quanto   tempo dura?  ')).toBe('quanto tempo dura?');
    expect(cleanQuestion('a')).toBeNull();
    expect(cleanQuestion('x'.repeat(501))).toBeNull();
    expect(cleanQuestion(null)).toBeNull();
    expect(cleanContext('freezer: <b>frango</b>')).toBe('freezer: bfrango/b');
    expect(cleanContext('y'.repeat(9000))).toHaveLength(4000);
    expect(
      cleanHistory([
        { role: 'assistant', content: 'solta' },
        { role: 'user', content: 'p1' },
        { role: 'assistant', content: 'r1' },
        { role: 'user', content: 'p2 sem resposta' },
        { role: 'sistema', content: 'ignora' },
      ]),
    ).toEqual([
      { role: 'user', content: 'p1' },
      { role: 'assistant', content: 'r1' },
    ]);
  });

  it('a pergunta nova vai por último com o contexto', () => {
    const m = buildMessages('posso congelar?', 'freezer: frango', []);
    expect(m).toHaveLength(1);
    expect(m[0].content).toContain('freezer: frango');
    expect(m[0].content).toContain('PERGUNTA: posso congelar?');
  });

  it('responde, conta a pergunta e mostra quantas restam', async () => {
    const db = dbWith(savedAi({ dailyLimitPerUser: 3 }));
    const f = fakeFetch([geminiOk('Pode sim.')]);
    let saved = 0;
    const r = await askAssistant(
      db,
      'u1',
      { question: 'posso congelar abobrinha?' },
      {
        secret: SECRET,
        now: NOON,
        save: () => saved++,
        fetchImpl: f.fn,
        env: NO_ENV,
      },
    );
    expect(r).toMatchObject({ ok: true, answer: 'Pode sim.', remaining: 2, limit: 3 });
    expect(saved).toBeGreaterThan(0);
    expect(aiUsage(db, 'u1', NOON).user).toBe(1);
  });

  it('bloqueia quando a pessoa passa do limite do dia e libera no dia seguinte', async () => {
    const db = dbWith(savedAi({ dailyLimitPerUser: 1 }));
    const f = fakeFetch([geminiOk('a'), geminiOk('b')]);
    const deps = { secret: SECRET, save: () => {}, fetchImpl: f.fn, env: NO_ENV };
    expect((await askAssistant(db, 'u1', { question: 'primeira' }, { ...deps, now: NOON })).ok).toBe(true);
    const blocked = await askAssistant(db, 'u1', { question: 'segunda' }, { ...deps, now: NOON });
    expect(blocked).toMatchObject({ ok: false, status: 429, code: 'QUOTA_USER' });
    expect(f.calls).toHaveLength(1);
    const tomorrow = new Date('2026-12-18T15:00:00Z');
    expect((await askAssistant(db, 'u1', { question: 'terceira' }, { ...deps, now: tomorrow })).ok).toBe(
      true,
    );
  });

  it('o limite geral do dia vale para todo mundo', async () => {
    const db = dbWith(savedAi({ dailyLimitTotal: 1 }));
    const f = fakeFetch([geminiOk('a')]);
    const deps = { secret: SECRET, now: NOON, save: () => {}, fetchImpl: f.fn, env: NO_ENV };
    expect((await askAssistant(db, 'u1', { question: 'primeira' }, deps)).ok).toBe(true);
    expect(await askAssistant(db, 'u2', { question: 'outra pessoa' }, deps)).toMatchObject({
      ok: false,
      code: 'QUOTA_TOTAL',
    });
  });

  it('se a IA falhar, devolve a pergunta ao limite e não mostra detalhes ao membro', async () => {
    const db = dbWith(savedAi({ dailyLimitPerUser: 2 }));
    const f = fakeFetch([jsonRes({ error: { message: `quota ${KEY}` } }, 429)]);
    const logged: string[] = [];
    const r = await askAssistant(
      db,
      'u1',
      { question: 'vai falhar' },
      {
        secret: SECRET,
        now: NOON,
        save: () => {},
        fetchImpl: f.fn,
        env: NO_ENV,
        onError: (i) => logged.push(`${i.kind}:${i.status}`),
      },
    );
    expect(r).toMatchObject({ ok: false, status: 502, code: 'AI_ERROR' });
    expect(JSON.stringify(r)).not.toContain(KEY);
    expect(JSON.stringify(r)).not.toContain('quota');
    expect(aiUsage(db, 'u1', NOON).user).toBe(0);
    expect(logged).toEqual(['rate:429']);
  });

  it('desligado ou sem chave: avisa e não chama a IA', async () => {
    const f = fakeFetch([]);
    const deps = { secret: SECRET, now: NOON, save: () => {}, fetchImpl: f.fn, env: NO_ENV };
    expect(await askAssistant(dbWith(undefined), 'u1', { question: 'oi tudo bem' }, deps)).toMatchObject({
      ok: false,
      status: 503,
      code: 'AI_DISABLED',
    });
    expect(await askAssistant(dbWith(savedAi()), 'u1', { question: '' }, deps)).toMatchObject({
      ok: false,
      status: 400,
      code: 'BAD_INPUT',
    });
    expect(f.calls).toHaveLength(0);
  });

  it('status para o app: só ativa quando está pronta', () => {
    expect(assistantStatus(dbWith(undefined), 'u1', SECRET, NOON, NO_ENV)).toMatchObject({ enabled: false });
    expect(assistantStatus(dbWith(savedAi({ dailyLimitPerUser: 5 })), 'u1', SECRET, NOON, NO_ENV)).toEqual({
      enabled: true,
      remaining: 5,
      limit: 5,
    });
    expect(assistantStatus(dbWith(savedAi({ enabled: false })), 'u1', SECRET, NOON, NO_ENV).enabled).toBe(
      false,
    );
  });

  it('testar conexão funciona mesmo com o assistente desligado', async () => {
    const db = dbWith(savedAi({ enabled: false }));
    const f = fakeFetch([geminiOk('conexão ok')]);
    const r = await testAiConnection(db, SECRET, undefined, { fetchImpl: f.fn, env: NO_ENV });
    expect(r).toMatchObject({ ok: true, reply: 'conexão ok', provider: 'gemini' });
    const bad = await testAiConnection(dbWith(undefined), SECRET, 'gemini', { fetchImpl: f.fn, env: NO_ENV });
    expect(bad).toMatchObject({ ok: false });
    const refused = fakeFetch([jsonRes({ error: { message: 'API key not valid' } }, 400)]);
    const r2 = await testAiConnection(db, SECRET, 'gemini', { fetchImpl: refused.fn, env: NO_ENV });
    expect(r2).toMatchObject({ ok: false, detail: 'API key not valid' });
  });
});

describe('contador de uso', () => {
  it('guarda só os últimos 14 dias', () => {
    const db: Pick<Database, 'aiUsageByDay'> = { aiUsageByDay: {} };
    for (let d = 1; d <= 20; d++)
      bumpAiUsage(db, 'u1', new Date(`2026-11-${String(d).padStart(2, '0')}T15:00:00Z`));
    expect(Object.keys(db.aiUsageByDay!)).toHaveLength(14);
    expect(db.aiUsageByDay!['2026-11-01']).toBeUndefined();
  });
});
