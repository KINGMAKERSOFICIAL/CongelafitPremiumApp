import { describe, expect, it } from 'vitest';
import {
  UNSUBSCRIBE_PATH,
  unsubscribeConfirmPage,
  unsubscribeToken,
  unsubscribeUrl,
  verifyUnsubscribeToken,
  wantsCampaigns,
} from '../../server/unsubscribe';
import { buildSimpleTemplateEmail } from '../../server/mailer';
import {
  audienceMembers,
  enqueueActivation,
  runQueue,
  staleReason,
} from '../../server/emailQueue';
import type { AppSettings, Database, EmailJob, StoredUser } from '../../server/types';

const SECRET = 'segredo-de-teste-com-mais-de-16-caracteres';
const NOON = new Date('2026-12-17T15:00:00Z');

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
    loginCount: 0,
    createdAt: new Date(NOON.getTime() - 3 * 86_400_000).toISOString(),
    updatedAt: '',
    ...o,
  };
}

describe('descadastro: link assinado', () => {
  it('o link verdadeiro devolve o id da pessoa', () => {
    const t = unsubscribeToken('user-123', SECRET);
    expect(verifyUnsubscribeToken(t, SECRET)).toBe('user-123');
  });

  it('link alterado, de outra pessoa ou de outro servidor é recusado', () => {
    const t = unsubscribeToken('user-123', SECRET);
    const [body, sig] = t.split('.');
    const outro = `${Buffer.from('user-999').toString('base64url')}.${sig}`;
    expect(verifyUnsubscribeToken(outro, SECRET)).toBeNull();
    expect(verifyUnsubscribeToken(`${body}.${sig.slice(0, -2)}xx`, SECRET)).toBeNull();
    expect(verifyUnsubscribeToken(t, 'outro-segredo-qualquer-com-16-ou-mais')).toBeNull();
  });

  it('lixo não quebra nada', () => {
    for (const bad of [undefined, null, 42, '', '.', 'a.b.c', 'sem-ponto', 'x'.repeat(500), {}]) {
      expect(verifyUnsubscribeToken(bad, SECRET)).toBeNull();
    }
  });

  it('a URL fica fora de /api e sem barra dupla', () => {
    const url = unsubscribeUrl('https://app.exemplo.com/', 'u1', SECRET);
    expect(url.startsWith(`https://app.exemplo.com${UNSUBSCRIBE_PATH}?t=`)).toBe(true);
    expect(UNSUBSCRIBE_PATH.startsWith('/api')).toBe(false);
  });

  it('a página de confirmação pede um clique (o GET sozinho não cancela)', () => {
    const html = unsubscribeConfirmPage('abc.def');
    expect(html).toContain('method="post"');
    expect(html).toContain(`${UNSUBSCRIBE_PATH}?t=abc.def`);
  });
});

describe('descadastro: e-mails e fila', () => {
  const settings = { updatedAt: '', officialSiteUrl: 'https://www.congelafit.com.br' } as AppSettings;

  it.each(['announcement', 'activation_day1', 'activation_day3', 'activation_day6'] as const)(
    '%s traz o link para sair da lista',
    (type) => {
      const link = unsubscribeUrl('https://app.exemplo.com', 'u1', SECRET);
      const mail = buildSimpleTemplateEmail({
        type,
        to: 'a@exemplo.com',
        name: 'Ana',
        loginUrl: 'https://app.exemplo.com',
        settings,
        unsubscribeUrl: link,
      });
      expect(mail.html).toContain(`href="${link}"`);
      expect(mail.html).not.toMatch(/\{\{/);
      expect(mail.html).not.toMatch(/responda este e-mail e a gente para/i);
    },
  );

  it('quem pediu para sair não entra em público nenhum nem nos lembretes', () => {
    const us = [user('a'), user('b', { emailOptOut: true })];
    expect(audienceMembers(us, 'active', new Set()).map((u) => u.id)).toEqual(['a']);
    const db = { emailQueue: [] } as unknown as Pick<Database, 'emailQueue'>;
    const r = enqueueActivation(db, { users: us, builtWeek: new Set(), now: NOON });
    expect(r.added).toBe(1);
    expect(db.emailQueue?.map((j) => j.userId)).toEqual(['a']);
    expect(wantsCampaigns(us[1])).toBe(false);
  });

  it('quem sai depois de entrar na fila é cancelado na hora do envio, sem gastar a cota', async () => {
    const u = user('a');
    const j: EmailJob = {
      id: 'j1',
      createdAt: NOON.toISOString(),
      userId: 'a',
      to: u.email,
      name: u.name,
      type: 'announcement',
      campaign: 'teste',
      status: 'pending',
      attempts: 0,
    };
    const db = {
      users: [{ ...u, emailOptOut: true }],
      settings: { updatedAt: '', emailQueue: { spread: false } },
      emailQueue: [j],
      emailSentByDay: {},
      emailLogs: [],
    } as unknown as Database;
    expect(staleReason(j, db.users[0], false)).toMatch(/pediu para não receber/);
    let sent = 0;
    const r = await runQueue(db, {
      now: NOON,
      provider: 'resend',
      builtWeek: new Set(),
      send: async () => (sent++, { status: 'sent' as const }),
      persist: () => undefined,
      sleep: async () => undefined,
    });
    expect(sent).toBe(0);
    expect(r.canceled).toBe(1);
    expect(db.emailSentByDay).toEqual({});
  });
});
