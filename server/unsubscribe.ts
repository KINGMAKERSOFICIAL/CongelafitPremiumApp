/**
 * Descadastro dos e-mails de aviso e de ativação: o link vai assinado (HMAC) no rodapé do e-mail,
 * então não precisa de login e ninguém consegue sair no lugar de outra pessoa sem o link.
 * Os e-mails de acesso e de senha (transacionais) não passam por aqui.
 */
import crypto from 'node:crypto';
import type { StoredUser } from './types.ts';

/** Caminho público (fora de /api, porque o "um clique" do e-mail manda formulário, não JSON). */
export const UNSUBSCRIBE_PATH = '/email/descadastrar';

const mac = (userId: string, secret: string) =>
  crypto.createHmac('sha256', secret).update(`unsubscribe:${userId}`).digest('base64url');

export function unsubscribeToken(userId: string, secret: string): string {
  return `${Buffer.from(userId, 'utf8').toString('base64url')}.${mac(userId, secret)}`;
}

/** Devolve o id da pessoa se o link é verdadeiro; null se foi alterado ou é de outro servidor. */
export function verifyUnsubscribeToken(token: unknown, secret: string): string | null {
  if (typeof token !== 'string' || token.length > 400) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  let userId: string;
  try {
    userId = Buffer.from(parts[0], 'base64url').toString('utf8');
  } catch {
    return null;
  }
  if (!userId) return null;
  const a = Buffer.from(parts[1]);
  const b = Buffer.from(mac(userId, secret));
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? userId : null;
}

export function unsubscribeUrl(baseUrl: string, userId: string, secret: string): string {
  const origin = baseUrl.replace(/\/+$/, '').replace(/#.*$/, '');
  return `${origin}${UNSUBSCRIBE_PATH}?t=${unsubscribeToken(userId, secret)}`;
}

/** Quem pediu para sair não entra mais em nenhuma fila de aviso ou lembrete. */
export const wantsCampaigns = (u: Pick<StoredUser, 'emailOptOut'>): boolean => !u.emailOptOut;

const PAGE = (title: string, body: string) => `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${title}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f3fafd;color:#111d24;font:16px/1.5 system-ui,sans-serif}
main{max-width:420px;margin:24px;padding:28px;background:#fff;border:1px solid #c9e1ee;border-radius:18px;text-align:center}
h1{margin:0 0 10px;font-size:22px}p{margin:0 0 18px;color:#3f505a}
button{font:700 16px system-ui,sans-serif;color:#fff;background:#42924b;border:0;border-radius:12px;padding:14px 26px;cursor:pointer}
a{color:#0a6f9e}</style></head><body><main>${body}</main></body></html>`;

export const unsubscribeConfirmPage = (token: string) =>
  PAGE(
    'Parar de receber e-mails',
    `<h1>Parar de receber estes e-mails?</h1>
<p>Você deixa de receber avisos e lembretes do CongelaFit Premium. O seu acesso ao app e os e-mails de senha continuam normais.</p>
<form method="post" action="${UNSUBSCRIBE_PATH}?t=${encodeURIComponent(token)}"><button type="submit">Sim, parar de receber</button></form>`,
  );

export const unsubscribeDonePage = () =>
  PAGE(
    'Pronto',
    `<h1>Pronto, você saiu da lista</h1>
<p>Não vamos mais mandar avisos nem lembretes. Seu acesso ao app continua o mesmo.</p>`,
  );

export const unsubscribeInvalidPage = () =>
  PAGE(
    'Link inválido',
    `<h1>Esse link não vale mais</h1>
<p>Abra o link do e-mail mais recente ou responda a ele que a gente tira você da lista.</p>`,
  );
