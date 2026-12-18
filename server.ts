import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import compression from 'compression';
import express from 'express';
import {
  clearSessionCookie,
  createAuthMiddleware,
  encryptSecret,
  generateInitialMemberPassword,
  generateReadablePassword,
  getSessionSecret,
  hashPassword,
  publicUser,
  setSessionCookie,
  signSession,
  verifyPassword,
  type AuthedRequest,
} from './server/auth.ts';
import { adminAiView, aiUsage, applyAiSettingsInput, isAiProvider, resolveAiSettings } from './server/ai.ts';
import { askAssistant, assistantStatus, testAiConnection } from './server/assistant.ts';
import { fetchKiwifyOAuthToken, fetchKiwifySalesPage, resolveKiwifyApiConfig } from './server/kiwifyApi.ts';
import {
  MANUAL_TYPES,
  QUEUE_AUDIENCES,
  audienceMembers,
  bumpSentToday,
  cancelJobs,
  enqueueActivation,
  enqueueJobs,
  pruneJobs,
  queueStats,
  resolveQueueSettings,
  runQueue,
  validateQueueSettingsInput,
  type QueueAudience,
} from './server/emailQueue.ts';
import {
  UNSUBSCRIBE_PATH,
  unsubscribeConfirmPage,
  unsubscribeDonePage,
  unsubscribeInvalidPage,
  unsubscribeUrl,
  verifyUnsubscribeToken,
} from './server/unsubscribe.ts';
import {
  EMAIL_TEMPLATE_META,
  getAllEmailTemplatesState,
  isEmailTemplateType,
  renderPreviewForType,
  resolveEmailConfig,
  sanitizeEmailHtml,
  sendCredentialsEmail,
  sendReactivatedEmail,
  sendSimpleTemplateEmail,
  sendSuspendedEmail,
  sendTestEmail,
} from './server/mailer.ts';
import {
  applyCorsPolicy,
  applySecurityHeaders,
  createBlockExtractorAndProbeMiddleware,
  createLoginBruteForceGuard,
  createRateLimiter,
  extractSafeOriginParts,
  requireJsonMutationMiddleware,
} from './server/security.ts';
import {
  DATA_DIR,
  UPLOADS_DIR,
  deleteUploadedFileIfLocal,
  getStorageStatus,
  loadDb,
  saveDb,
  saveUploadedImage,
  touchDailyMetric,
} from './server/storage.ts';
import { buildCustomRecipe, nextCustomN, toCatalogRecipe } from './server/customRecipes.ts';
import type {
  AffiliateProduct,
  Database,
  EmailProviderMode,
  MemberStatus,
  StoredCustomRecipe,
  StoredUser,
} from './server/types.ts';
import { ALLOWED_ACTIVITY_TYPES, getUserDb, type UserActivityType } from './server/userDb.ts';

const PORT = Number(process.env.PORT || 3000);
const isProd = process.env.NODE_ENV === 'production';

function isValidHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function detectHostedOrigins(req: express.Request): { requestOrigin: string; publicOrigin: string } {
  const db = loadDb();
  const { requestOrigin, publicOrigin } = extractSafeOriginParts(req, [
    db.settings.appBaseUrl,
    db.settings.officialSiteUrl,
  ]);
  return { requestOrigin, publicOrigin };
}

function normalizeEmail(email: unknown): string {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

function cleanText(value: unknown, max = 300): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function resolveLoginUrl(settingsBaseUrl: string | undefined, fallbackOrigin?: string): string {
  const rawBase = (settingsBaseUrl || fallbackOrigin || 'https://www.congelafit.com.br')
    .trim()
    .replace(/\/+$/, '');
  const normalized = rawBase.includes('://ais-dev-')
    ? rawBase.replace('://ais-dev-', '://ais-pre-')
    : rawBase;
  return isValidHttpUrl(normalized) ? normalized : 'https://www.congelafit.com.br';
}

type EmailLogEntry = import('./server/types.ts').EmailLog;

/** Só guarda o registro no histórico (a fila de disparos conta a cota por conta própria). */
function pushEmailLog(db: ReturnType<typeof loadDb>, log: EmailLogEntry) {
  db.emailLogs = [log, ...db.emailLogs].slice(0, 150);
}

/** Guarda o registro e, se o e-mail saiu de verdade, desconta da cota diária da fila de disparos. */
function appendEmailLog(db: ReturnType<typeof loadDb>, log: EmailLogEntry) {
  pushEmailLog(db, log);
  if (log.status === 'sent') bumpSentToday(db, new Date(log.sentAt));
}

async function provisionMemberAccess(opts: {
  user: StoredUser;
  secret: string;
  loginUrl: string;
  isReset?: boolean;
  sendWelcomeEvenIfPasswordExists?: boolean;
}): Promise<{
  generatedPassword?: string;
  emailStatus?: 'sent' | 'failed' | 'outbox';
  emailProvider?: 'smtp' | 'resend' | 'outbox';
  emailError?: string;
}> {
  const db = loadDb();
  const shouldGenerate = opts.isReset || opts.user.needsPasswordSetup || !opts.user.passwordHash;
  let generatedPassword: string | undefined;

  if (shouldGenerate) {
    generatedPassword = opts.isReset
      ? generateReadablePassword(10)
      : generateInitialMemberPassword(opts.user.name, opts.user.email);
    const { hash, salt } = hashPassword(generatedPassword);
    opts.user.passwordHash = hash;
    opts.user.passwordSalt = salt;
    opts.user.needsPasswordSetup = false;
    opts.user.mustChangePassword = true;
    opts.user.updatedAt = new Date().toISOString();
    saveDb(db);
  }

  if (generatedPassword) {
    const res = await sendCredentialsEmail({
      settings: db.settings,
      secret: opts.secret,
      to: opts.user.email,
      name: opts.user.name,
      password: generatedPassword,
      loginUrl: opts.loginUrl,
      productName: opts.user.kiwifyProduct,
      isReset: opts.isReset,
    });
    opts.user.accessEmailSentAt = res.log.sentAt;
    opts.user.accessEmailStatus = res.status;
    opts.user.accessEmailError = res.error;
    appendEmailLog(db, res.log);
    saveDb(db);
    return {
      generatedPassword,
      emailStatus: res.status,
      emailProvider: res.provider,
      emailError: res.error,
    };
  }

  if (opts.sendWelcomeEvenIfPasswordExists) {
    const res = await sendReactivatedEmail({
      settings: db.settings,
      secret: opts.secret,
      to: opts.user.email,
      name: opts.user.name,
      loginUrl: opts.loginUrl,
    });
    opts.user.accessEmailSentAt = res.log.sentAt;
    opts.user.accessEmailStatus = res.status;
    opts.user.accessEmailError = res.error;
    appendEmailLog(db, res.log);
    saveDb(db);
    return {
      emailStatus: res.status,
      emailProvider: res.provider,
      emailError: res.error,
    };
  }

  return {};
}

function suspensionReasonFor(status: MemberStatus, eventType: string): string {
  if (status === 'pending') return 'Pagamento na Kiwify aguardando confirmação.';
  if (status === 'refunded') return 'Compra reembolsada ou contestada (chargeback) na Kiwify.';
  if (status === 'canceled') return 'Assinatura cancelada ou expirada na Kiwify.';
  if (status === 'suspended') {
    if (eventType.includes('late') || eventType.includes('atrasada') || eventType.includes('overdue')) {
      return 'Assinatura em atraso na Kiwify. Regularize o pagamento para reativar.';
    }
    return 'Pagamento não aprovado ou expirado na Kiwify.';
  }
  return '';
}

async function processKiwifyEvent(
  rawPayload: Record<string, unknown>,
  accepted: boolean,
  detailReason: string,
  opts: { secret: string; fallbackOrigin?: string },
): Promise<{
  ok: boolean;
  statusCode: number;
  message: string;
  generatedPassword?: string;
  emailStatus?: 'sent' | 'failed' | 'outbox';
  emailProvider?: 'smtp' | 'resend' | 'outbox';
}> {
  const db = loadDb();
  const now = new Date().toISOString();
  const payload =
    rawPayload.data && typeof rawPayload.data === 'object' && !Array.isArray(rawPayload.data)
      ? ({ ...rawPayload, ...(rawPayload.data as Record<string, unknown>) } as Record<string, unknown>)
      : rawPayload;

  const customer = (payload.Customer ?? payload.customer ?? {}) as Record<string, unknown>;
  const product = (payload.Product ?? payload.product ?? {}) as Record<string, unknown>;
  const subscription = (payload.Subscription ?? payload.subscription ?? {}) as Record<string, unknown>;

  const email = normalizeEmail(customer.email ?? payload.email);
  const name =
    cleanText(customer.full_name ?? customer.first_name ?? customer.name ?? payload.name, 120) ||
    'Membro Kiwify';
  const orderId = cleanText(payload.order_id ?? payload.order_ref ?? '', 80);
  const productName = cleanText(product.product_name ?? payload.product_name ?? 'CongelaFit', 120);
  const rawStatus = cleanText(payload.order_status ?? subscription.status ?? '', 40).toLowerCase();
  const subStatus = cleanText(subscription.status ?? '', 40).toLowerCase();
  const eventType = cleanText(
    payload.webhook_event_type ?? payload.event ?? rawStatus ?? 'webhook',
    60,
  ).toLowerCase();
  const subscriptionId = cleanText(subscription.id ?? payload.subscription_id ?? '', 80);
  const nextPaymentAt = cleanText(subscription.next_payment ?? '', 60);

  const logEntry = {
    id: crypto.randomUUID(),
    receivedAt: now,
    event: eventType || 'unknown',
    orderId: orderId || '—',
    email: email || '—',
    status: rawStatus || '—',
    accepted,
    detail: detailReason,
  };

  if (!accepted) {
    db.webhookLogs = [logEntry, ...db.webhookLogs].slice(0, 100);
    saveDb(db);
    return { ok: false, statusCode: 401, message: detailReason };
  }

  if (!email || !email.includes('@')) {
    logEntry.accepted = false;
    logEntry.detail = 'Payload sem e-mail de cliente válido.';
    db.webhookLogs = [logEntry, ...db.webhookLogs].slice(0, 100);
    saveDb(db);
    return { ok: false, statusCode: 400, message: logEntry.detail };
  }

  let targetStatus: MemberStatus | null = null;
  if (
    [
      'order_approved',
      'order_paid',
      'subscription_renewed',
      'compra_aprovada',
      'assinatura_renovada',
    ].includes(eventType) ||
    ['paid', 'approved', 'completed', 'active'].includes(rawStatus)
  ) {
    targetStatus = 'active';
  } else if (
    ['order_refunded', 'order_chargedback', 'compra_reembolsada', 'chargeback'].includes(eventType) ||
    ['refunded', 'chargedback'].includes(rawStatus)
  ) {
    targetStatus = 'refunded';
  } else if (
    [
      'subscription_late',
      'assinatura_atrasada',
      'subscription_overdue',
      'order_rejected',
      'order_refused',
      'compra_recusada',
      'pix_expired',
      'pix_expirado',
      'billet_expired',
      'boleto_expirado',
    ].includes(eventType) ||
    ['refused', 'late', 'overdue', 'unpaid'].includes(rawStatus) ||
    ['late', 'overdue', 'past_due'].includes(subStatus)
  ) {
    targetStatus = 'suspended';
  } else if (
    ['subscription_canceled', 'subscription_expired', 'assinatura_cancelada', 'assinatura_expirada'].includes(
      eventType,
    ) ||
    ['canceled', 'cancelled', 'expired'].includes(rawStatus) ||
    ['canceled', 'cancelled', 'expired'].includes(subStatus)
  ) {
    targetStatus = 'canceled';
  } else if (
    [
      'waiting_payment',
      'boleto_gerado',
      'pix_gerado',
      'pix_created',
      'billet_created',
      'order_pending',
    ].includes(eventType) ||
    rawStatus === 'waiting_payment'
  ) {
    targetStatus = 'pending';
  }

  const loginUrl = resolveLoginUrl(db.settings.appBaseUrl, opts.fallbackOrigin);
  const existing = db.users.find((u) => u.email === email);
  let targetUser: StoredUser | null = existing ?? null;
  let wasNonActive = false;

  if (existing) {
    wasNonActive = existing.status !== 'active';
    if (existing.role !== 'admin' && targetStatus) {
      existing.status = targetStatus;
      existing.suspendedReason =
        targetStatus === 'active' ? '' : suspensionReasonFor(targetStatus, eventType);
    }
    if (name && (!existing.name || existing.name === 'Membro Kiwify')) existing.name = name;
    if (orderId) existing.kiwifyOrderId = orderId;
    if (productName) existing.kiwifyProduct = productName;
    if (subscriptionId) existing.kiwifySubscriptionId = subscriptionId;
    if (nextPaymentAt) existing.nextPaymentAt = nextPaymentAt;
    existing.updatedAt = now;
    targetUser = existing;
    logEntry.detail = `Membro atualizado (${existing.status}).`;
  } else if (targetStatus) {
    const newUser: StoredUser = {
      id: `usr-${crypto.randomBytes(6).toString('hex')}`,
      email,
      name,
      passwordHash: '',
      passwordSalt: '',
      role: 'member',
      status: targetStatus,
      needsPasswordSetup: true,
      mustChangePassword: false,
      kiwifyOrderId: orderId || undefined,
      kiwifySubscriptionId: subscriptionId || undefined,
      kiwifyProduct: productName || undefined,
      nextPaymentAt: nextPaymentAt || undefined,
      suspendedReason: targetStatus === 'active' ? '' : suspensionReasonFor(targetStatus, eventType),
      loginCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    db.users.push(newUser);
    targetUser = newUser;
    logEntry.detail = `Novo membro registrado (${targetStatus}).`;
  } else {
    logEntry.detail = `Evento registrado sem alteração de status (${eventType}).`;
  }

  db.webhookLogs = [logEntry, ...db.webhookLogs].slice(0, 100);
  saveDb(db);

  let provisionResult: Awaited<ReturnType<typeof provisionMemberAccess>> = {};
  if (targetUser && targetUser.role !== 'admin') {
    if (targetStatus === 'active') {
      provisionResult = await provisionMemberAccess({
        user: targetUser,
        secret: opts.secret,
        loginUrl,
        sendWelcomeEvenIfPasswordExists: wasNonActive,
      });
      if (provisionResult.generatedPassword) {
        logEntry.detail = `Acesso gerado e e-mail (${provisionResult.emailStatus ?? 'ok'}) para ${targetUser.email}.`;
        saveDb(db);
      }
    } else if (
      (targetStatus === 'suspended' || targetStatus === 'canceled') &&
      !wasNonActive &&
      db.settings.sendSuspensionEmail !== false
    ) {
      const suspRes = await sendSuspendedEmail({
        settings: db.settings,
        secret: opts.secret,
        to: targetUser.email,
        name: targetUser.name,
        reason: targetUser.suspendedReason || 'Pagamento não identificado na Kiwify.',
        checkoutUrl:
          db.settings.kiwifyCheckoutUrl || db.settings.officialSiteUrl || 'https://www.congelafit.com.br',
      });
      appendEmailLog(db, suspRes.log);
      saveDb(db);
    }
  }

  return {
    ok: true,
    statusCode: 200,
    message: logEntry.detail,
    generatedPassword: provisionResult.generatedPassword,
    emailStatus: provisionResult.emailStatus,
    emailProvider: provisionResult.emailProvider,
  };
}

async function startServer() {
  loadDb();
  const secret = getSessionSecret(DATA_DIR);
  const userDb = getUserDb(DATA_DIR, secret);
  const { attachUser, requireAuth, requireAdmin } = createAuthMiddleware(() => loadDb(), secret);
  const catalogJson = fs.readFileSync(path.resolve(process.cwd(), 'src/data/recipes.json'), 'utf8');
  const catalogParsed = JSON.parse(catalogJson) as { cats: { id: string }[]; recipes: { id: string }[] };
  const bookCatIds = new Set(catalogParsed.cats.map((c) => c.id));
  const bookRecipeIds = new Set(catalogParsed.recipes.map((r) => r.id));

  /** Catálogo do livro + as marmitas visíveis cadastradas no Admin (com a foto, se tiver). */
  const catalogWithCustom = () => {
    const db = loadDb();
    const extra = (db.customRecipes ?? [])
      .filter((r) => !r.hidden)
      .map((r) => toCatalogRecipe(r, Boolean(db.recipeImages[r.id])));
    return extra.length ? { ...catalogParsed, recipes: [...catalogParsed.recipes, ...extra] } : catalogParsed;
  };
  const customView = (r: StoredCustomRecipe, db: Database) => ({
    ...r,
    imageUrl: db.recipeImages[r.id]?.url ?? '',
  });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(applySecurityHeaders);
  // Comprime JS, CSS e JSON (o catálogo de receitas tem ~540 KB): o app abre bem mais rápido no 4G.
  app.use(compression());
  app.use(createBlockExtractorAndProbeMiddleware((ev) => userDb.recordSecurityEvent(ev)));

  app.get('/robots.txt', (_req, res) => {
    res.type('text/plain').send('User-agent: *\nDisallow: /api/\nDisallow: /uploads/\nDisallow: /\n');
  });

  // Mantém rawBody para validação de assinatura HMAC-SHA1 da Kiwify
  app.use(
    express.json({
      limit: '8mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));

  app.use(
    '/uploads',
    express.static(UPLOADS_DIR, {
      maxAge: '7d',
      setHeaders: (res) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; sandbox");
      },
    }),
  );

  app.use(
    '/api',
    applyCorsPolicy(() => {
      const db = loadDb();
      return [db.settings.officialSiteUrl, db.settings.appBaseUrl, process.env.APP_URL, process.env.SITE_URL];
    }),
  );
  app.use('/api', requireJsonMutationMiddleware);
  app.use('/api', attachUser);

  const loginGuard = createLoginBruteForceGuard((ev) => userDb.recordSecurityEvent(ev));

  const authLimiter = createRateLimiter({
    windowMs: 10 * 60_000,
    max: 15,
    message: 'Muitas tentativas de acesso. Aguarde alguns minutos antes de tentar novamente.',
  });
  const passwordLimiter = createRateLimiter({
    windowMs: 15 * 60_000,
    max: 8,
    message: 'Muitas tentativas de alteração de senha. Aguarde alguns minutos.',
  });
  const webhookLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 120,
    message: 'Limite temporário de chamadas de webhook excedido.',
  });
  const userSyncLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 60,
    message: 'Muitas sincronizações seguidas. Aguarde alguns segundos.',
  });
  const assistantLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 8,
    message: 'Muitas perguntas seguidas. Aguarde um instante.',
  });
  const aiAdminLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 10,
    message: 'Muitos testes seguidos. Aguarde um instante.',
  });
  const analyticsLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 150,
    message: 'Limite temporário de registros excedido.',
  });
  const catalogLimiter = createRateLimiter({
    windowMs: 10 * 60_000,
    max: 20,
    message: 'Limite de carregamento do catálogo excedido. Aguarde alguns instantes.',
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // ───────── Autenticação e Área de Membros ─────────
  app.get('/api/auth/me', (req: AuthedRequest, res) => {
    const db = loadDb();
    let authNotice = '';
    if (!req.user && req.inactiveUser) {
      clearSessionCookie(req, res);
      authNotice =
        req.inactiveUser.suspendedReason ||
        'Seu acesso foi suspenso ou cancelado na Kiwify. Regularize o pagamento para continuar usando o app.';
    }
    res.json({
      user: req.user ? publicUser(req.user) : null,
      authNotice,
      config: {
        officialSiteUrl: db.settings.officialSiteUrl || 'https://www.congelafit.com.br',
        kiwifyCheckoutUrl: db.settings.kiwifyCheckoutUrl,
        kiwifyAffiliateInviteUrl: db.settings.kiwifyAffiliateInviteUrl,
      },
    });
  });

  app.post('/api/auth/login', authLimiter, (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!email || !password) {
      res.status(400).json({ error: 'Informe e-mail e senha.' });
      return;
    }

    const lock = loginGuard.checkLocked(req, email);
    if (lock.locked) {
      res.setHeader('Retry-After', String(lock.retryAfterSec));
      res.status(429).json({
        error:
          'Muitas tentativas incorretas para este acesso. Aguarde alguns minutos antes de tentar novamente.',
      });
      return;
    }

    const db = loadDb();
    const user = db.users.find((u) => u.email === email);
    if (!user) {
      loginGuard.recordFailure(req, email);
      res.status(401).json({ error: 'E-mail não encontrado na área de membros.' });
      return;
    }
    if (user.status === 'pending') {
      res.status(403).json({
        error:
          'Seu pagamento na Kiwify ainda está aguardando confirmação. Assim que compensar, enviaremos sua senha por e-mail.',
      });
      return;
    }
    if (user.status === 'suspended') {
      res.status(403).json({
        error:
          user.suspendedReason ||
          'Seu acesso foi suspenso por falta de pagamento na Kiwify. Regularize a cobrança para liberar novamente.',
      });
      return;
    }
    if (user.status !== 'active') {
      res.status(403).json({
        error: user.suspendedReason || 'Seu acesso pela Kiwify está cancelado ou reembolsado.',
      });
      return;
    }
    if (user.needsPasswordSetup || !user.passwordHash) {
      res.status(409).json({
        code: 'NEEDS_PASSWORD_SETUP',
        error:
          'Compra confirmada! Como você ainda não tem senha definida, crie uma agora na aba "Primeiro acesso".',
      });
      return;
    }
    if (!verifyPassword(password, user.passwordHash, user.passwordSalt)) {
      loginGuard.recordFailure(req, email);
      res.status(401).json({ error: 'E-mail ou senha incorretos.' });
      return;
    }

    loginGuard.clearFailures(req, email);
    const now = new Date().toISOString();
    user.lastLoginAt = now;
    user.loginCount = (user.loginCount ?? 0) + 1;
    user.updatedAt = now;
    db.analytics.totalLogins += 1;
    touchDailyMetric(db, 'logins');
    saveDb(db);
    userDb.recordUserActivity({
      userId: user.id,
      eventType: 'login',
      userAgent: req.get('user-agent'),
    });

    const token = signSession(user.id, secret, user.passwordHash.slice(0, 12));
    setSessionCookie(req, res, token);
    res.json({ token, user: publicUser(user) });
  });

  app.post('/api/auth/first-access', authLimiter, (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const name = cleanText(req.body?.name, 120);

    if (!email || !email.includes('@')) {
      res.status(400).json({ error: 'Informe o e-mail usado na compra da Kiwify.' });
      return;
    }
    if (password.length < 6) {
      res.status(400).json({ error: 'A senha precisa ter pelo menos 6 caracteres.' });
      return;
    }

    const db = loadDb();
    const user = db.users.find((u) => u.email === email);
    if (!user) {
      res.status(404).json({
        error:
          'Nenhuma compra aprovada encontrada para este e-mail. Verifique se digitou o mesmo e-mail da Kiwify.',
      });
      return;
    }
    if (user.status !== 'active') {
      res.status(403).json({ error: 'Este acesso não está ativo na Kiwify no momento.' });
      return;
    }
    if (!user.needsPasswordSetup && user.passwordHash) {
      res.status(409).json({ error: 'Este e-mail já possui senha cadastrada. Faça login na aba "Entrar".' });
      return;
    }

    const { hash, salt } = hashPassword(password);
    const now = new Date().toISOString();
    user.passwordHash = hash;
    user.passwordSalt = salt;
    if (name) user.name = name;
    user.needsPasswordSetup = false;
    user.lastLoginAt = now;
    user.loginCount = (user.loginCount ?? 0) + 1;
    user.updatedAt = now;
    db.analytics.totalLogins += 1;
    touchDailyMetric(db, 'logins');
    saveDb(db);
    userDb.recordUserActivity({
      userId: user.id,
      eventType: 'login',
      targetLabel: 'Primeiro acesso',
      userAgent: req.get('user-agent'),
    });

    const token = signSession(user.id, secret, user.passwordHash.slice(0, 12));
    setSessionCookie(req, res, token);
    res.json({ token, user: publicUser(user) });
  });

  const forgotCooldown = new Map<string, number>();
  app.post('/api/auth/forgot-password', async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    if (!email || !email.includes('@')) {
      res.status(400).json({ error: 'Informe um e-mail válido.' });
      return;
    }
    const last = forgotCooldown.get(email) ?? 0;
    if (Date.now() - last < 60_000) {
      res.status(429).json({ error: 'Aguarde 1 minuto antes de solicitar outro envio para este e-mail.' });
      return;
    }
    forgotCooldown.set(email, Date.now());

    const db = loadDb();
    const emailCfg = resolveEmailConfig(db.settings, secret);
    const user = db.users.find((u) => u.email === email);
    const origins = detectHostedOrigins(req);
    const loginUrl = resolveLoginUrl(db.settings.appBaseUrl, origins.publicOrigin);

    if (user && user.role === 'member' && user.status === 'active' && emailCfg.provider !== 'outbox') {
      await provisionMemberAccess({
        user,
        secret,
        loginUrl,
        isReset: true,
      });
    }

    res.json({
      ok: true,
      emailConfigured: emailCfg.provider !== 'outbox',
      message:
        emailCfg.provider !== 'outbox'
          ? 'Se o seu e-mail estiver ativo na plataforma, enviamos uma nova senha temporária para sua caixa de entrada.'
          : 'O envio automático de e-mail ainda não foi ativado pelo administrador. Solicite uma nova senha ao suporte.',
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.post('/api/auth/password', passwordLimiter, requireAuth, (req: AuthedRequest, res) => {
    const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
    if (newPassword.length < 6) {
      res.status(400).json({ error: 'A nova senha deve ter pelo menos 6 caracteres.' });
      return;
    }
    const db = loadDb();
    const user = db.users.find((u) => u.id === req.user!.id);
    if (!user) {
      res.status(404).json({ error: 'Usuário não encontrado.' });
      return;
    }
    if (!verifyPassword(currentPassword, user.passwordHash, user.passwordSalt)) {
      res.status(401).json({ error: 'Senha atual incorreta.' });
      return;
    }
    const { hash, salt } = hashPassword(newPassword);
    user.passwordHash = hash;
    user.passwordSalt = salt;
    user.mustChangePassword = false;
    user.needsPasswordSetup = false;
    user.updatedAt = new Date().toISOString();
    saveDb(db);
    const rotatedToken = signSession(user.id, secret, user.passwordHash.slice(0, 12));
    setSessionCookie(req, res, rotatedToken);
    res.json({ ok: true, token: rotatedToken });
  });

  app.post('/api/auth/affiliate-link', requireAuth, (req: AuthedRequest, res) => {
    const affiliateLink = cleanText(req.body?.affiliateLink, 500);
    if (affiliateLink && !isValidHttpUrl(affiliateLink)) {
      res.status(400).json({ error: 'Informe um link válido começando com https:// ou http://.' });
      return;
    }
    const db = loadDb();
    const user = db.users.find((u) => u.id === req.user!.id);
    if (!user) {
      res.status(404).json({ error: 'Usuário não encontrado.' });
      return;
    }
    user.affiliateLink = affiliateLink;
    user.updatedAt = new Date().toISOString();
    saveDb(db);
    res.json({ user: publicUser(user) });
  });

  // ───────── Webhook da Kiwify (público para chamadas server-to-server da Kiwify) ─────────
  const handleKiwifyWebhookProbe = (req: express.Request, res: express.Response) => {
    const db = loadDb();
    const origins = detectHostedOrigins(req);
    res.json({
      ok: true,
      service: 'CongelaFit Kiwify Webhook',
      platform: 'https://kiwify.com.br/',
      site: db.settings.officialSiteUrl || 'https://www.congelafit.com.br',
      hostedOrigin: origins.publicOrigin,
      endpoint: '/api/webhooks/kiwify',
    });
  };

  const handleKiwifyWebhook = async (req: express.Request, res: express.Response) => {
    const db = loadDb();
    const expectedToken = db.settings.kiwifyWebhookToken;
    const rawBody =
      (req as express.Request & { rawBody?: Buffer }).rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}));
    const sigQuery =
      (typeof req.query.signature === 'string' ? req.query.signature.trim() : '') ||
      (typeof req.headers['x-kiwify-signature'] === 'string' ? req.headers['x-kiwify-signature'].trim() : '');
    const tokenParam =
      (typeof req.params.token === 'string' ? req.params.token.trim() : '') ||
      (typeof req.query.token === 'string' ? req.query.token.trim() : '') ||
      (typeof req.headers['x-kiwify-token'] === 'string' ? req.headers['x-kiwify-token'].trim() : '') ||
      (typeof req.headers['x-webhook-token'] === 'string' ? req.headers['x-webhook-token'].trim() : '') ||
      (typeof req.body?.token === 'string' ? req.body.token.trim() : '');

    const timingMatches = (provided: string, expected: string) => {
      if (!provided || !expected) return false;
      const a = Buffer.from(provided);
      const b = Buffer.from(expected);
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    };

    const tokenMatches = timingMatches(tokenParam, expectedToken);
    const hmacMatches = sigQuery
      ? timingMatches(sigQuery, crypto.createHmac('sha1', expectedToken).update(rawBody).digest('hex')) ||
        timingMatches(
          sigQuery,
          crypto
            .createHmac('sha1', expectedToken)
            .update(JSON.stringify(req.body ?? {}))
            .digest('hex'),
        )
      : false;

    const authorized = tokenMatches || hmacMatches;
    let reason = 'Token/assinatura da Kiwify válido.';
    if (!authorized) {
      if (sigQuery && !hmacMatches) reason = 'Assinatura HMAC da Kiwify inválida.';
      else if (tokenParam && !tokenMatches) reason = 'Token do webhook da Kiwify inválido.';
      else reason = 'Token ou assinatura do webhook ausente.';
    }

    const origins = detectHostedOrigins(req);
    const payload = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const result = await processKiwifyEvent(payload, authorized, reason, {
      secret,
      fallbackOrigin: origins.publicOrigin,
    });
    res.status(result.statusCode).json({ ok: result.ok, message: result.message });
  };

  app.get('/api/webhooks/kiwify', handleKiwifyWebhookProbe);
  app.get('/api/webhooks/kiwify/:token', handleKiwifyWebhookProbe);
  app.post('/api/webhooks/kiwify', webhookLimiter, handleKiwifyWebhook);
  app.post('/api/webhooks/kiwify/:token', webhookLimiter, handleKiwifyWebhook);

  // ───────── Dados protegidos para membros logados ─────────
  app.get('/api/catalog', catalogLimiter, requireAuth, (_req, res) => {
    res.json(catalogWithCustom());
  });

  app.get('/api/recipe-images', requireAuth, (_req, res) => {
    const db = loadDb();
    const map: Record<string, string> = {};
    for (const [id, info] of Object.entries(db.recipeImages)) {
      map[id] = info.url;
    }
    res.json({ images: map, details: db.recipeImages });
  });

  app.get('/api/products', requireAuth, (_req, res) => {
    const db = loadDb();
    res.json({ products: db.affiliateProducts.filter((p) => p.active) });
  });

  // ───────── Banco de Dados Criptografado do Usuário (Freezer, Planner, Compras, Favoritas) ─────────
  app.get('/api/user/data', userSyncLimiter, requireAuth, (req: AuthedRequest, res) => {
    const state = userDb.getUserAppState(req.user!.id);
    res.json({
      entries: state.entries,
      summary: state.summary,
      version: state.version,
      updatedAt: state.updatedAt,
    });
  });

  app.put('/api/user/data', userSyncLimiter, requireAuth, (req: AuthedRequest, res) => {
    const saved = userDb.saveUserAppState(req.user!.id, req.body?.entries);
    if (!saved.ok) {
      res.status(400).json({ error: saved.error });
      return;
    }
    res.json({
      ok: true,
      summary: saved.state.summary,
      version: saved.state.version,
      updatedAt: saved.state.updatedAt,
    });
  });

  app.post('/api/analytics/event', analyticsLimiter, requireAuth, (req: AuthedRequest, res) => {
    const type = cleanText(req.body?.type, 40) as UserActivityType;
    const id = cleanText(req.body?.id, 120);
    const label = cleanText(req.body?.label, 180);

    if (!ALLOWED_ACTIVITY_TYPES.has(type)) {
      res.status(400).json({ error: 'Tipo de evento inválido.' });
      return;
    }

    const db = loadDb();
    if (type === 'recipe_view' && id) {
      db.analytics.recipeViews[id] = (db.analytics.recipeViews[id] ?? 0) + 1;
      touchDailyMetric(db, 'recipeViews');
      saveDb(db);
    } else if (type === 'product_click' && id) {
      const prod = db.affiliateProducts.find((p) => p.id === id);
      if (prod) prod.clicks = (prod.clicks ?? 0) + 1;
      touchDailyMetric(db, 'productClicks');
      saveDb(db);
    } else if (type === 'referral_share' || type === 'shopping_share') {
      db.analytics.whatsappReferralShares += 1;
      touchDailyMetric(db, 'referralShares');
      saveDb(db);
    }

    userDb.recordUserActivity({
      userId: req.user!.id,
      eventType: type,
      targetId: id,
      targetLabel: label,
      userAgent: req.get('user-agent'),
    });

    res.json({ ok: true });
  });

  // ───────── Rotas exclusivas do ADMIN ─────────
  app.get('/api/admin/analytics', requireAdmin, (_req, res) => {
    const db = loadDb();
    const members = db.users.filter((u) => u.role !== 'admin');
    const topRecipes = Object.entries(db.analytics.recipeViews)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([id, views]) => ({ id, views }));
    const totalRecipeViews = Object.values(db.analytics.recipeViews).reduce((s, n) => s + n, 0);
    const totalProductClicks = db.affiliateProducts.reduce((s, p) => s + (p.clicks ?? 0), 0);
    const daily = Object.entries(db.analytics.daily)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-14)
      .map(([date, m]) => ({ date, ...m }));

    const detailed = userDb.getDetailedUserAnalytics(db.users);

    res.json({
      summary: {
        totalMembers: members.length,
        activeMembers: members.filter((m) => m.status === 'active').length,
        pendingMembers: members.filter((m) => m.status === 'pending').length,
        inactiveMembers: members.filter(
          (m) => m.status === 'suspended' || m.status === 'refunded' || m.status === 'canceled',
        ).length,
        totalLogins: db.analytics.totalLogins,
        totalRecipeViews,
        totalProductClicks,
        whatsappReferralShares: db.analytics.whatsappReferralShares,
        customRecipeImages: Object.keys(db.recipeImages).length,
        activeProducts: db.affiliateProducts.filter((p) => p.active).length,
        ...detailed.summaryAdditions,
      },
      topRecipes,
      products: db.affiliateProducts
        .slice()
        .sort((a, b) => (b.clicks ?? 0) - (a.clicks ?? 0))
        .map((p) => ({
          id: p.id,
          title: p.title,
          category: p.category,
          clicks: p.clicks ?? 0,
          active: p.active,
        })),
      daily,
      featureAdoption: detailed.featureAdoption,
      activation: detailed.activation,
      topActions: detailed.topActions,
      userInsights: detailed.userInsights,
      securityStats: detailed.securityStats,
    });
  });

  app.get('/api/admin/analytics/users/:id', requireAdmin, (req, res) => {
    const db = loadDb();
    const target = db.users.find((u) => u.id === req.params.id);
    if (!target) {
      res.status(404).json({ error: 'Usuário não encontrado.' });
      return;
    }
    res.json(userDb.getSingleUserActivityDetail(target));
  });

  app.get('/api/admin/kiwify', requireAdmin, (req, res) => {
    const db = loadDb();
    const hosting = detectHostedOrigins(req);
    const emailCfg = resolveEmailConfig(db.settings, secret);
    const apiCfg = resolveKiwifyApiConfig(db.settings, secret);
    res.json({
      settings: {
        officialSiteUrl: db.settings.officialSiteUrl || 'https://www.congelafit.com.br',
        appBaseUrl: db.settings.appBaseUrl ?? '',
        kiwifyWebhookToken: db.settings.kiwifyWebhookToken,
        kiwifyCheckoutUrl: db.settings.kiwifyCheckoutUrl,
        kiwifyAffiliateInviteUrl: db.settings.kiwifyAffiliateInviteUrl,
        kiwifyClientId: db.settings.kiwifyClientId ?? '',
        kiwifyAccountId: db.settings.kiwifyAccountId ?? '',
        kiwifyProductId: db.settings.kiwifyProductId ?? '',
        kiwifyLastSyncAt: db.settings.kiwifyLastSyncAt ?? null,
        hasKiwifyClientSecret: Boolean(db.settings.kiwifyClientSecretEnc || process.env.KIWIFY_CLIENT_SECRET),
        emailProvider: db.settings.emailProvider ?? 'auto',
        smtpHost: db.settings.smtpHost ?? '',
        smtpPort: db.settings.smtpPort ?? 587,
        smtpSecure: Boolean(db.settings.smtpSecure),
        smtpUser: db.settings.smtpUser ?? '',
        hasSmtpPass: Boolean(db.settings.smtpPassEnc || process.env.SMTP_PASS),
        hasResendKey: Boolean(db.settings.resendApiKeyEnc || process.env.RESEND_API_KEY),
        emailFromName: db.settings.emailFromName ?? 'CongelaFit',
        emailFromAddress: db.settings.emailFromAddress ?? '',
        sendSuspensionEmail: db.settings.sendSuspensionEmail !== false,
        activeEmailProvider: emailCfg.provider,
        envEmailConfigured: emailCfg.envConfigured,
        envKiwifyApiConfigured: apiCfg.envConfigured,
        kiwifyApiConfigured: apiCfg.configured,
        updatedAt: db.settings.updatedAt,
      },
      webhookLogs: db.webhookLogs,
      emailLogs: db.emailLogs,
      hosting: {
        ...hosting,
        defaultSiteUrl: 'https://www.congelafit.com.br',
        kiwifySiteUrl: 'https://kiwify.com.br/',
        ...getStorageStatus(),
      },
    });
  });

  app.put('/api/admin/kiwify', requireAdmin, (req, res) => {
    const db = loadDb();
    const rawSection = typeof req.body?.section === 'string' ? req.body.section : 'all';
    const section: 'webhook' | 'api' | 'email' | 'all' =
      rawSection === 'webhook' || rawSection === 'api' || rawSection === 'email' ? rawSection : 'all';

    if (section === 'webhook' || section === 'all') {
      const officialSiteUrl = cleanText(req.body?.officialSiteUrl, 300).replace(/\/+$/, '');
      const appBaseUrl = cleanText(req.body?.appBaseUrl, 300).replace(/\/+$/, '');
      const token = cleanText(req.body?.kiwifyWebhookToken, 120);
      const checkoutUrl = cleanText(req.body?.kiwifyCheckoutUrl, 500);
      const affiliateInviteUrl = cleanText(req.body?.kiwifyAffiliateInviteUrl, 500);

      if (officialSiteUrl && !isValidHttpUrl(officialSiteUrl)) {
        res.status(400).json({ error: 'Domínio oficial inválido (use https://...).' });
        return;
      }
      if (appBaseUrl && !isValidHttpUrl(appBaseUrl)) {
        res.status(400).json({ error: 'URL de hospedagem do app inválida (use https://...).' });
        return;
      }
      if (token.length < 6) {
        res.status(400).json({ error: 'O token do webhook precisa ter pelo menos 6 caracteres.' });
        return;
      }
      if (checkoutUrl && !isValidHttpUrl(checkoutUrl)) {
        res.status(400).json({ error: 'Link de checkout/site do CongelaFit inválido.' });
        return;
      }
      if (affiliateInviteUrl && !isValidHttpUrl(affiliateInviteUrl)) {
        res.status(400).json({ error: 'Link de afiliação da Kiwify inválido.' });
        return;
      }

      if (officialSiteUrl) db.settings.officialSiteUrl = officialSiteUrl;
      db.settings.appBaseUrl = appBaseUrl;
      db.settings.kiwifyWebhookToken = token;
      db.settings.kiwifyCheckoutUrl = checkoutUrl;
      db.settings.kiwifyAffiliateInviteUrl = affiliateInviteUrl;
    }

    if (section === 'api' || section === 'all') {
      // Credenciais opcionais da API Pública da Kiwify
      if (typeof req.body?.kiwifyClientId === 'string') {
        db.settings.kiwifyClientId = cleanText(req.body.kiwifyClientId, 160);
      }
      if (typeof req.body?.kiwifyAccountId === 'string') {
        db.settings.kiwifyAccountId = cleanText(req.body.kiwifyAccountId, 160);
      }
      if (typeof req.body?.kiwifyProductId === 'string') {
        db.settings.kiwifyProductId = cleanText(req.body.kiwifyProductId, 160);
      }
      if (typeof req.body?.kiwifyClientSecret === 'string' && req.body.kiwifyClientSecret.trim()) {
        db.settings.kiwifyClientSecretEnc = encryptSecret(req.body.kiwifyClientSecret, secret);
      } else if (req.body?.clearKiwifyClientSecret === true) {
        db.settings.kiwifyClientSecretEnc = '';
      }
    }

    if (section === 'email' || section === 'all') {
      // Configurações de envio de e-mail (SMTP / Resend)
      if (
        typeof req.body?.emailProvider === 'string' &&
        ['auto', 'smtp', 'resend', 'outbox'].includes(req.body.emailProvider)
      ) {
        db.settings.emailProvider = req.body.emailProvider as EmailProviderMode;
      }
      if (typeof req.body?.smtpHost === 'string') db.settings.smtpHost = cleanText(req.body.smtpHost, 200);
      if (req.body?.smtpPort !== undefined) {
        const port = Number(req.body.smtpPort);
        if (!Number.isFinite(port) || port < 1 || port > 65535) {
          res.status(400).json({ error: 'Porta SMTP inválida.' });
          return;
        }
        db.settings.smtpPort = Math.round(port);
      }
      if (typeof req.body?.smtpSecure === 'boolean') db.settings.smtpSecure = req.body.smtpSecure;
      if (typeof req.body?.smtpUser === 'string') db.settings.smtpUser = cleanText(req.body.smtpUser, 200);
      if (typeof req.body?.smtpPass === 'string' && req.body.smtpPass.trim()) {
        db.settings.smtpPassEnc = encryptSecret(req.body.smtpPass, secret);
      } else if (req.body?.clearSmtpPass === true) {
        db.settings.smtpPassEnc = '';
      }
      if (typeof req.body?.resendApiKey === 'string' && req.body.resendApiKey.trim()) {
        db.settings.resendApiKeyEnc = encryptSecret(req.body.resendApiKey, secret);
      } else if (req.body?.clearResendApiKey === true) {
        db.settings.resendApiKeyEnc = '';
      }
      if (typeof req.body?.emailFromName === 'string') {
        db.settings.emailFromName = cleanText(req.body.emailFromName, 120) || 'CongelaFit';
      }
      if (typeof req.body?.emailFromAddress === 'string') {
        db.settings.emailFromAddress = cleanText(req.body.emailFromAddress, 200);
      }
      if (typeof req.body?.sendSuspensionEmail === 'boolean') {
        db.settings.sendSuspensionEmail = req.body.sendSuspensionEmail;
      }
    }

    db.settings.updatedAt = new Date().toISOString();
    saveDb(db);
    res.json({ ok: true });
  });

  app.get('/api/admin/email/templates', requireAdmin, (req, res) => {
    const db = loadDb();
    const origins = detectHostedOrigins(req);
    const loginUrl = resolveLoginUrl(db.settings.appBaseUrl, origins.publicOrigin);
    res.json({
      templates: getAllEmailTemplatesState({ settings: db.settings, loginUrl }),
    });
  });

  app.put('/api/admin/email/templates/:type', requireAdmin, (req, res) => {
    const type = req.params.type;
    if (!isEmailTemplateType(type)) {
      res.status(400).json({ error: 'Tipo de e-mail inválido.' });
      return;
    }
    const rawSubject = typeof req.body?.subject === 'string' ? req.body.subject.trim() : '';
    const rawHtml = typeof req.body?.html === 'string' ? req.body.html : '';
    if (!rawSubject) {
      res.status(400).json({ error: 'Informe o assunto do e-mail.' });
      return;
    }
    if (rawSubject.length > 250) {
      res.status(400).json({ error: 'O assunto pode ter no máximo 250 caracteres.' });
      return;
    }
    if (!rawHtml.trim()) {
      res.status(400).json({ error: 'O código HTML do e-mail não pode ficar vazio.' });
      return;
    }
    if (rawHtml.length > 120_000) {
      res.status(400).json({ error: 'O código HTML ultrapassou o limite de 120 KB.' });
      return;
    }

    const db = loadDb();
    if (!db.settings.emailTemplates) db.settings.emailTemplates = {};
    const sanitized = sanitizeEmailHtml(rawHtml);
    const now = new Date().toISOString();
    db.settings.emailTemplates[type] = {
      subject: rawSubject.replace(/[\r\n]+/g, ' '),
      html: sanitized,
      updatedAt: now,
    };
    db.settings.updatedAt = now;
    saveDb(db);

    const origins = detectHostedOrigins(req);
    const loginUrl = resolveLoginUrl(db.settings.appBaseUrl, origins.publicOrigin);
    const templates = getAllEmailTemplatesState({ settings: db.settings, loginUrl });
    const updated = templates.find((t) => t.type === type);
    res.json({ ok: true, template: updated, templates });
  });

  app.delete('/api/admin/email/templates/:type', requireAdmin, (req, res) => {
    const type = req.params.type;
    if (!isEmailTemplateType(type)) {
      res.status(400).json({ error: 'Tipo de e-mail inválido.' });
      return;
    }
    const db = loadDb();
    if (db.settings.emailTemplates && db.settings.emailTemplates[type]) {
      delete db.settings.emailTemplates[type];
      db.settings.updatedAt = new Date().toISOString();
      saveDb(db);
    }
    const origins = detectHostedOrigins(req);
    const loginUrl = resolveLoginUrl(db.settings.appBaseUrl, origins.publicOrigin);
    const templates = getAllEmailTemplatesState({ settings: db.settings, loginUrl });
    const restored = templates.find((t) => t.type === type);
    res.json({ ok: true, template: restored, templates });
  });

  app.get('/api/admin/email/preview', requireAdmin, (req, res) => {
    const db = loadDb();
    const origins = detectHostedOrigins(req);
    const loginUrl = resolveLoginUrl(db.settings.appBaseUrl, origins.publicOrigin);
    const type = isEmailTemplateType(req.query.type) ? req.query.type : 'welcome';
    res.json(renderPreviewForType({ type, settings: db.settings, loginUrl }));
  });

  app.post('/api/admin/email/preview', requireAdmin, (req, res) => {
    const db = loadDb();
    const origins = detectHostedOrigins(req);
    const loginUrl = resolveLoginUrl(db.settings.appBaseUrl, origins.publicOrigin);
    const type = isEmailTemplateType(req.body?.type) ? req.body.type : 'welcome';
    const overrideSubject = typeof req.body?.subject === 'string' ? req.body.subject : undefined;
    const overrideHtml = typeof req.body?.html === 'string' ? req.body.html : undefined;
    res.json(
      renderPreviewForType({
        type,
        settings: db.settings,
        loginUrl,
        overrideSubject,
        overrideHtml,
      }),
    );
  });

  app.post('/api/admin/email/test', requireAdmin, async (req: AuthedRequest, res) => {
    const db = loadDb();
    const to = normalizeEmail(req.body?.to) || req.user!.email;
    if (!to || !to.includes('@')) {
      res.status(400).json({ error: 'Informe um e-mail de destino válido para o teste.' });
      return;
    }
    const origins = detectHostedOrigins(req);
    const loginUrl = resolveLoginUrl(db.settings.appBaseUrl, origins.publicOrigin);
    const result = await sendTestEmail({
      settings: db.settings,
      secret,
      to,
      loginUrl,
    });
    appendEmailLog(db, result.log);
    saveDb(db);
    res.status(result.ok ? 200 : 502).json({
      ok: result.ok,
      status: result.status,
      provider: result.provider,
      error: result.error,
    });
  });

  app.post('/api/admin/kiwify/test-connection', requireAdmin, async (_req, res) => {
    const db = loadDb();
    const cfg = resolveKiwifyApiConfig(db.settings, secret);
    if (!cfg.configured) {
      res.status(400).json({
        error: 'Preencha Client ID, Client Secret e Account ID da API da Kiwify e salve antes de testar.',
      });
      return;
    }
    try {
      await fetchKiwifyOAuthToken(cfg);
      const { sales } = await fetchKiwifySalesPage(cfg, { pageNumber: 1, pageSize: 5 });
      res.json({
        ok: true,
        message: `Conexão autenticada com a API da Kiwify! (${sales.length} venda(s) recentes encontradas na primeira página).`,
      });
    } catch (err) {
      res
        .status(502)
        .json({ error: err instanceof Error ? err.message : 'Erro ao conectar na API da Kiwify.' });
    }
  });

  app.post('/api/admin/kiwify/sync', requireAdmin, async (req, res) => {
    const db = loadDb();
    const cfg = resolveKiwifyApiConfig(db.settings, secret);
    if (!cfg.configured) {
      res.status(400).json({
        error: 'Configure Client ID, Client Secret e Account ID da Kiwify para sincronizar vendas.',
      });
      return;
    }
    try {
      const origins = detectHostedOrigins(req);
      const loginUrl = resolveLoginUrl(db.settings.appBaseUrl, origins.publicOrigin);
      let page = 1;
      let totalProcessed = 0;
      let activated = 0;
      let suspended = 0;
      let emailsSent = 0;

      while (page <= 5) {
        const { sales, hasMore } = await fetchKiwifySalesPage(cfg, { pageNumber: page, pageSize: 50 });
        for (const sale of sales) {
          totalProcessed++;
          if (!sale.mappedStatus) continue;
          const now = new Date().toISOString();
          const existing = db.users.find((u) => u.email === sale.email);
          if (existing) {
            const prevStatus = existing.status;
            if (existing.role !== 'admin') {
              existing.status = sale.mappedStatus;
              existing.suspendedReason =
                sale.mappedStatus === 'active' ? '' : suspensionReasonFor(sale.mappedStatus, sale.rawStatus);
            }
            if (sale.orderId) existing.kiwifyOrderId = sale.orderId;
            if (sale.productName) existing.kiwifyProduct = sale.productName;
            if (sale.subscriptionId) existing.kiwifySubscriptionId = sale.subscriptionId;
            if (sale.nextPaymentAt) existing.nextPaymentAt = sale.nextPaymentAt;
            existing.updatedAt = now;
            saveDb(db);

            if (existing.role !== 'admin' && sale.mappedStatus === 'active') {
              if (prevStatus !== 'active') activated++;
              const prov = await provisionMemberAccess({
                user: existing,
                secret,
                loginUrl,
                sendWelcomeEvenIfPasswordExists: prevStatus !== 'active',
              });
              if (prov.emailStatus === 'sent') emailsSent++;
            } else if (
              existing.role !== 'admin' &&
              (sale.mappedStatus === 'suspended' ||
                sale.mappedStatus === 'canceled' ||
                sale.mappedStatus === 'refunded') &&
              prevStatus === 'active'
            ) {
              suspended++;
            }
          } else {
            const newUser: StoredUser = {
              id: `usr-${crypto.randomBytes(6).toString('hex')}`,
              email: sale.email,
              name: sale.name,
              passwordHash: '',
              passwordSalt: '',
              role: 'member',
              status: sale.mappedStatus,
              needsPasswordSetup: true,
              kiwifyOrderId: sale.orderId || undefined,
              kiwifySubscriptionId: sale.subscriptionId || undefined,
              kiwifyProduct: sale.productName || undefined,
              nextPaymentAt: sale.nextPaymentAt || undefined,
              suspendedReason:
                sale.mappedStatus === 'active' ? '' : suspensionReasonFor(sale.mappedStatus, sale.rawStatus),
              loginCount: 0,
              createdAt: now,
              updatedAt: now,
            };
            db.users.push(newUser);
            saveDb(db);
            if (sale.mappedStatus === 'active') {
              activated++;
              const prov = await provisionMemberAccess({ user: newUser, secret, loginUrl });
              if (prov.emailStatus === 'sent') emailsSent++;
            } else {
              suspended++;
            }
          }
        }
        if (!hasMore || sales.length === 0) break;
        page++;
      }

      db.settings.kiwifyLastSyncAt = new Date().toISOString();
      saveDb(db);
      res.json({
        ok: true,
        message: `Sincronização concluída: ${totalProcessed} venda(s) analisada(s), ${activated} liberação(ões), ${suspended} suspensão(ões)/cancelamento(s), ${emailsSent} e-mail(s) enviado(s).`,
      });
    } catch (err) {
      res
        .status(502)
        .json({ error: err instanceof Error ? err.message : 'Erro ao sincronizar vendas da Kiwify.' });
    }
  });

  app.post('/api/admin/kiwify/test', requireAdmin, async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const name = cleanText(req.body?.name, 120) || 'Cliente Teste Kiwify';
    const event = cleanText(req.body?.event, 40) || 'order_approved';
    const statusMap: Record<string, string> = {
      order_approved: 'paid',
      subscription_renewed: 'paid',
      waiting_payment: 'waiting_payment',
      subscription_late: 'late',
      order_rejected: 'refused',
      order_refunded: 'refunded',
      subscription_canceled: 'canceled',
    };
    const origins = detectHostedOrigins(req);
    const result = await processKiwifyEvent(
      {
        order_id: `TEST-${Date.now().toString(36).toUpperCase()}`,
        order_status: statusMap[event] ?? 'paid',
        webhook_event_type: event,
        Customer: { email, full_name: name },
        Product: { product_name: 'CongelaFit' },
      },
      true,
      'Simulação manual pelo Admin.',
      { secret, fallbackOrigin: origins.publicOrigin },
    );
    res.status(result.statusCode).json({
      ok: result.ok,
      message: result.message,
      generatedPassword: result.generatedPassword,
      emailStatus: result.emailStatus,
      emailProvider: result.emailProvider,
    });
  });

  app.get('/api/admin/members', requireAdmin, (_req, res) => {
    const db = loadDb();
    const members = db.users
      .slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((u) => ({
        ...publicUser(u),
        needsPasswordSetup: u.needsPasswordSetup,
        loginCount: u.loginCount ?? 0,
        kiwifyOrderId: u.kiwifyOrderId ?? '',
      }));
    res.json({ members });
  });

  app.post('/api/admin/members', requireAdmin, async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const name = cleanText(req.body?.name, 120) || 'Membro CongelaFit';
    let password = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
    const autoGenerate = req.body?.autoGeneratePassword === true;
    const sendEmail = req.body?.sendEmail === true;

    if (!email || !email.includes('@')) {
      res.status(400).json({ error: 'Informe um e-mail válido.' });
      return;
    }
    if (password && password.length < 6) {
      res.status(400).json({ error: 'A senha inicial precisa ter pelo menos 6 caracteres.' });
      return;
    }
    const db = loadDb();
    if (db.users.some((u) => u.email === email)) {
      res.status(409).json({ error: 'Este e-mail já está cadastrado.' });
      return;
    }

    let generatedPassword: string | undefined;
    if (autoGenerate || (sendEmail && !password)) {
      password = generateInitialMemberPassword(name, email);
      generatedPassword = password;
    }

    const now = new Date().toISOString();
    const creds = password ? hashPassword(password) : { hash: '', salt: '' };
    const created: StoredUser = {
      id: `usr-${crypto.randomBytes(6).toString('hex')}`,
      email,
      name,
      passwordHash: creds.hash,
      passwordSalt: creds.salt,
      role: 'member',
      status: 'active',
      needsPasswordSetup: !password,
      mustChangePassword: Boolean(generatedPassword),
      kiwifyProduct: 'Liberação manual Admin',
      loginCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    db.users.push(created);
    saveDb(db);

    let emailResult: { status: string; provider: string; error?: string } | undefined;
    if (sendEmail && password) {
      const origins = detectHostedOrigins(req);
      const loginUrl = resolveLoginUrl(db.settings.appBaseUrl, origins.publicOrigin);
      const disp = await sendCredentialsEmail({
        settings: db.settings,
        secret,
        to: created.email,
        name: created.name,
        password,
        loginUrl,
        productName: created.kiwifyProduct,
      });
      created.accessEmailSentAt = disp.log.sentAt;
      created.accessEmailStatus = disp.status;
      created.accessEmailError = disp.error;
      appendEmailLog(db, disp.log);
      saveDb(db);
      emailResult = { status: disp.status, provider: disp.provider, error: disp.error };
    }

    res.status(201).json({
      member: { ...publicUser(created), needsPasswordSetup: created.needsPasswordSetup },
      generatedPassword: generatedPassword ?? (password && sendEmail ? password : undefined),
      emailResult,
    });
  });

  app.post('/api/admin/members/:id/send-access', requireAdmin, async (req, res) => {
    const db = loadDb();
    const target = db.users.find((u) => u.id === req.params.id);
    if (!target) {
      res.status(404).json({ error: 'Membro não encontrado.' });
      return;
    }
    if (target.role === 'admin') {
      res
        .status(400)
        .json({ error: 'Use a tela Mais -> Alterar senha para atualizar a senha do Administrador.' });
      return;
    }
    if (req.body?.activate === true || target.status !== 'active') {
      target.status = 'active';
      target.suspendedReason = '';
    }
    const origins = detectHostedOrigins(req);
    const loginUrl = resolveLoginUrl(db.settings.appBaseUrl, origins.publicOrigin);
    const result = await provisionMemberAccess({
      user: target,
      secret,
      loginUrl,
      isReset: (target.loginCount ?? 0) > 0,
    });
    res.json({
      ok: true,
      generatedPassword: result.generatedPassword,
      emailStatus: result.emailStatus,
      emailProvider: result.emailProvider,
      emailError: result.emailError,
      member: { ...publicUser(target), needsPasswordSetup: target.needsPasswordSetup },
    });
  });

  app.patch('/api/admin/members/:id', requireAdmin, (req: AuthedRequest, res) => {
    const db = loadDb();
    const target = db.users.find((u) => u.id === req.params.id);
    if (!target) {
      res.status(404).json({ error: 'Membro não encontrado.' });
      return;
    }
    if (target.id === req.user!.id && req.body?.status && req.body.status !== 'active') {
      res.status(400).json({ error: 'Não é possível desativar sua própria conta de administrador.' });
      return;
    }
    if (
      typeof req.body?.status === 'string' &&
      ['active', 'pending', 'suspended', 'refunded', 'canceled'].includes(req.body.status)
    ) {
      target.status = req.body.status as MemberStatus;
      target.suspendedReason =
        target.status === 'active'
          ? ''
          : cleanText(req.body?.reason, 200) ||
            (target.status === 'suspended'
              ? 'Acesso suspenso pelo administrador (pagamento pendente).'
              : suspensionReasonFor(target.status, ''));
    }
    if (req.body?.resetPassword === true) {
      target.passwordHash = '';
      target.passwordSalt = '';
      target.needsPasswordSetup = true;
      target.mustChangePassword = false;
    }
    target.updatedAt = new Date().toISOString();
    saveDb(db);
    res.json({ member: { ...publicUser(target), needsPasswordSetup: target.needsPasswordSetup } });
  });

  app.delete('/api/admin/members/:id', requireAdmin, (req: AuthedRequest, res) => {
    const db = loadDb();
    if (req.params.id === req.user!.id) {
      res.status(400).json({ error: 'Não é possível excluir a conta em uso.' });
      return;
    }
    const before = db.users.length;
    db.users = db.users.filter((u) => u.id !== req.params.id);
    if (db.users.length === before) {
      res.status(404).json({ error: 'Membro não encontrado.' });
      return;
    }
    saveDb(db);
    userDb.deleteUserAppData(String(req.params.id));
    res.json({ ok: true });
  });

  // Trocar imagem de receita (por link hospedado ou upload de imagem normal)
  app.post('/api/admin/recipes/:id/image', requireAdmin, (req, res) => {
    const id = cleanText(req.params.id, 120);
    const mode = req.body?.mode === 'upload' ? 'upload' : 'link';
    if (!id) {
      res.status(400).json({ error: 'Receita inválida.' });
      return;
    }
    const db = loadDb();
    const prev = db.recipeImages[id];
    let finalUrl = '';

    try {
      if (mode === 'upload') {
        const dataUrl = typeof req.body?.dataUrl === 'string' ? req.body.dataUrl : '';
        finalUrl = saveUploadedImage(`recipe-${id}`, dataUrl);
      } else {
        const url = cleanText(req.body?.url, 1000);
        if (!isValidHttpUrl(url)) {
          res.status(400).json({ error: 'Informe um link de imagem válido (https://... ou http://...).' });
          return;
        }
        finalUrl = url;
      }
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao processar imagem.' });
      return;
    }

    if (prev?.mode === 'upload') {
      deleteUploadedFileIfLocal(prev.url);
    }

    db.recipeImages[id] = {
      url: finalUrl,
      mode,
      updatedAt: new Date().toISOString(),
    };
    saveDb(db);
    res.json({ id, override: db.recipeImages[id] });
  });

  app.delete('/api/admin/recipes/:id/image', requireAdmin, (req, res) => {
    const id = cleanText(req.params.id, 120);
    const db = loadDb();
    const prev = db.recipeImages[id];
    if (prev?.mode === 'upload') {
      deleteUploadedFileIfLocal(prev.url);
    }
    delete db.recipeImages[id];
    saveDb(db);
    res.json({ ok: true });
  });

  // ───────── Marmitas cadastradas pelo administrador ─────────
  /** Guarda (ou troca) a foto da marmita em `recipeImages`, na mesma chave do id da receita. */
  const applyCustomPhoto = (db: Database, id: string, body: Record<string, unknown>): void => {
    const prev = db.recipeImages[id];
    const dataUrl = typeof body.imageDataUrl === 'string' ? body.imageDataUrl : '';
    const link = cleanText(body.imageUrl, 1000);
    let next: { url: string; mode: 'link' | 'upload' } | null = null;
    if (dataUrl.startsWith('data:image/')) {
      next = { url: saveUploadedImage(`marmita-${id}`, dataUrl), mode: 'upload' };
    } else if (link) {
      if (!isValidHttpUrl(link))
        throw new Error('Link da foto inválido. Use um endereço que comece com https://');
      next = { url: link, mode: 'link' };
    } else if (body.removeImage === true) {
      if (prev?.mode === 'upload') deleteUploadedFileIfLocal(prev.url);
      delete db.recipeImages[id];
      return;
    }
    if (!next) return;
    if (prev?.mode === 'upload' && prev.url !== next.url) deleteUploadedFileIfLocal(prev.url);
    db.recipeImages[id] = { ...next, updatedAt: new Date().toISOString() };
  };

  app.get('/api/admin/custom-recipes', requireAdmin, (_req, res) => {
    const db = loadDb();
    res.json({ recipes: (db.customRecipes ?? []).map((r) => customView(r, db)) });
  });

  app.post('/api/admin/custom-recipes', requireAdmin, (req, res) => {
    const db = loadDb();
    const list = db.customRecipes ?? [];
    const built = buildCustomRecipe(req.body, {
      catIds: bookCatIds,
      takenIds: new Set([...bookRecipeIds, ...list.map((r) => r.id)]),
      nextN: nextCustomN(list),
    });
    if (!built.ok) {
      res.status(400).json({ error: built.error });
      return;
    }
    try {
      applyCustomPhoto(db, built.recipe.id, req.body ?? {});
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Não foi possível salvar a foto.' });
      return;
    }
    db.customRecipes = [built.recipe, ...list];
    saveDb(db);
    res.status(201).json({ recipe: customView(built.recipe, db) });
  });

  app.put('/api/admin/custom-recipes/:id', requireAdmin, (req, res) => {
    const db = loadDb();
    const list = db.customRecipes ?? [];
    const existing = list.find((r) => r.id === req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Marmita não encontrada.' });
      return;
    }
    const built = buildCustomRecipe(req.body, {
      catIds: bookCatIds,
      takenIds: new Set(),
      nextN: existing.n,
      existing,
    });
    if (!built.ok) {
      res.status(400).json({ error: built.error });
      return;
    }
    try {
      applyCustomPhoto(db, existing.id, req.body ?? {});
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Não foi possível salvar a foto.' });
      return;
    }
    db.customRecipes = list.map((r) => (r.id === existing.id ? built.recipe : r));
    saveDb(db);
    res.json({ recipe: customView(built.recipe, db) });
  });

  /** Mostrar ou ocultar para os membros, sem apagar. */
  app.patch('/api/admin/custom-recipes/:id', requireAdmin, (req, res) => {
    const db = loadDb();
    const item = (db.customRecipes ?? []).find((r) => r.id === req.params.id);
    if (!item) {
      res.status(404).json({ error: 'Marmita não encontrada.' });
      return;
    }
    if (typeof req.body?.hidden !== 'boolean') {
      res.status(400).json({ error: 'Informe se a marmita fica oculta.' });
      return;
    }
    if (req.body.hidden) item.hidden = true;
    else delete item.hidden;
    item.updatedAt = new Date().toISOString();
    saveDb(db);
    res.json({ recipe: customView(item, db) });
  });

  app.delete('/api/admin/custom-recipes/:id', requireAdmin, (req, res) => {
    const db = loadDb();
    const list = db.customRecipes ?? [];
    const item = list.find((r) => r.id === req.params.id);
    if (!item) {
      res.status(404).json({ error: 'Marmita não encontrada.' });
      return;
    }
    const photo = db.recipeImages[item.id];
    if (photo?.mode === 'upload') deleteUploadedFileIfLocal(photo.url);
    delete db.recipeImages[item.id];
    db.customRecipes = list.filter((r) => r.id !== item.id);
    saveDb(db);
    res.json({ ok: true });
  });

  // Produtos afiliados (Itens para o dia a dia)
  app.get('/api/admin/products', requireAdmin, (_req, res) => {
    const db = loadDb();
    res.json({ products: db.affiliateProducts });
  });

  app.post('/api/admin/products', requireAdmin, (req, res) => {
    const title = cleanText(req.body?.title, 120);
    const description = cleanText(req.body?.description, 400);
    const category = cleanText(req.body?.category, 60) || 'Cozinha e Marmitas';
    const priceLabel = cleanText(req.body?.priceLabel, 40);
    const badge = cleanText(req.body?.badge, 40);
    const affiliateUrl = cleanText(req.body?.affiliateUrl, 1000);
    const active = req.body?.active !== false;

    if (!title) {
      res.status(400).json({ error: 'Informe o nome do item.' });
      return;
    }
    if (!isValidHttpUrl(affiliateUrl)) {
      res.status(400).json({ error: 'Informe um link de afiliado válido (https://...).' });
      return;
    }

    let imageUrl = cleanText(req.body?.imageUrl, 1000);
    if (typeof req.body?.imageDataUrl === 'string' && req.body.imageDataUrl.startsWith('data:image/')) {
      try {
        imageUrl = saveUploadedImage('product', req.body.imageDataUrl);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Imagem inválida.' });
        return;
      }
    } else if (imageUrl && !isValidHttpUrl(imageUrl)) {
      res.status(400).json({ error: 'Link da imagem inválido.' });
      return;
    }

    const now = new Date().toISOString();
    const item: AffiliateProduct = {
      id: `prd-${crypto.randomBytes(5).toString('hex')}`,
      title,
      description,
      category,
      priceLabel,
      imageUrl,
      affiliateUrl,
      badge: badge || undefined,
      active,
      clicks: 0,
      createdAt: now,
      updatedAt: now,
    };
    const db = loadDb();
    db.affiliateProducts.unshift(item);
    saveDb(db);
    res.status(201).json({ product: item });
  });

  app.put('/api/admin/products/:id', requireAdmin, (req, res) => {
    const db = loadDb();
    const item = db.affiliateProducts.find((p) => p.id === req.params.id);
    if (!item) {
      res.status(404).json({ error: 'Produto não encontrado.' });
      return;
    }
    const title = cleanText(req.body?.title, 120);
    const affiliateUrl = cleanText(req.body?.affiliateUrl, 1000);
    if (!title) {
      res.status(400).json({ error: 'Informe o nome do item.' });
      return;
    }
    if (!isValidHttpUrl(affiliateUrl)) {
      res.status(400).json({ error: 'Link de afiliado inválido.' });
      return;
    }

    let nextImageUrl = cleanText(req.body?.imageUrl, 1000);
    if (typeof req.body?.imageDataUrl === 'string' && req.body.imageDataUrl.startsWith('data:image/')) {
      try {
        deleteUploadedFileIfLocal(item.imageUrl);
        nextImageUrl = saveUploadedImage('product', req.body.imageDataUrl);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Imagem inválida.' });
        return;
      }
    } else if (nextImageUrl && !nextImageUrl.startsWith('/uploads/') && !isValidHttpUrl(nextImageUrl)) {
      res.status(400).json({ error: 'Link da imagem inválido.' });
      return;
    } else if (!nextImageUrl && item.imageUrl.startsWith('/uploads/')) {
      deleteUploadedFileIfLocal(item.imageUrl);
    }

    item.title = title;
    item.description = cleanText(req.body?.description, 400);
    item.category = cleanText(req.body?.category, 60) || 'Cozinha e Marmitas';
    item.priceLabel = cleanText(req.body?.priceLabel, 40);
    item.badge = cleanText(req.body?.badge, 40) || undefined;
    item.affiliateUrl = affiliateUrl;
    item.imageUrl = nextImageUrl;
    if (typeof req.body?.active === 'boolean') item.active = req.body.active;
    item.updatedAt = new Date().toISOString();
    saveDb(db);
    res.json({ product: item });
  });

  app.delete('/api/admin/products/:id', requireAdmin, (req, res) => {
    const db = loadDb();
    const target = db.affiliateProducts.find((p) => p.id === req.params.id);
    if (!target) {
      res.status(404).json({ error: 'Produto não encontrado.' });
      return;
    }
    deleteUploadedFileIfLocal(target.imageUrl);
    db.affiliateProducts = db.affiliateProducts.filter((p) => p.id !== req.params.id);
    saveDb(db);
    res.json({ ok: true });
  });

  // ───────── Descadastro de avisos e lembretes (link assinado no rodapé do e-mail) ─────────
  // Fora de /api de propósito: o "um clique" dos provedores de e-mail envia formulário, não JSON.
  const unsubscribeLimiter = createRateLimiter({
    windowMs: 10 * 60_000,
    max: 30,
    message: 'Muitas tentativas. Aguarde alguns minutos.',
  });
  app.get(UNSUBSCRIBE_PATH, unsubscribeLimiter, (req, res) => {
    const token = typeof req.query.t === 'string' ? req.query.t : '';
    res.setHeader('Cache-Control', 'no-store');
    // GET só mostra a confirmação: leitores de e-mail que abrem links sozinhos não cancelam ninguém.
    if (!verifyUnsubscribeToken(token, secret)) {
      res.status(400).type('html').send(unsubscribeInvalidPage());
      return;
    }
    res.type('html').send(unsubscribeConfirmPage(token));
  });
  app.post(UNSUBSCRIBE_PATH, unsubscribeLimiter, (req, res) => {
    const token = typeof req.query.t === 'string' ? req.query.t : '';
    res.setHeader('Cache-Control', 'no-store');
    const userId = verifyUnsubscribeToken(token, secret);
    if (!userId) {
      res.status(400).type('html').send(unsubscribeInvalidPage());
      return;
    }
    const db = loadDb();
    const user = db.users.find((u) => u.id === userId);
    if (user && !user.emailOptOut) {
      user.emailOptOut = true;
      user.emailOptOutAt = new Date().toISOString();
      user.updatedAt = user.emailOptOutAt;
      cancelJobs(db, {
        ids: (db.emailQueue ?? [])
          .filter((j) => j.userId === userId && j.status === 'pending')
          .map((j) => j.id),
        reason: 'A pessoa pediu para não receber estes e-mails.',
      });
      saveDb(db);
    }
    res.type('html').send(unsubscribeDonePage());
  });

  // ───────── Inteligência artificial (Admin → Inteligência artificial) e assistente dos membros ─────────
  app.get('/api/admin/ai', requireAdmin, (_req, res) => {
    const db = loadDb();
    const usage = aiUsage(db, '', new Date());
    res.json({ ...adminAiView(db.settings.ai, secret), usageToday: usage.total });
  });

  app.put('/api/admin/ai', requireAdmin, (req, res) => {
    const db = loadDb();
    const result = applyAiSettingsInput(db.settings.ai, req.body, secret);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    db.settings.ai = result.ai;
    db.settings.updatedAt = new Date().toISOString();
    saveDb(db);
    res.json({
      ok: true,
      ...adminAiView(db.settings.ai, secret),
      usageToday: aiUsage(db, '', new Date()).total,
    });
  });

  app.post('/api/admin/ai/test', aiAdminLimiter, requireAdmin, async (req, res) => {
    const db = loadDb();
    const provider = isAiProvider(req.body?.provider)
      ? req.body.provider
      : resolveAiSettings(db.settings.ai).provider;
    const result = await testAiConnection(db, secret, provider);
    res.json(result);
  });

  app.get('/api/assistant/status', requireAuth, (req: AuthedRequest, res) => {
    res.json(assistantStatus(loadDb(), req.user!.id, secret, new Date()));
  });

  app.post('/api/assistant/ask', assistantLimiter, requireAuth, async (req: AuthedRequest, res) => {
    const db = loadDb();
    const result = await askAssistant(db, req.user!.id, req.body ?? {}, {
      secret,
      save: () => saveDb(db),
      onError: (info) =>
        console.error('[assistente]', info.provider, info.kind, info.status ?? '', info.detail ?? ''),
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error, code: result.code });
      return;
    }
    res.json({ answer: result.answer, remaining: result.remaining, limit: result.limit });
  });

  // ───────── Fila de disparos organizados de e-mail (Admin → E-mail) ─────────
  let queueOrigin = '';
  let queueBusy = false;

  async function queueTick(manual = false) {
    if (queueBusy) return null;
    queueBusy = true;
    try {
      const db = loadDb();
      const now = new Date();
      const cfg = resolveEmailConfig(db.settings, secret);
      const settings = resolveQueueSettings(db.settings.emailQueue);
      const builtWeek = userDb.getBuiltWeekUserIds();
      let changed = false;
      if (settings.activationEnabled && !settings.paused && cfg.provider !== 'outbox') {
        const r = enqueueActivation(db, { users: db.users, builtWeek, now });
        changed = r.added > 0;
      }
      const before = db.emailQueue?.length ?? 0;
      pruneJobs(db, now);
      if (changed || (db.emailQueue?.length ?? 0) !== before) saveDb(db);
      const loginUrl = resolveLoginUrl(db.settings.appBaseUrl, queueOrigin || undefined);
      return await runQueue(db, {
        now,
        provider: cfg.provider,
        builtWeek,
        manual,
        persist: () => saveDb(db),
        onLog: (log) => pushEmailLog(db, log),
        send: async (job, user) => {
          const r = await sendSimpleTemplateEmail({
            type: job.type,
            settings: db.settings,
            secret,
            to: user.email,
            name: user.name,
            loginUrl,
            unsubscribeUrl: unsubscribeUrl(loginUrl, user.id, secret),
          });
          return { status: r.status, error: r.error, log: r.log };
        },
      });
    } finally {
      queueBusy = false;
    }
  }

  if (process.env.EMAIL_QUEUE_DISABLED !== 'true') {
    setInterval(() => {
      void queueTick().catch((err) => {
        console.error('[fila de e-mails]', err instanceof Error ? err.message : err);
      });
    }, 60_000).unref();
  }

  app.get('/api/admin/email/queue', requireAdmin, (req, res) => {
    const db = loadDb();
    queueOrigin = detectHostedOrigins(req).publicOrigin;
    const now = new Date();
    const cfg = resolveEmailConfig(db.settings, secret);
    const builtWeek = userDb.getBuiltWeekUserIds();
    const jobs = [...(db.emailQueue ?? [])];
    const waiting = jobs
      .filter((j) => j.status === 'pending')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const done = jobs
      .filter((j) => j.status !== 'pending')
      .sort((a, b) => (b.sentAt ?? b.createdAt).localeCompare(a.sentAt ?? a.createdAt));
    res.json({
      settings: resolveQueueSettings(db.settings.emailQueue),
      stats: queueStats(db, cfg.provider, now),
      provider: cfg.provider,
      appBaseUrlSet: Boolean(db.settings.appBaseUrl),
      optedOut: db.users.filter((u) => u.role === 'member' && u.emailOptOut).length,
      audiences: QUEUE_AUDIENCES.map((a) => ({
        ...a,
        count: audienceMembers(db.users, a.id, builtWeek).length,
      })),
      types: MANUAL_TYPES.map((t) => ({ type: t, label: EMAIL_TEMPLATE_META[t].label })),
      jobs: [...waiting.slice(0, 100), ...done.slice(0, 60)].map((j) => ({
        id: j.id,
        to: j.to,
        name: j.name,
        type: j.type,
        campaign: j.campaign,
        status: j.status,
        attempts: j.attempts,
        createdAt: j.createdAt,
        sentAt: j.sentAt ?? null,
        nextTryAt: j.nextTryAt ?? null,
        error: j.error ?? null,
      })),
    });
  });

  app.put('/api/admin/email/queue/settings', requireAdmin, (req, res) => {
    const db = loadDb();
    const current = resolveQueueSettings(db.settings.emailQueue);
    const result = validateQueueSettingsInput(
      req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {},
      current,
    );
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    db.settings.emailQueue = result.settings;
    db.settings.updatedAt = new Date().toISOString();
    saveDb(db);
    res.json({ ok: true, settings: result.settings });
  });

  app.post('/api/admin/email/queue/enqueue', requireAdmin, (req, res) => {
    const type = req.body?.type;
    const audience = req.body?.audience as QueueAudience;
    if (typeof type !== 'string' || !(MANUAL_TYPES as readonly string[]).includes(type)) {
      res.status(400).json({ error: 'Escolha o e-mail que será disparado.' });
      return;
    }
    if (!QUEUE_AUDIENCES.some((a) => a.id === audience)) {
      res.status(400).json({ error: 'Escolha quem vai receber.' });
      return;
    }
    const db = loadDb();
    queueOrigin = detectHostedOrigins(req).publicOrigin;
    const users = audienceMembers(db.users, audience, userDb.getBuiltWeekUserIds());
    const label = EMAIL_TEMPLATE_META[type as keyof typeof EMAIL_TEMPLATE_META].label;
    const r = enqueueJobs(db, {
      users,
      type: type as (typeof MANUAL_TYPES)[number],
      campaign: `Manual · ${label}`,
      now: new Date(),
    });
    saveDb(db);
    res.json({ ok: true, audienceSize: users.length, ...r });
  });

  app.post('/api/admin/email/queue/cancel', requireAdmin, (req, res) => {
    const ids = Array.isArray(req.body?.ids)
      ? (req.body.ids as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, 1000)
      : undefined;
    if (req.body?.all !== true && !ids?.length) {
      res.status(400).json({ error: 'Escolha o que cancelar.' });
      return;
    }
    const db = loadDb();
    const canceled = cancelJobs(db, { ids, all: req.body?.all === true });
    saveDb(db);
    res.json({ ok: true, canceled });
  });

  app.post('/api/admin/email/queue/run', requireAdmin, async (req, res) => {
    queueOrigin = detectHostedOrigins(req).publicOrigin;
    try {
      const summary = await queueTick(true);
      res.json({ ok: true, busy: summary === null, summary });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Falha ao processar a fila.' });
    }
  });

  // ───────── Frontend Vite (dev) ou dist/ (produção) ─────────
  const distDir = path.resolve(process.cwd(), 'dist');
  if (!isProd || !fs.existsSync(distDir)) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`CongelaFit rodando em http://0.0.0.0:${PORT}`);
  });
}

void startServer();
