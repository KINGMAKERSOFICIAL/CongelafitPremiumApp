/**
 * Fila de disparos organizados de e-mail.
 *
 * - Limite por dia (padrão 90, abaixo dos 100/dia do plano gratuito do Resend), contado em todos os
 *   e-mails enviados no dia de Brasília, inclusive os de acesso (boas-vindas e senha), que nunca
 *   esperam na fila mas gastam da cota.
 * - Janela de horário e ritmo: com "espalhar" ligado, os envios se distribuem pela janela.
 * - Cada envio confere de novo o membro (ainda ativo? já montou a semana?) antes de mandar.
 * - Sem provedor configurado (outbox) nada sai e nada é marcado como enviado.
 *
 * Tudo aqui é lógica pura ou recebe o envio de fora (`send`), para poder ser testada sem mandar e-mail.
 */
import crypto from 'node:crypto';
import type {
  Database,
  EmailJob,
  EmailLog,
  EmailQueueSettings,
  EmailTemplateType,
  StoredUser,
} from './types.ts';

export const QUEUE_TZ = 'America/Sao_Paulo';
export const DEFAULT_DAILY_LIMIT = 90;
export const MAX_DAILY_LIMIT = 500;
export const MAX_PER_TICK = 5;
export const MAX_ATTEMPTS = 3;
export const RETRY_DELAY_MIN = 15;
export const KEEP_DAYS = 90;
export const KEEP_SENT_DAY_COUNTERS = 14;
export const SEND_SPACING_MS = 700;

export const DEFAULT_QUEUE_SETTINGS: EmailQueueSettings = {
  dailyLimit: DEFAULT_DAILY_LIMIT,
  windowStart: '08:00',
  windowEnd: '20:00',
  spread: true,
  paused: false,
  activationEnabled: false,
};

export type QueueAudience = 'active' | 'no_week' | 'never_logged';

export const QUEUE_AUDIENCES: Array<{ id: QueueAudience; label: string }> = [
  { id: 'active', label: 'Todos os membros com acesso ativo' },
  { id: 'no_week', label: 'Quem ainda não montou a primeira semana' },
  { id: 'never_logged', label: 'Quem nunca abriu o app' },
];

/** Tipos que a pessoa pode disparar na hora (os de ativação saem sozinhos, pela sequência). */
export const MANUAL_TYPES: readonly EmailTemplateType[] = [
  'announcement',
  'activation_day1',
  'activation_day3',
  'activation_day6',
];

export function isActivationType(t: EmailTemplateType): boolean {
  return t === 'activation_day1' || t === 'activation_day3' || t === 'activation_day6';
}

/* ───────── configurações ───────── */

export function parseHHMM(v: unknown): number | null {
  if (typeof v !== 'string') return null;
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(v.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

const fmtHHMM = (min: number) =>
  `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** Junta o que está salvo com o padrão, descartando o que for inválido. */
export function resolveQueueSettings(saved?: Partial<EmailQueueSettings> | null): EmailQueueSettings {
  const d = DEFAULT_QUEUE_SETTINGS;
  const s = saved && typeof saved === 'object' ? saved : {};
  const limit = Number(s.dailyLimit);
  let start = parseHHMM(s.windowStart) ?? parseHHMM(d.windowStart)!;
  let end = parseHHMM(s.windowEnd) ?? parseHHMM(d.windowEnd)!;
  if (end <= start) {
    start = parseHHMM(d.windowStart)!;
    end = parseHHMM(d.windowEnd)!;
  }
  return {
    dailyLimit: Number.isFinite(limit)
      ? Math.min(MAX_DAILY_LIMIT, Math.max(1, Math.round(limit)))
      : d.dailyLimit,
    windowStart: fmtHHMM(start),
    windowEnd: fmtHHMM(end),
    spread: typeof s.spread === 'boolean' ? s.spread : d.spread,
    paused: typeof s.paused === 'boolean' ? s.paused : d.paused,
    activationEnabled: typeof s.activationEnabled === 'boolean' ? s.activationEnabled : d.activationEnabled,
  };
}

/** Valida o que veio do painel; devolve a mensagem de erro em português ou as configurações prontas. */
export function validateQueueSettingsInput(
  input: Record<string, unknown>,
  current: EmailQueueSettings,
): { ok: true; settings: EmailQueueSettings } | { ok: false; error: string } {
  const next = { ...current };
  if (input.dailyLimit !== undefined) {
    const n = Number(input.dailyLimit);
    if (!Number.isInteger(n) || n < 1 || n > MAX_DAILY_LIMIT) {
      return { ok: false, error: `O limite por dia deve ser um número inteiro de 1 a ${MAX_DAILY_LIMIT}.` };
    }
    next.dailyLimit = n;
  }
  if (input.windowStart !== undefined) {
    if (parseHHMM(input.windowStart) === null)
      return { ok: false, error: 'Horário de início inválido (use HH:MM).' };
    next.windowStart = fmtHHMM(parseHHMM(input.windowStart)!);
  }
  if (input.windowEnd !== undefined) {
    if (parseHHMM(input.windowEnd) === null)
      return { ok: false, error: 'Horário de fim inválido (use HH:MM).' };
    next.windowEnd = fmtHHMM(parseHHMM(input.windowEnd)!);
  }
  if (parseHHMM(next.windowEnd)! <= parseHHMM(next.windowStart)!) {
    return { ok: false, error: 'O horário de fim precisa ser depois do início.' };
  }
  for (const k of ['spread', 'paused', 'activationEnabled'] as const) {
    if (input[k] !== undefined) {
      if (typeof input[k] !== 'boolean') return { ok: false, error: 'Valor inválido em uma das opções.' };
      next[k] = input[k] as boolean;
    }
  }
  return { ok: true, settings: next };
}

/* ───────── relógio de Brasília ───────── */

export function localParts(now: Date): { day: string; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: QUEUE_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  return {
    day: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

/** Dias de calendário (Brasília) entre duas datas ISO. */
export function localDaysBetween(fromIso: string, to: Date): number {
  const a = Date.parse(`${localParts(new Date(fromIso)).day}T00:00:00Z`);
  const b = Date.parse(`${localParts(to).day}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

/* ───────── cota do dia ───────── */

export function sentToday(db: Pick<Database, 'emailSentByDay'>, now: Date): number {
  return db.emailSentByDay?.[localParts(now).day] ?? 0;
}

/** Soma 1 ao contador do dia (qualquer e-mail enviado de verdade) e apaga contadores antigos. */
export function bumpSentToday(db: Pick<Database, 'emailSentByDay'>, now: Date): void {
  const counters = db.emailSentByDay ?? (db.emailSentByDay = {});
  const day = localParts(now).day;
  counters[day] = (counters[day] ?? 0) + 1;
  const keys = Object.keys(counters).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - KEEP_SENT_DAY_COUNTERS))) delete counters[k];
}

export type WaitReason = 'paused' | 'outbox' | 'outside_window' | 'daily_limit' | 'spread' | 'empty';

export interface Plan {
  /** Quantos e-mails podem sair agora. */
  count: number;
  /** Se `count` for 0, o motivo. */
  reason?: WaitReason;
}

/** Quantos e-mails a fila pode mandar neste instante. */
export function plannedSends(o: {
  now: Date;
  settings: EmailQueueSettings;
  sentToday: number;
  pending: number;
  provider: 'smtp' | 'resend' | 'outbox';
  /** Envio manual ("enviar agora"): ignora a janela e o ritmo, mas nunca o limite do dia. */
  manual?: boolean;
}): Plan {
  const { settings: st } = o;
  if (o.provider === 'outbox') return { count: 0, reason: 'outbox' };
  if (st.paused) return { count: 0, reason: 'paused' };
  if (o.pending <= 0) return { count: 0, reason: 'empty' };
  const left = st.dailyLimit - o.sentToday;
  if (left <= 0) return { count: 0, reason: 'daily_limit' };
  const cap = Math.min(left, o.pending, MAX_PER_TICK);
  if (o.manual) return { count: cap };

  const start = parseHHMM(st.windowStart)!;
  const end = parseHHMM(st.windowEnd)!;
  const min = localParts(o.now).minutes;
  if (min < start || min >= end) return { count: 0, reason: 'outside_window' };
  if (!st.spread) return { count: cap };

  // Espalhado: o que já "deveria" ter saído até agora, proporcional ao trecho da janela que passou.
  const shouldBeSent = Math.ceil((st.dailyLimit * (min - start + 1)) / (end - start));
  const n = Math.min(cap, shouldBeSent - o.sentToday);
  return n > 0 ? { count: n } : { count: 0, reason: 'spread' };
}

/** Quando o limite do dia acaba, quanto falta (para mostrar no painel). */
export function remainingToday(settings: EmailQueueSettings, sent: number): number {
  return Math.max(0, settings.dailyLimit - sent);
}

export function isWindowOpen(settings: EmailQueueSettings, now: Date): boolean {
  const min = localParts(now).minutes;
  return min >= parseHHMM(settings.windowStart)! && min < parseHHMM(settings.windowEnd)!;
}

/* ───────── entrar na fila ───────── */

const hasEmail = (u: StoredUser) =>
  typeof u.email === 'string' && /^[^@\s]+@[^@\s]+$/.test(u.email) && !u.emailOptOut;

/** Membros (nunca o admin) com acesso ativo que fazem parte do público escolhido. */
export function audienceMembers(
  users: readonly StoredUser[],
  audience: QueueAudience,
  builtWeek: ReadonlySet<string>,
): StoredUser[] {
  return users.filter((u) => {
    if (u.role !== 'member' || u.status !== 'active' || !hasEmail(u)) return false;
    if (audience === 'no_week') return !builtWeek.has(u.id);
    if (audience === 'never_logged') return !u.loginCount;
    return true;
  });
}

export interface EnqueueResult {
  added: number;
  /** Já tinham um e-mail igual na fila ou já receberam há pouco. */
  skipped: number;
}

/**
 * Coloca na fila um e-mail por pessoa. Fica de fora quem já tem e-mail igual esperando ou recebeu um nas
 * últimas 24 horas (protege contra clique duplo); nos lembretes de ativação, quem já recebeu (ou teve o
 * lembrete cancelado) aquele passo, em qualquer data.
 */
export function enqueueJobs(
  db: Pick<Database, 'emailQueue'>,
  o: { users: readonly StoredUser[]; type: EmailTemplateType; campaign: string; now: Date },
): EnqueueResult {
  const jobs = db.emailQueue ?? (db.emailQueue = []);
  const seen = new Set<string>();
  const dayAgo = o.now.getTime() - 86_400_000;
  for (const j of jobs) {
    if (j.type !== o.type) continue;
    const recentlySent = j.status === 'sent' && Date.parse(j.sentAt ?? j.createdAt) >= dayAgo;
    if (j.status === 'pending' || recentlySent || isActivationType(o.type)) seen.add(j.userId);
  }
  let added = 0;
  let skipped = 0;
  for (const u of o.users) {
    if (seen.has(u.id)) {
      skipped += 1;
      continue;
    }
    jobs.push({
      id: crypto.randomUUID(),
      createdAt: o.now.toISOString(),
      userId: u.id,
      to: u.email,
      name: u.name,
      type: o.type,
      campaign: o.campaign,
      status: 'pending',
      attempts: 0,
    });
    seen.add(u.id);
    added += 1;
  }
  return { added, skipped };
}

/** Passos da sequência de ativação: dia, tipo e quem recebe. */
const ACTIVATION_STEPS: Array<{
  day: number;
  type: EmailTemplateType;
  label: string;
  applies: (u: StoredUser, built: boolean) => boolean;
}> = [
  {
    day: 1,
    type: 'activation_day1',
    label: 'Ativação · dia 1',
    applies: (u, built) => !u.loginCount && !built,
  },
  { day: 3, type: 'activation_day3', label: 'Ativação · dia 3', applies: (_u, built) => !built },
  { day: 6, type: 'activation_day6', label: 'Ativação · dia 6', applies: (_u, built) => !built },
];

/** Quantos dias depois do passo ele ainda vale (quem liga a sequência tarde não leva três e-mails de uma vez). */
export const ACTIVATION_GRACE_DAYS = 2;

/**
 * Lembretes de ativação para quem comprou há 1, 3 ou 6 dias e ainda não montou a primeira semana.
 * Só o passo mais recente que já venceu é enfileirado.
 */
export function enqueueActivation(
  db: Pick<Database, 'emailQueue'>,
  o: { users: readonly StoredUser[]; builtWeek: ReadonlySet<string>; now: Date },
): EnqueueResult {
  const total: EnqueueResult = { added: 0, skipped: 0 };
  const eligible = o.users.filter((u) => u.role === 'member' && u.status === 'active' && hasEmail(u));
  const byStep = new Map<number, StoredUser[]>();
  for (const u of eligible) {
    const age = localDaysBetween(u.createdAt, o.now);
    const step = [...ACTIVATION_STEPS]
      .reverse()
      .find((s) => age >= s.day && age <= s.day + ACTIVATION_GRACE_DAYS);
    if (!step || !step.applies(u, o.builtWeek.has(u.id))) continue;
    (byStep.get(step.day) ?? byStep.set(step.day, []).get(step.day)!).push(u);
  }
  for (const step of ACTIVATION_STEPS) {
    const users = byStep.get(step.day);
    if (!users?.length) continue;
    const r = enqueueJobs(db, { users, type: step.type, campaign: step.label, now: o.now });
    total.added += r.added;
    total.skipped += r.skipped;
  }
  return total;
}

/* ───────── cancelar e limpar ───────── */

export function cancelJobs(
  db: Pick<Database, 'emailQueue'>,
  o: { ids?: readonly string[]; all?: boolean; reason?: string },
): number {
  let n = 0;
  const only = o.ids ? new Set(o.ids) : null;
  for (const j of db.emailQueue ?? []) {
    if (j.status !== 'pending') continue;
    if (!o.all && !(only && only.has(j.id))) continue;
    j.status = 'canceled';
    j.error = o.reason ?? 'Cancelado pelo administrador.';
    n += 1;
  }
  return n;
}

/** Tira da fila o que já foi resolvido há mais de 90 dias. */
export function pruneJobs(db: Pick<Database, 'emailQueue'>, now: Date): void {
  if (!db.emailQueue) return;
  const limit = now.getTime() - KEEP_DAYS * 86_400_000;
  db.emailQueue = db.emailQueue.filter(
    (j) => j.status === 'pending' || Date.parse(j.sentAt ?? j.createdAt) >= limit,
  );
}

/* ───────── rodar a fila ───────── */

export interface SendOutcome {
  status: 'sent' | 'failed' | 'outbox';
  error?: string;
  log?: EmailLog;
}

export interface RunDeps {
  now: Date;
  provider: 'smtp' | 'resend' | 'outbox';
  builtWeek: ReadonlySet<string>;
  send: (job: EmailJob, user: StoredUser) => Promise<SendOutcome>;
  /** Grava o banco (chamado depois de cada e-mail, para não perder nada se o servidor cair). */
  persist: () => void;
  /** Guarda o registro do envio no histórico de e-mails. */
  onLog?: (log: EmailLog) => void;
  sleep?: (ms: number) => Promise<void>;
  manual?: boolean;
}

export interface RunSummary {
  sent: number;
  failed: number;
  canceled: number;
  reason?: WaitReason;
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Por que este e-mail não deve mais sair (membro mudou de situação), ou null se pode sair. */
export function staleReason(job: EmailJob, user: StoredUser | undefined, built: boolean): string | null {
  if (!user || user.role !== 'member') return 'O membro não existe mais.';
  if (user.status !== 'active') return 'O acesso do membro não está mais ativo.';
  if (user.emailOptOut) return 'A pessoa pediu para não receber estes e-mails.';
  if (isActivationType(job.type) && built) return 'A pessoa já montou a primeira semana.';
  if (job.type === 'activation_day1' && user.loginCount > 0) return 'A pessoa já abriu o app.';
  return null;
}

export async function runQueue(db: Database, deps: RunDeps): Promise<RunSummary> {
  const settings = resolveQueueSettings(db.settings.emailQueue);
  const jobs = db.emailQueue ?? [];
  const nowMs = deps.now.getTime();
  const due = jobs
    .filter((j) => j.status === 'pending' && (!j.nextTryAt || Date.parse(j.nextTryAt) <= nowMs))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  const plan = plannedSends({
    now: deps.now,
    settings,
    sentToday: sentToday(db, deps.now),
    pending: due.length,
    provider: deps.provider,
    manual: deps.manual,
  });
  const out: RunSummary = { sent: 0, failed: 0, canceled: 0, reason: plan.reason };
  if (plan.count <= 0) return out;

  const sleep = deps.sleep ?? wait;
  let budget = plan.count;
  for (const job of due) {
    if (budget <= 0) break;
    const user = db.users.find((u) => u.id === job.userId);
    const stale = staleReason(job, user, deps.builtWeek.has(job.userId));
    if (stale || !user) {
      job.status = 'canceled';
      job.error = stale ?? 'Membro não encontrado.';
      out.canceled += 1;
      deps.persist();
      continue; // não gastou cota
    }

    const res = await deps.send(job, user);
    job.attempts += 1;
    if (res.log) deps.onLog?.(res.log);

    if (res.status === 'sent') {
      job.status = 'sent';
      job.sentAt = deps.now.toISOString();
      job.error = undefined;
      job.nextTryAt = undefined;
      bumpSentToday(db, deps.now);
      out.sent += 1;
    } else if (res.status === 'outbox') {
      // Provedor não configurado de verdade: não marca como enviado nem gasta tentativa.
      job.attempts -= 1;
      out.reason = 'outbox';
      deps.persist();
      break;
    } else {
      job.error = res.error ?? 'Falha ao enviar.';
      if (job.attempts >= MAX_ATTEMPTS) {
        job.status = 'failed';
      } else {
        job.nextTryAt = new Date(nowMs + RETRY_DELAY_MIN * 60_000).toISOString();
      }
      out.failed += 1;
      deps.persist();
      break; // provedor com problema: para por aqui e tenta de novo no próximo ciclo
    }
    deps.persist();
    budget -= 1;
    if (budget > 0) await sleep(SEND_SPACING_MS);
  }
  return out;
}

/* ───────── painel ───────── */

export interface QueueStats {
  pending: number;
  sentToday: number;
  remainingToday: number;
  failed: number;
  windowOpen: boolean;
  /** Por que a fila não está mandando agora (null = pode mandar). */
  waiting: WaitReason | null;
}

export function queueStats(db: Database, provider: 'smtp' | 'resend' | 'outbox', now: Date): QueueStats {
  const settings = resolveQueueSettings(db.settings.emailQueue);
  const jobs = db.emailQueue ?? [];
  const pending = jobs.filter((j) => j.status === 'pending').length;
  const sent = sentToday(db, now);
  const plan = plannedSends({ now, settings, sentToday: sent, pending, provider });
  return {
    pending,
    sentToday: sent,
    remainingToday: remainingToday(settings, sent),
    failed: jobs.filter((j) => j.status === 'failed').length,
    windowOpen: isWindowOpen(settings, now),
    waiting: plan.count > 0 ? null : (plan.reason ?? null),
  };
}
