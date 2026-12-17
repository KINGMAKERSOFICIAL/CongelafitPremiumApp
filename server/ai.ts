/**
 * Inteligência artificial configurável pelo Admin: o servidor guarda a chave (criptografada), escolhe a IA
 * ativa e fala com ela. A chave nunca volta para o navegador e nunca vai em endereço (só em cabeçalho).
 *
 * Provedores: Gemini, OpenAI, Anthropic e qualquer IA "compatível com OpenAI" (OpenRouter, Groq, DeepSeek...).
 * Tudo aqui recebe o `fetch` de fora para poder ser testado sem rede.
 */
import { decryptSecret, encryptSecret } from './auth.ts';
import { localParts } from './emailQueue.ts';
import type { AppSettings, Database } from './types.ts';

export type AiProviderId = 'gemini' | 'openai' | 'anthropic' | 'compatible';

export interface AiProviderInfo {
  id: AiProviderId;
  label: string;
  /** Endereço fixo da API; `compatible` usa o endereço que o admin informar. */
  baseUrl: string;
  needsBaseUrl: boolean;
  defaultModel: string;
  modelHint: string;
  keyUrl: string;
  envVar: string;
}

export const AI_PROVIDERS: Record<AiProviderId, AiProviderInfo> = {
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    needsBaseUrl: false,
    defaultModel: 'gemini-3.5-flash-lite',
    modelHint: 'ex.: gemini-3.5-flash-lite',
    keyUrl: 'https://aistudio.google.com/apikey',
    envVar: 'GEMINI_API_KEY',
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    needsBaseUrl: false,
    defaultModel: '',
    modelHint: 'nome do modelo, como na documentação da OpenAI',
    keyUrl: 'https://platform.openai.com/api-keys',
    envVar: 'OPENAI_API_KEY',
  },
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    baseUrl: 'https://api.anthropic.com/v1',
    needsBaseUrl: false,
    defaultModel: 'claude-haiku-5-5',
    modelHint: 'ex.: claude-haiku-5-5',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    envVar: 'ANTHROPIC_API_KEY',
  },
  compatible: {
    id: 'compatible',
    label: 'Outra IA (compatível com OpenAI)',
    baseUrl: '',
    needsBaseUrl: true,
    defaultModel: '',
    modelHint: 'nome do modelo no provedor (OpenRouter, Groq, DeepSeek...)',
    keyUrl: '',
    envVar: 'AI_COMPATIBLE_API_KEY',
  },
};

export const AI_PROVIDER_IDS = Object.keys(AI_PROVIDERS) as AiProviderId[];
export const isAiProvider = (v: unknown): v is AiProviderId =>
  typeof v === 'string' && (AI_PROVIDER_IDS as string[]).includes(v);

export interface AiProviderSettings {
  /** Chave criptografada (nunca sai do servidor). */
  keyEnc?: string;
  /** Só o final da chave, para o admin reconhecer qual está salva. */
  keyHint?: string;
  model?: string;
  baseUrl?: string;
}

export interface AiSettings {
  enabled: boolean;
  provider: AiProviderId;
  providers: Partial<Record<AiProviderId, AiProviderSettings>>;
  /** Perguntas por pessoa por dia (dia de Brasília). */
  dailyLimitPerUser: number;
  /** Perguntas de todo mundo por dia: trava de custo. */
  dailyLimitTotal: number;
  maxOutputTokens: number;
}

export const DEFAULT_AI_SETTINGS: AiSettings = {
  enabled: false,
  provider: 'gemini',
  providers: {},
  dailyLimitPerUser: 20,
  dailyLimitTotal: 500,
  maxOutputTokens: 1000,
};

export const LIMITS = {
  perUser: { min: 1, max: 200 },
  total: { min: 1, max: 20_000 },
  tokens: { min: 100, max: 4000 },
} as const;

const clampInt = (v: unknown, min: number, max: number, fallback: number) => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};

/** Configurações com os padrões preenchidos e os números dentro dos limites. */
export function resolveAiSettings(raw: AppSettings['ai']): AiSettings {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: r.enabled === true,
    provider: isAiProvider(r.provider) ? r.provider : DEFAULT_AI_SETTINGS.provider,
    providers: r.providers && typeof r.providers === 'object' ? r.providers : {},
    dailyLimitPerUser: clampInt(
      r.dailyLimitPerUser,
      LIMITS.perUser.min,
      LIMITS.perUser.max,
      DEFAULT_AI_SETTINGS.dailyLimitPerUser,
    ),
    dailyLimitTotal: clampInt(
      r.dailyLimitTotal,
      LIMITS.total.min,
      LIMITS.total.max,
      DEFAULT_AI_SETTINGS.dailyLimitTotal,
    ),
    maxOutputTokens: clampInt(
      r.maxOutputTokens,
      LIMITS.tokens.min,
      LIMITS.tokens.max,
      DEFAULT_AI_SETTINGS.maxOutputTokens,
    ),
  };
}

/* ───────── validação do que o admin digita ───────── */

/** Limpa a chave colada (espaços, aspas, "Bearer "). Devolve null se não parece uma chave. */
export function cleanApiKey(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const k = input
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/^Bearer\s+/i, '')
    .trim();
  if (k.length < 8 || k.length > 400 || /\s/.test(k)) return null;
  return k;
}

export const keyHintOf = (key: string) => `…${key.slice(-4)}`;

export function cleanModel(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const m = input.trim().replace(/^models\//, '');
  return /^[A-Za-z0-9._:/-]{1,100}$/.test(m) ? m : null;
}

const PRIVATE_HOST =
  /^(localhost|.*\.local|.*\.internal|.*\.localhost|0\.0\.0\.0|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1?\]?$|\[?f[cd][0-9a-f]{2}:|\[?fe80:)/i;

/** Endereço da IA "compatível": só https e nunca um endereço da rede interna (o servidor faz a chamada). */
export function cleanBaseUrl(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const raw = input.trim().replace(/\/+$/, '');
  if (!raw || raw.length > 200) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) return null;
    if (PRIVATE_HOST.test(u.hostname)) return null;
    // Endereço numérico (IPv4) não: evita atingir a rede interna por rotas alternativas.
    if (/^\d+(\.\d+){0,3}$/.test(u.hostname)) return null;
    return `${u.origin}${u.pathname}`.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/* ───────── configuração pronta para usar ───────── */

export interface ResolvedAi {
  provider: AiProviderId;
  info: AiProviderInfo;
  apiKey: string;
  model: string;
  baseUrl: string;
  maxOutputTokens: number;
}

export type NotReady = 'disabled' | 'no_key' | 'no_model' | 'no_base_url';

/** A chave vem do ambiente (variável do servidor) ou do que o admin salvou; o ambiente tem prioridade. */
export function resolveKey(
  settings: AiSettings,
  provider: AiProviderId,
  secret: string,
  env: NodeJS.ProcessEnv = process.env,
): { key: string; fromEnv: boolean } {
  const fromEnv = (env[AI_PROVIDERS[provider].envVar] ?? '').trim();
  if (fromEnv) return { key: fromEnv, fromEnv: true };
  return { key: decryptSecret(settings.providers[provider]?.keyEnc, secret), fromEnv: false };
}

export function resolveAi(
  raw: AppSettings['ai'],
  secret: string,
  opts: { provider?: AiProviderId; ignoreEnabled?: boolean; env?: NodeJS.ProcessEnv } = {},
): { ok: true; ai: ResolvedAi } | { ok: false; reason: NotReady } {
  const s = resolveAiSettings(raw);
  if (!s.enabled && !opts.ignoreEnabled) return { ok: false, reason: 'disabled' };
  const provider = opts.provider ?? s.provider;
  const info = AI_PROVIDERS[provider];
  const mine = s.providers[provider] ?? {};
  const { key } = resolveKey(s, provider, secret, opts.env);
  if (!key) return { ok: false, reason: 'no_key' };
  const model = mine.model || info.defaultModel;
  if (!model) return { ok: false, reason: 'no_model' };
  const baseUrl = info.needsBaseUrl ? (mine.baseUrl ?? '') : info.baseUrl;
  if (!baseUrl) return { ok: false, reason: 'no_base_url' };
  return {
    ok: true,
    ai: { provider, info, apiKey: key, model, baseUrl, maxOutputTokens: s.maxOutputTokens },
  };
}

export const NOT_READY_TEXT: Record<NotReady, string> = {
  disabled: 'O assistente está desligado.',
  no_key: 'Falta a chave da IA escolhida.',
  no_model: 'Falta o nome do modelo.',
  no_base_url: 'Falta o endereço da API.',
};

/* ───────── falar com a IA ───────── */

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export type AiErrorKind = 'auth' | 'model' | 'rate' | 'bad_request' | 'server' | 'network' | 'empty';

export class AiError extends Error {
  kind: AiErrorKind;
  status?: number;
  /** Trecho curto da resposta do provedor, só para o admin (nunca mostrado aos membros). */
  detail?: string;
  constructor(kind: AiErrorKind, status?: number, detail?: string) {
    super(kind);
    this.kind = kind;
    this.status = status;
    this.detail = detail;
  }
}

export const AI_ERROR_TEXT: Record<AiErrorKind, string> = {
  auth: 'A chave foi recusada pelo provedor. Confira se está correta e ativa.',
  model: 'Modelo não encontrado. Confira o nome do modelo.',
  rate: 'Limite do provedor atingido ou conta sem saldo. Tente de novo em instantes.',
  bad_request: 'O provedor recusou o pedido. Confira o modelo e as configurações.',
  server: 'O provedor está instável agora. Tente de novo em instantes.',
  network: 'Não consegui falar com o provedor (sem conexão ou demorou demais).',
  empty: 'A IA não devolveu resposta. Tente reformular.',
};

function kindFromStatus(status: number): AiErrorKind {
  if (status === 401 || status === 403) return 'auth';
  if (status === 404) return 'model';
  if (status === 429) return 'rate';
  if (status >= 500) return 'server';
  return 'bad_request';
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface CallOptions {
  system: string;
  messages: ChatMessage[];
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

interface Built {
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

function build(ai: ResolvedAi, o: CallOptions): Built {
  const json = { 'Content-Type': 'application/json' };
  if (ai.provider === 'gemini') {
    return {
      url: `${ai.baseUrl}/models/${encodeURIComponent(ai.model)}:generateContent`,
      headers: { ...json, 'x-goog-api-key': ai.apiKey },
      body: {
        systemInstruction: { parts: [{ text: o.system }] },
        contents: o.messages.map((m) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.content }],
        })),
        generationConfig: { maxOutputTokens: ai.maxOutputTokens, temperature: 0.4 },
      },
    };
  }
  if (ai.provider === 'anthropic') {
    return {
      url: `${ai.baseUrl}/messages`,
      headers: { ...json, 'x-api-key': ai.apiKey, 'anthropic-version': '2023-06-01' },
      body: { model: ai.model, max_tokens: ai.maxOutputTokens, system: o.system, messages: o.messages },
    };
  }
  // OpenAI e compatíveis
  return {
    url: `${ai.baseUrl}/chat/completions`,
    headers: { ...json, Authorization: `Bearer ${ai.apiKey}` },
    body: {
      model: ai.model,
      messages: [{ role: 'system', content: o.system }, ...o.messages],
      ...(ai.provider === 'openai'
        ? { max_completion_tokens: ai.maxOutputTokens }
        : { max_tokens: ai.maxOutputTokens }),
    },
  };
}

function extract(ai: ResolvedAi, data: unknown): string {
  const d = data as Record<string, any>;
  if (ai.provider === 'gemini') {
    const parts = d?.candidates?.[0]?.content?.parts;
    return Array.isArray(parts)
      ? parts.map((p: { text?: unknown }) => (typeof p?.text === 'string' ? p.text : '')).join('')
      : '';
  }
  if (ai.provider === 'anthropic') {
    const blocks = d?.content;
    return Array.isArray(blocks)
      ? blocks
          .map((b: { type?: string; text?: unknown }) =>
            b?.type === 'text' && typeof b.text === 'string' ? b.text : '',
          )
          .join('')
      : '';
  }
  const c = d?.choices?.[0]?.message?.content;
  return typeof c === 'string' ? c : '';
}

/** Um pedido à IA escolhida. Lança `AiError` com o motivo; nunca devolve a chave nem o corpo bruto. */
export async function callModel(ai: ResolvedAi, o: CallOptions): Promise<string> {
  const req = build(ai, o);
  const doFetch: FetchLike = o.fetchImpl ?? ((url, init) => fetch(url, init));
  let res: Response;
  try {
    res = await doFetch(req.url, {
      method: 'POST',
      headers: req.headers,
      body: JSON.stringify(req.body),
      signal: AbortSignal.timeout(o.timeoutMs ?? 25_000),
    });
  } catch {
    throw new AiError('network');
  }
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    let detail = '';
    try {
      const j = JSON.parse(text) as Record<string, any>;
      const m = j?.error?.message ?? j?.message ?? j?.error;
      detail = typeof m === 'string' ? m : '';
    } catch {
      /* corpo não é JSON */
    }
    const safe = ai.apiKey ? detail.split(ai.apiKey).join('***') : detail;
    throw new AiError(kindFromStatus(res.status), res.status, safe.slice(0, 160));
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new AiError('empty', res.status);
  }
  const out = extract(ai, data).trim();
  if (!out) throw new AiError('empty', res.status);
  return out;
}

/* ───────── cota por dia ───────── */

const KEEP_DAYS = 14;

export function aiUsage(db: Pick<Database, 'aiUsageByDay'>, userId: string, now: Date) {
  const day = db.aiUsageByDay?.[localParts(now).day] ?? {};
  let total = 0;
  for (const n of Object.values(day)) total += n;
  return { user: day[userId] ?? 0, total };
}

export function bumpAiUsage(db: Pick<Database, 'aiUsageByDay'>, userId: string, now: Date): void {
  const all = db.aiUsageByDay ?? (db.aiUsageByDay = {});
  const day = localParts(now).day;
  const today = all[day] ?? (all[day] = {});
  today[userId] = (today[userId] ?? 0) + 1;
  const keys = Object.keys(all).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - KEEP_DAYS))) delete all[k];
}

/* ───────── salvar o que o admin digitou ───────── */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/**
 * Junta o que o admin enviou com o que já estava salvo. A chave só muda se vier um valor novo (ou `clearKey`);
 * campo vazio de chave significa "manter a que está salva".
 */
export function applyAiSettingsInput(
  current: AppSettings['ai'],
  input: unknown,
  secret: string,
): { ok: true; ai: AiSettings } | { ok: false; error: string } {
  const body: Obj = isObj(input) ? input : {};
  const cur = resolveAiSettings(current);
  const next: AiSettings = { ...cur, providers: { ...cur.providers } };

  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') return { ok: false, error: 'Valor inválido para ligar/desligar.' };
    next.enabled = body.enabled;
  }
  if (body.provider !== undefined) {
    if (!isAiProvider(body.provider)) return { ok: false, error: 'IA ativa inválida.' };
    next.provider = body.provider;
  }
  const num = (
    field: 'dailyLimitPerUser' | 'dailyLimitTotal' | 'maxOutputTokens',
    r: { min: number; max: number },
    label: string,
  ) => {
    const v = body[field];
    if (v === undefined) return null;
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(n) || n < r.min || n > r.max)
      return `${label}: use um número entre ${r.min} e ${r.max}.`;
    next[field] = Math.round(n);
    return null;
  };
  const numErr =
    num('dailyLimitPerUser', LIMITS.perUser, 'Limite por pessoa') ??
    num('dailyLimitTotal', LIMITS.total, 'Limite geral do dia') ??
    num('maxOutputTokens', LIMITS.tokens, 'Tamanho máximo da resposta');
  if (numErr) return { ok: false, error: numErr };

  if (body.providers !== undefined) {
    if (!isObj(body.providers)) return { ok: false, error: 'Configuração das IAs inválida.' };
    for (const [id, raw] of Object.entries(body.providers)) {
      if (!isAiProvider(id)) return { ok: false, error: 'IA desconhecida.' };
      if (!isObj(raw)) return { ok: false, error: 'Configuração da IA inválida.' };
      const info = AI_PROVIDERS[id];
      const mine: AiProviderSettings = { ...(next.providers[id] ?? {}) };
      if (raw.clearKey === true) {
        delete mine.keyEnc;
        delete mine.keyHint;
      }
      if (typeof raw.key === 'string' && raw.key.trim()) {
        const key = cleanApiKey(raw.key);
        if (!key)
          return {
            ok: false,
            error: `A chave de ${info.label} não parece válida. Cole só a chave, sem espaços.`,
          };
        mine.keyEnc = encryptSecret(key, secret);
        mine.keyHint = keyHintOf(key);
      }
      if (raw.model !== undefined) {
        if (typeof raw.model === 'string' && !raw.model.trim()) delete mine.model;
        else {
          const m = cleanModel(raw.model);
          if (!m) return { ok: false, error: `Nome do modelo de ${info.label} inválido.` };
          mine.model = m;
        }
      }
      if (raw.baseUrl !== undefined && info.needsBaseUrl) {
        if (typeof raw.baseUrl === 'string' && !raw.baseUrl.trim()) delete mine.baseUrl;
        else {
          const u = cleanBaseUrl(raw.baseUrl);
          if (!u)
            return {
              ok: false,
              error: 'Endereço da API inválido. Use https:// e um site público (sem localhost nem IP).',
            };
          mine.baseUrl = u;
        }
      }
      next.providers[id] = mine;
    }
  }
  return { ok: true, ai: next };
}

/** O que o painel do admin enxerga: nunca a chave, só se existe, de onde vem e o final dela. */
export function adminAiView(raw: AppSettings['ai'], secret: string, env: NodeJS.ProcessEnv = process.env) {
  const s = resolveAiSettings(raw);
  const ready = resolveAi(raw, secret, { env });
  return {
    settings: {
      enabled: s.enabled,
      provider: s.provider,
      dailyLimitPerUser: s.dailyLimitPerUser,
      dailyLimitTotal: s.dailyLimitTotal,
      maxOutputTokens: s.maxOutputTokens,
    },
    limits: LIMITS,
    ready: ready.ok,
    notReady: ready.ok ? null : { reason: ready.reason, text: NOT_READY_TEXT[ready.reason] },
    providers: AI_PROVIDER_IDS.map((id) => {
      const info = AI_PROVIDERS[id];
      const mine = s.providers[id] ?? {};
      const k = resolveKey(s, id, secret, env);
      return {
        id,
        label: info.label,
        needsBaseUrl: info.needsBaseUrl,
        defaultModel: info.defaultModel,
        modelHint: info.modelHint,
        keyUrl: info.keyUrl,
        envVar: info.envVar,
        hasKey: Boolean(k.key),
        fromEnv: k.fromEnv,
        keyHint: k.fromEnv ? '' : (mine.keyHint ?? ''),
        model: mine.model ?? '',
        baseUrl: mine.baseUrl ?? '',
      };
    }),
  };
}
