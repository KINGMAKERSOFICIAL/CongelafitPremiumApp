import { describe, expect, it } from 'vitest';
import {
  DEFAULT_QUEUE_SETTINGS,
  MAX_ATTEMPTS,
  MAX_PER_TICK,
  audienceMembers,
  bumpSentToday,
  cancelJobs,
  enqueueActivation,
  enqueueJobs,
  localParts,
  plannedSends,
  pruneJobs,
  queueStats,
  resolveQueueSettings,
  runQueue,
  sentToday,
  staleReason,
  validateQueueSettingsInput,
  type SendOutcome,
} from '../../server/emailQueue';
import type { Database, EmailJob, StoredUser } from '../../server/types';

/** 17/12/2026 12:00 em Brasília (UTC-3). */
const NOON = new Date('2026-12-17T15:00:00Z');
const at = (hh: number, mm = 0) => new Date(Date.UTC(2026, 11, 17, hh + 3, mm));
const daysAgo = (n: number, from: Date = NOON) => new Date(from.getTime() - n * 86_400_000).toISOString();

function user(id: string, o: Partial<StoredUser> = {}): StoredUser {
  return {
    id,
    email: `${id}@exemplo.com`,
    name: `Pessoa ${id}`,
    passwordHash: '',
    passwordSalt: '',
    role: 'member',
    status: 'active',
    needsPasswordSetup: false,
    loginCount: 1,
    createdAt: daysAgo(10),
    updatedAt: daysAgo(10),
    ...o,
  };
}

function makeDb(users: StoredUser[] = [], o: Partial<Database> = {}): Database {
  return {
    users,
    settings: { updatedAt: '' } as Database['settings'],
    emailQueue: [],
    emailSentByDay: {},
    emailLogs: [],
    ...o,
  } as unknown as Database;
}

function job(id: string, userId: string, o: Partial<EmailJob> = {}): EmailJob {
  return {
    id,
    createdAt: daysAgo(0),
    userId,
    to: `${userId}@exemplo.com`,
    name: userId,
    type: 'announcement',
    campaign: 'Aviso',
    status: 'pending',
    attempts: 0,
    ...o,
  };
}

const okSend = async (): Promise<SendOutcome> => ({ status: 'sent' });
const noSleep = async () => undefined;

describe('fila de e-mails: configurações', () => {
  it('o padrão é 90 por dia, das 8h às 20h, espalhado, sem pausa e com a ativação desligada', () => {
    expect(resolveQueueSettings(undefined)).toEqual({
      dailyLimit: 90,
      windowStart: '08:00',
      windowEnd: '20:00',
      spread: true,
      paused: false,
      activationEnabled: false,
    });
  });

  it('descarta valores inválidos e limita o teto diário', () => {
    expect(resolveQueueSettings({ dailyLimit: 9999 }).dailyLimit).toBe(500);
    expect(resolveQueueSettings({ dailyLimit: 0 }).dailyLimit).toBe(1);
    expect(resolveQueueSettings({ dailyLimit: Number.NaN }).dailyLimit).toBe(90);
    expect(resolveQueueSettings({ windowStart: '22:00', windowEnd: '06:00' })).toMatchObject({
      windowStart: '08:00',
      windowEnd: '20:00',
    });
  });

  it('valida o que vem do painel e explica o erro em português', () => {
    const cur = DEFAULT_QUEUE_SETTINGS;
    expect(validateQueueSettingsInput({ dailyLimit: 60 }, cur)).toMatchObject({ ok: true });
    expect(validateQueueSettingsInput({ dailyLimit: 0 }, cur)).toMatchObject({ ok: false });
    expect(validateQueueSettingsInput({ dailyLimit: 1.5 }, cur)).toMatchObject({ ok: false });
    expect(validateQueueSettingsInput({ windowStart: '25:00' }, cur)).toMatchObject({ ok: false });
    expect(validateQueueSettingsInput({ windowStart: '21:00' }, cur)).toMatchObject({
      ok: false,
      error: expect.stringContaining('depois do início'),
    });
    expect(validateQueueSettingsInput({ paused: 'sim' }, cur)).toMatchObject({ ok: false });
    const r = validateQueueSettingsInput({ paused: true, windowStart: '9:30' }, cur);
    expect(r).toMatchObject({ ok: true, settings: { paused: true, windowStart: '09:30' } });
  });
});

describe('fila de e-mails: dia e hora de Brasília', () => {
  it('converte UTC para o horário de Brasília, inclusive na virada do dia', () => {
    expect(localParts(new Date('2026-12-17T15:00:00Z'))).toEqual({ day: '2026-12-17', minutes: 12 * 60 });
    expect(localParts(new Date('2026-12-17T02:30:00Z'))).toEqual({ day: '2026-12-16', minutes: 23 * 60 + 30 });
    expect(localParts(new Date('2026-12-17T03:00:00Z'))).toEqual({ day: '2026-12-17', minutes: 0 });
  });

  it('o contador do dia zera na meia-noite de Brasília e guarda só os últimos 14 dias', () => {
    const db = makeDb();
    bumpSentToday(db, new Date('2026-12-17T02:59:00Z')); // 23:59 do dia 16
    bumpSentToday(db, new Date('2026-12-17T03:01:00Z')); // 00:01 do dia 17
    bumpSentToday(db, new Date('2026-12-17T10:00:00Z'));
    expect(db.emailSentByDay).toEqual({ '2026-12-16': 1, '2026-12-17': 2 });
    expect(sentToday(db, NOON)).toBe(2);
    for (let i = 1; i <= 20; i++) bumpSentToday(db, new Date(Date.UTC(2026, 10, i, 15)));
    expect(Object.keys(db.emailSentByDay!).length).toBeLessThanOrEqual(14);
  });
});

describe('fila de e-mails: quantos podem sair agora', () => {
  const base = { now: NOON, settings: DEFAULT_QUEUE_SETTINGS, sentToday: 0, pending: 50, provider: 'resend' as const };

  it('sem provedor configurado (outbox) nada sai', () => {
    expect(plannedSends({ ...base, provider: 'outbox' })).toEqual({ count: 0, reason: 'outbox' });
    expect(plannedSends({ ...base, provider: 'outbox', manual: true }).count).toBe(0);
  });

  it('pausada ou vazia não manda nada', () => {
    expect(plannedSends({ ...base, settings: { ...base.settings, paused: true } })).toMatchObject({ count: 0, reason: 'paused' });
    expect(plannedSends({ ...base, pending: 0 })).toMatchObject({ count: 0, reason: 'empty' });
  });

  it('fora da janela de horário não manda, mas o envio manual manda', () => {
    expect(plannedSends({ ...base, now: at(7, 59) })).toMatchObject({ count: 0, reason: 'outside_window' });
    expect(plannedSends({ ...base, now: at(20, 0) })).toMatchObject({ count: 0, reason: 'outside_window' });
    expect(plannedSends({ ...base, now: at(23, 0), manual: true }).count).toBe(MAX_PER_TICK);
  });

  it('nunca passa do limite do dia, nem no envio manual', () => {
    expect(plannedSends({ ...base, sentToday: 90 })).toMatchObject({ count: 0, reason: 'daily_limit' });
    expect(plannedSends({ ...base, sentToday: 95, manual: true })).toMatchObject({ count: 0, reason: 'daily_limit' });
    expect(plannedSends({ ...base, sentToday: 88, settings: { ...base.settings, spread: false } }).count).toBe(2);
  });

  it('sem espalhar, manda em lotes de até 5 por ciclo', () => {
    const settings = { ...base.settings, spread: false };
    expect(plannedSends({ ...base, settings }).count).toBe(MAX_PER_TICK);
    expect(plannedSends({ ...base, settings, pending: 2 }).count).toBe(2);
  });

  it('espalhado: no começo da janela sai 1, e depois segue o ritmo do dia', () => {
    expect(plannedSends({ ...base, now: at(8, 0) }).count).toBe(1);
    expect(plannedSends({ ...base, now: at(8, 0), sentToday: 1 })).toMatchObject({ count: 0, reason: 'spread' });
    // 90 por dia em 12 h = 7,5 por hora: 4 h depois já devem ter saído cerca de 31
    expect(plannedSends({ ...base, now: at(12, 0), sentToday: 31 })).toMatchObject({ count: 0, reason: 'spread' });
    expect(plannedSends({ ...base, now: at(12, 0), sentToday: 30 }).count).toBe(1);
    // quem ficou para trás recupera, mas só 5 por ciclo
    expect(plannedSends({ ...base, now: at(12, 0), sentToday: 0 }).count).toBe(MAX_PER_TICK);
  });

  it('espalhado: ao fim da janela o dia fecha exatamente no limite', () => {
    expect(plannedSends({ ...base, now: at(19, 59), sentToday: 85 }).count).toBe(5);
    expect(plannedSends({ ...base, now: at(19, 59), sentToday: 89 }).count).toBe(1);
  });

  it('pequenos envios não ficam presos o dia todo: 3 na fila saem nos primeiros ciclos', () => {
    let sent = 0;
    for (let m = 0; m < 30 && sent < 3; m++) {
      sent += plannedSends({ ...base, now: at(8, m), pending: 3 - sent, sentToday: sent }).count;
    }
    expect(sent).toBe(3);
  });
});

describe('fila de e-mails: quem entra', () => {
  const users = [
    user('a'),
    user('b', { loginCount: 0 }),
    user('c', { status: 'canceled' }),
    user('d', { status: 'pending' }),
    user('e', { role: 'admin' }),
    user('f', { email: 'sem-arroba' }),
  ];

  it('só membros com acesso ativo e e-mail válido; nunca o admin', () => {
    expect(audienceMembers(users, 'active', new Set()).map((u) => u.id)).toEqual(['a', 'b']);
  });

  it('filtra por quem ainda não montou a semana e por quem nunca abriu o app', () => {
    expect(audienceMembers(users, 'no_week', new Set(['a'])).map((u) => u.id)).toEqual(['b']);
    expect(audienceMembers(users, 'never_logged', new Set()).map((u) => u.id)).toEqual(['b']);
  });

  it('não coloca a mesma pessoa duas vezes na fila (clique duplo)', () => {
    const db = makeDb();
    const us = users.slice(0, 2);
    const a = enqueueJobs(db, { users: us, type: 'announcement', campaign: 'Aviso', now: NOON });
    const b = enqueueJobs(db, { users: us, type: 'announcement', campaign: 'Aviso', now: NOON });
    expect(a).toEqual({ added: 2, skipped: 0 });
    expect(b).toEqual({ added: 0, skipped: 2 });
    expect(db.emailQueue).toHaveLength(2);
  });

  it('um aviso enviado há mais de 24 h pode ser mandado de novo; um lembrete de ativação não', () => {
    const db = makeDb(users, {
      emailQueue: [
        job('1', 'a', { status: 'sent', sentAt: daysAgo(3) }),
        job('2', 'a', { type: 'activation_day3', status: 'sent', sentAt: daysAgo(30) }),
      ],
    });
    expect(enqueueJobs(db, { users: [users[0]], type: 'announcement', campaign: 'x', now: NOON }).added).toBe(1);
    expect(enqueueJobs(db, { users: [users[0]], type: 'activation_day3', campaign: 'x', now: NOON }).added).toBe(0);
  });
});

describe('fila de e-mails: lembretes de ativação (dia 1, 3 e 6)', () => {
  const built = (...ids: string[]) => new Set(ids);
  const run = (us: StoredUser[], b = built()) => {
    const db = makeDb(us);
    const r = enqueueActivation(db, { users: us, builtWeek: b, now: NOON });
    return { r, types: (db.emailQueue ?? []).map((j) => `${j.userId}:${j.type}`) };
  };

  it('dia 1: só para quem comprou ontem e ainda não abriu o app', () => {
    const { types } = run([
      user('novo', { createdAt: daysAgo(1), loginCount: 0 }),
      user('abriu', { createdAt: daysAgo(1), loginCount: 2 }),
    ]);
    expect(types).toEqual(['novo:activation_day1']);
  });

  it('dia 3 e dia 6: para quem ainda não montou a semana, no dia certo', () => {
    const { types } = run([user('t', { createdAt: daysAgo(3) }), user('s', { createdAt: daysAgo(6) })]);
    expect(types.sort()).toEqual(['s:activation_day6', 't:activation_day3']);
  });

  it('quem já montou a primeira semana não recebe nada', () => {
    const { types } = run([user('t', { createdAt: daysAgo(3) }), user('s', { createdAt: daysAgo(6) })], built('t', 's'));
    expect(types).toEqual([]);
  });

  it('só o passo mais recente: quem comprou há 5 dias leva o do dia 3, não os do dia 1 e 3', () => {
    const { types } = run([user('x', { createdAt: daysAgo(5), loginCount: 0 })]);
    expect(types).toEqual(['x:activation_day3']);
  });

  it('quem liga a sequência tarde não recebe lembrete de compra antiga', () => {
    const { types } = run([user('velho', { createdAt: daysAgo(40), loginCount: 0 }), user('d9', { createdAt: daysAgo(9) })]);
    expect(types).toEqual([]);
  });

  it('não repete o mesmo lembrete nos ciclos seguintes', () => {
    const us = [user('t', { createdAt: daysAgo(3) })];
    const db = makeDb(us);
    const a = enqueueActivation(db, { users: us, builtWeek: built(), now: NOON });
    const b = enqueueActivation(db, { users: us, builtWeek: built(), now: new Date(NOON.getTime() + 3_600_000) });
    expect(a.added).toBe(1);
    expect(b.added).toBe(0);
    expect(db.emailQueue).toHaveLength(1);
  });

  it('ignora cancelados, pendentes e o admin', () => {
    const { types } = run([
      user('c', { createdAt: daysAgo(3), status: 'canceled' }),
      user('p', { createdAt: daysAgo(3), status: 'pending' }),
      user('adm', { createdAt: daysAgo(3), role: 'admin' }),
    ]);
    expect(types).toEqual([]);
  });
});

describe('fila de e-mails: rodar', () => {
  const settings90 = { dailyLimit: 90 };
  const many = (n: number) => Array.from({ length: n }, (_, i) => user(`u${i}`));
  const dbWith = (n: number, sentAlready = 0): Database => {
    const us = many(n);
    const db = makeDb(us, { emailQueue: us.map((u, i) => job(`j${i}`, u.id, { createdAt: new Date(NOON.getTime() + i).toISOString() })) });
    db.settings = { updatedAt: '', emailQueue: { ...settings90, spread: false } } as Database['settings'];
    if (sentAlready) db.emailSentByDay = { '2026-12-17': sentAlready };
    return db;
  };
  const deps = (over: Partial<Parameters<typeof runQueue>[1]> = {}) => ({
    now: NOON,
    provider: 'resend' as const,
    builtWeek: new Set<string>(),
    send: okSend,
    persist: () => undefined,
    sleep: noSleep,
    ...over,
  });

  it('manda a fila em ordem de chegada e marca como enviado', async () => {
    const db = dbWith(3);
    const order: string[] = [];
    const r = await runQueue(db, deps({ send: async (j) => (order.push(j.id), { status: 'sent' }) }));
    expect(r.sent).toBe(3);
    expect(order).toEqual(['j0', 'j1', 'j2']);
    expect(db.emailQueue!.every((j) => j.status === 'sent' && j.sentAt && j.attempts === 1)).toBe(true);
    expect(sentToday(db, NOON)).toBe(3);
  });

  it('nunca passa de 90 por dia, mesmo rodando o dia inteiro', async () => {
    const db = dbWith(200);
    let total = 0;
    for (let minute = 0; minute < 12 * 60; minute++) {
      const r = await runQueue(db, deps({ now: new Date(at(8, 0).getTime() + minute * 60_000) }));
      total += r.sent;
    }
    expect(total).toBe(90);
    expect(sentToday(db, NOON)).toBe(90);
    expect(db.emailQueue!.filter((j) => j.status === 'pending')).toHaveLength(110);
  });

  it('conta os e-mails de acesso já enviados no dia (boas-vindas e senha) na cota', async () => {
    const db = dbWith(50, 86);
    const r = await runQueue(db, deps());
    expect(r.sent).toBe(4);
    expect(sentToday(db, NOON)).toBe(90);
  });

  it('no dia seguinte a cota volta', async () => {
    const db = dbWith(10, 90);
    expect((await runQueue(db, deps())).sent).toBe(0);
    const amanha = new Date(NOON.getTime() + 86_400_000);
    expect((await runQueue(db, deps({ now: amanha }))).sent).toBe(MAX_PER_TICK);
  });

  it('com o provedor em outbox não manda nem marca nada como enviado', async () => {
    const db = dbWith(3);
    let calls = 0;
    const r = await runQueue(db, deps({ provider: 'outbox', send: async () => (calls++, { status: 'sent' }) }));
    expect(r).toMatchObject({ sent: 0, reason: 'outbox' });
    expect(calls).toBe(0);
    expect(db.emailQueue!.every((j) => j.status === 'pending' && j.attempts === 0)).toBe(true);
  });

  it('se o envio voltar como outbox, não marca como enviado nem gasta tentativa', async () => {
    const db = dbWith(2);
    const r = await runQueue(db, deps({ send: async () => ({ status: 'outbox' }) }));
    expect(r.sent).toBe(0);
    expect(db.emailQueue!.every((j) => j.status === 'pending' && j.attempts === 0)).toBe(true);
    expect(sentToday(db, NOON)).toBe(0);
  });

  it('pausada: nada sai', async () => {
    const db = dbWith(3);
    db.settings.emailQueue = { ...db.settings.emailQueue, paused: true };
    expect(await runQueue(db, deps())).toMatchObject({ sent: 0, reason: 'paused' });
  });

  it('falha: tenta de novo daqui a 15 minutos e desiste depois de 3 tentativas', async () => {
    const db = dbWith(1);
    const fail = async (): Promise<SendOutcome> => ({ status: 'failed', error: 'Resend HTTP 500' });
    const r1 = await runQueue(db, deps({ send: fail }));
    expect(r1.failed).toBe(1);
    const j = db.emailQueue![0];
    expect(j).toMatchObject({ status: 'pending', attempts: 1, error: 'Resend HTTP 500' });
    expect(Date.parse(j.nextTryAt!) - NOON.getTime()).toBe(15 * 60_000);
    // antes do prazo não tenta
    expect((await runQueue(db, deps({ send: fail, now: new Date(NOON.getTime() + 60_000) }))).failed).toBe(0);
    let now = new Date(NOON.getTime() + 16 * 60_000);
    await runQueue(db, deps({ send: fail, now }));
    now = new Date(now.getTime() + 16 * 60_000);
    await runQueue(db, deps({ send: fail, now }));
    expect(j.attempts).toBe(MAX_ATTEMPTS);
    expect(j.status).toBe('failed');
    expect(sentToday(db, now)).toBe(0);
  });

  it('uma falha interrompe o ciclo (não insiste num provedor com problema)', async () => {
    const db = dbWith(4);
    let calls = 0;
    await runQueue(db, deps({ send: async () => (calls++, { status: 'failed', error: 'x' }) }));
    expect(calls).toBe(1);
  });

  it('antes de enviar confere o membro: cancelado, reembolsado ou que já montou a semana não recebe', async () => {
    const us = [user('a'), user('b', { status: 'refunded' }), user('c'), user('d', { loginCount: 3 })];
    const db = makeDb(us, {
      emailQueue: [
        job('1', 'a', { createdAt: '2026-12-17T00:00:01Z' }),
        job('2', 'b', { createdAt: '2026-12-17T00:00:02Z' }),
        job('3', 'c', { type: 'activation_day3', createdAt: '2026-12-17T00:00:03Z' }),
        job('4', 'd', { type: 'activation_day1', createdAt: '2026-12-17T00:00:04Z' }),
        job('5', 'zz', { createdAt: '2026-12-17T00:00:05Z' }),
      ],
    });
    db.settings = { updatedAt: '', emailQueue: { spread: false } } as Database['settings'];
    const sentTo: string[] = [];
    const r = await runQueue(db, deps({ builtWeek: new Set(['c']), send: async (j) => (sentTo.push(j.userId), { status: 'sent' }) }));
    expect(sentTo).toEqual(['a']);
    expect(r).toMatchObject({ sent: 1, canceled: 4 });
    const byId = Object.fromEntries(db.emailQueue!.map((j) => [j.id, j]));
    expect(byId['2'].error).toMatch(/não está mais ativo/);
    expect(byId['3'].error).toMatch(/já montou/);
    expect(byId['4'].error).toMatch(/já abriu o app/);
    expect(byId['5'].status).toBe('canceled');
  });

  it('cancelamentos não gastam a cota do dia', async () => {
    const us = many(6);
    const db = makeDb(us, { emailQueue: us.map((u, i) => job(`j${i}`, u.id, { createdAt: `2026-12-17T00:00:0${i}Z`, type: 'activation_day3' })) });
    db.settings = { updatedAt: '', emailQueue: { spread: false } } as Database['settings'];
    const r = await runQueue(db, deps({ builtWeek: new Set(['u0', 'u1', 'u2']) }));
    expect(r.canceled).toBe(3);
    expect(r.sent).toBe(3);
    expect(sentToday(db, NOON)).toBe(3);
  });

  it('grava o banco e o histórico depois de cada e-mail', async () => {
    const db = dbWith(2);
    let saved = 0;
    const logs: string[] = [];
    await runQueue(
      db,
      deps({
        persist: () => void saved++,
        onLog: (l) => void logs.push(l.id),
        send: async (j) => ({ status: 'sent', log: { id: `log-${j.id}` } as never }),
      }),
    );
    expect(saved).toBeGreaterThanOrEqual(2);
    expect(logs).toEqual(['log-j0', 'log-j1']);
  });

  it('o envio manual ("enviar agora") ignora o horário mas respeita o limite', async () => {
    const db = dbWith(10, 88);
    const r = await runQueue(db, deps({ now: at(23, 30), manual: true }));
    expect(r.sent).toBe(2);
  });
});

describe('fila de e-mails: cancelar, limpar e painel', () => {
  it('cancela só o que está esperando, por id ou tudo', () => {
    const db = makeDb([], { emailQueue: [job('1', 'a'), job('2', 'b'), job('3', 'c', { status: 'sent' })] });
    expect(cancelJobs(db, { ids: ['1', '3'] })).toBe(1);
    expect(db.emailQueue!.map((j) => j.status)).toEqual(['canceled', 'pending', 'sent']);
    expect(cancelJobs(db, { all: true })).toBe(1);
    expect(db.emailQueue!.map((j) => j.status)).toEqual(['canceled', 'canceled', 'sent']);
  });

  it('apaga da fila o que foi resolvido há mais de 90 dias, mas nunca o que ainda espera', () => {
    const db = makeDb([], {
      emailQueue: [
        job('velho', 'a', { status: 'sent', sentAt: daysAgo(120), createdAt: daysAgo(120) }),
        job('novo', 'b', { status: 'sent', sentAt: daysAgo(10) }),
        job('espera', 'c', { createdAt: daysAgo(200) }),
      ],
    });
    pruneJobs(db, NOON);
    expect(db.emailQueue!.map((j) => j.id)).toEqual(['novo', 'espera']);
  });

  it('o painel mostra a fila, a cota e por que está esperando', () => {
    const db = makeDb([], { emailQueue: [job('1', 'a'), job('2', 'b'), job('3', 'c', { status: 'failed' })], emailSentByDay: { '2026-12-17': 40 } });
    expect(queueStats(db, 'resend', at(8, 0))).toMatchObject({ pending: 2, sentToday: 40, remainingToday: 50, failed: 1, windowOpen: true, waiting: 'spread' });
    expect(queueStats(db, 'outbox', NOON).waiting).toBe('outbox');
    expect(queueStats(db, 'resend', at(22, 0))).toMatchObject({ windowOpen: false, waiting: 'outside_window' });
  });

  it('staleReason: membro existente e ativo, sem condição de ativação, pode receber', () => {
    expect(staleReason(job('1', 'a'), user('a'), false)).toBeNull();
    expect(staleReason(job('1', 'a'), undefined, false)).toMatch(/não existe/);
    expect(staleReason(job('1', 'a'), user('a', { role: 'admin' }), false)).toMatch(/não existe/);
  });
});
