import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hashPassword } from './auth.ts';
import type { Database, DailyMetric, StoredUser } from './types.ts';

export function resolveDataDir(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): string {
  const raw = (env.DATA_DIR || env.CONGELAFIT_DATA_DIR || '').trim();
  if (!raw) {
    return path.resolve(cwd, '.congelafit-data');
  }
  return path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(cwd, raw);
}

export const DATA_DIR = resolveDataDir();
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const DB_FILE = path.join(DATA_DIR, 'db.json');

export function getStorageStatus(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): { dataDir: string; isCustomEnvDir: boolean; defaultRelativeDir: string } {
  const hasEnv = Boolean((env.DATA_DIR || env.CONGELAFIT_DATA_DIR || '').trim());
  return {
    dataDir: resolveDataDir(env, cwd),
    isCustomEnvDir: hasEnv,
    defaultRelativeDir: '.congelafit-data',
  };
}

/**
 * Migra automaticamente os dados locais de `.congelafit-data` para uma pasta permanente
 * configurada via `DATA_DIR` quando essa pasta ainda não possui `db.json`.
 * Nunca sobrescreve arquivos já existentes no destino.
 */
export function migrateLegacyDataDirIfEmpty(
  targetDir: string = DATA_DIR,
  cwd: string = process.cwd(),
): { migrated: boolean; filesCopied: number } {
  const resolvedTarget = path.resolve(targetDir);
  const resolvedLegacy = path.resolve(cwd, '.congelafit-data');
  if (resolvedTarget === resolvedLegacy) {
    return { migrated: false, filesCopied: 0 };
  }

  const targetDbFile = path.join(resolvedTarget, 'db.json');
  const legacyDbFile = path.join(resolvedLegacy, 'db.json');
  if (fs.existsSync(targetDbFile) || !fs.existsSync(legacyDbFile)) {
    return { migrated: false, filesCopied: 0 };
  }

  fs.mkdirSync(resolvedTarget, { recursive: true, mode: 0o700 });
  let filesCopied = 0;

  const coreFiles = [
    'db.json',
    'session.key',
    'user-app-data.sqlite',
    'user-app-data.sqlite-wal',
    'user-app-data.sqlite-shm',
  ];

  for (const filename of coreFiles) {
    const src = path.join(resolvedLegacy, filename);
    const dest = path.join(resolvedTarget, filename);
    if (fs.existsSync(src) && !fs.existsSync(dest)) {
      fs.copyFileSync(src, dest);
      try {
        fs.chmodSync(dest, 0o600);
      } catch {
        /* ignora */
      }
      filesCopied += 1;
    }
  }

  const legacyUploads = path.join(resolvedLegacy, 'uploads');
  if (fs.existsSync(legacyUploads) && fs.statSync(legacyUploads).isDirectory()) {
    const targetUploads = path.join(resolvedTarget, 'uploads');
    fs.mkdirSync(targetUploads, { recursive: true, mode: 0o700 });
    for (const entry of fs.readdirSync(legacyUploads)) {
      const src = path.join(legacyUploads, entry);
      const dest = path.join(targetUploads, entry);
      try {
        if (fs.statSync(src).isFile() && !fs.existsSync(dest)) {
          fs.copyFileSync(src, dest);
          filesCopied += 1;
        }
      } catch {
        /* ignora arquivo ilegível */
      }
    }
  }

  return { migrated: filesCopied > 0, filesCopied };
}

function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

function defaultDatabase(): Database {
  const now = new Date().toISOString();
  const adminEmail = (process.env.ADMIN_EMAIL || 'suportekingmakers@gmail.com').trim().toLowerCase();
  const adminPass = process.env.ADMIN_PASSWORD || 'CongelaAdmin2026!';
  const { hash, salt } = hashPassword(adminPass);
  const adminUser: StoredUser = {
    id: 'admin-1',
    email: adminEmail,
    name: 'Administrador CongelaFit',
    passwordHash: hash,
    passwordSalt: salt,
    role: 'admin',
    status: 'active',
    needsPasswordSetup: false,
    loginCount: 0,
    createdAt: now,
    updatedAt: now,
  };
  return {
    users: [adminUser],
    settings: {
      officialSiteUrl: (process.env.SITE_URL || 'https://www.congelafit.com.br').replace(/\/+$/, ''),
      appBaseUrl: (process.env.APP_URL || process.env.PUBLIC_URL || '').replace(/\/+$/, ''),
      kiwifyWebhookToken: process.env.KIWIFY_WEBHOOK_TOKEN || crypto.randomBytes(16).toString('hex'),
      kiwifyCheckoutUrl: process.env.KIWIFY_CHECKOUT_URL || 'https://www.congelafit.com.br',
      kiwifyAffiliateInviteUrl: process.env.KIWIFY_AFFILIATE_INVITE_URL || 'https://kiwify.com.br/',
      emailProvider: 'auto',
      smtpPort: 587,
      smtpSecure: false,
      emailFromName: 'CongelaFit',
      sendSuspensionEmail: true,
      updatedAt: now,
    },
    recipeImages: {},
    affiliateProducts: [],
    customRecipes: [],
    webhookLogs: [],
    emailLogs: [],
    emailQueue: [],
    emailSentByDay: {},
    aiUsageByDay: {},
    analytics: {
      totalLogins: 0,
      recipeViews: {},
      whatsappReferralShares: 0,
      daily: {},
    },
  };
}

let dbCache: Database | null = null;

export function loadDb(): Database {
  if (dbCache) return dbCache;
  migrateLegacyDataDirIfEmpty(DATA_DIR, process.cwd());
  fs.mkdirSync(UPLOADS_DIR, { recursive: true, mode: 0o700 });
  if (fs.existsSync(DB_FILE)) {
    try {
      const raw = fs.readFileSync(DB_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Partial<Database>;
      const def = defaultDatabase();
      const mergedSettings = { ...def.settings, ...(parsed.settings ?? {}) };
      // Domínios anteriores (.store ou sem www) → domínio oficial (https://www.congelafit.com.br) quando exatamente igual ao padrão antigo.
      const LEGACY_SITES = new Set([
        'https://congelafit.com.br',
        'https://congelafit.com.br/',
        'https://congelafit.store',
        'https://congelafit.store/',
        'https://www.congelafit.store',
        'https://www.congelafit.store/',
      ]);
      const LEGACY_APP_URLS = new Set([
        'https://app.congelafit.store',
        'https://app.congelafit.store/',
      ]);
      if (!mergedSettings.officialSiteUrl || LEGACY_SITES.has(mergedSettings.officialSiteUrl)) {
        mergedSettings.officialSiteUrl = 'https://www.congelafit.com.br';
      }
      if (LEGACY_SITES.has(mergedSettings.kiwifyCheckoutUrl)) {
        mergedSettings.kiwifyCheckoutUrl = 'https://www.congelafit.com.br';
      }
      if (mergedSettings.appBaseUrl && LEGACY_SITES.has(mergedSettings.appBaseUrl)) {
        mergedSettings.appBaseUrl = 'https://www.congelafit.com.br';
      }
      if (mergedSettings.appBaseUrl && LEGACY_APP_URLS.has(mergedSettings.appBaseUrl)) {
        mergedSettings.appBaseUrl = 'https://app.congelafit.com.br';
      }
      if (!mergedSettings.kiwifyCheckoutUrl || mergedSettings.kiwifyCheckoutUrl === 'https://pay.kiwify.com.br/') {
        mergedSettings.kiwifyCheckoutUrl = 'https://www.congelafit.com.br';
      }
      if (
        !mergedSettings.kiwifyAffiliateInviteUrl ||
        mergedSettings.kiwifyAffiliateInviteUrl === 'https://dashboard.kiwify.com.br/'
      ) {
        mergedSettings.kiwifyAffiliateInviteUrl = 'https://kiwify.com.br/';
      }
      if (!mergedSettings.emailTemplates || typeof mergedSettings.emailTemplates !== 'object') {
        mergedSettings.emailTemplates = {};
      }
      const merged: Database = {
        users: Array.isArray(parsed.users) && parsed.users.length ? parsed.users : def.users,
        settings: mergedSettings,
        recipeImages: parsed.recipeImages && typeof parsed.recipeImages === 'object' ? parsed.recipeImages : {},
        affiliateProducts: Array.isArray(parsed.affiliateProducts) ? parsed.affiliateProducts : [],
        customRecipes: Array.isArray(parsed.customRecipes) ? parsed.customRecipes : [],
        webhookLogs: Array.isArray(parsed.webhookLogs) ? parsed.webhookLogs : [],
        emailLogs: Array.isArray(parsed.emailLogs) ? parsed.emailLogs : [],
        emailQueue: Array.isArray(parsed.emailQueue) ? parsed.emailQueue : [],
        emailSentByDay:
          parsed.emailSentByDay && typeof parsed.emailSentByDay === 'object' ? parsed.emailSentByDay : {},
        aiUsageByDay:
          parsed.aiUsageByDay && typeof parsed.aiUsageByDay === 'object' ? parsed.aiUsageByDay : {},
        analytics: {
          totalLogins: parsed.analytics?.totalLogins ?? 0,
          recipeViews: parsed.analytics?.recipeViews ?? {},
          whatsappReferralShares: parsed.analytics?.whatsappReferralShares ?? 0,
          daily: parsed.analytics?.daily ?? {},
        },
      };
      // Garante que existe ao menos um admin válido
      if (!merged.users.some((u) => u.role === 'admin')) {
        merged.users.unshift(def.users[0]);
      }
      dbCache = merged;
      return merged;
    } catch {
      try {
        fs.copyFileSync(DB_FILE, `${DB_FILE}.corrupt-${Date.now()}.bak`);
      } catch {
        /* ignora falha de backup */
      }
    }
  }
  const initial = defaultDatabase();
  dbCache = initial;
  saveDb(initial);
  return initial;
}

export function saveDb(db: Database): void {
  dbCache = db;
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, DB_FILE);
  try {
    fs.chmodSync(DB_FILE, 0o600);
  } catch {
    /* ignora */
  }
}

export function touchDailyMetric(db: Database, field: keyof DailyMetric): void {
  const day = todayISO();
  if (!db.analytics.daily[day]) {
    db.analytics.daily[day] = { logins: 0, recipeViews: 0, productClicks: 0, referralShares: 0 };
  }
  db.analytics.daily[day][field] += 1;
  // Mantém no máximo 60 dias recentes
  const keys = Object.keys(db.analytics.daily).sort();
  if (keys.length > 60) {
    for (const oldKey of keys.slice(0, keys.length - 60)) {
      delete db.analytics.daily[oldKey];
    }
  }
}

const MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

export function saveUploadedImage(prefix: string, dataUrl: string): string {
  const match = /^data:(image\/[a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl.trim());
  if (!match) {
    throw new Error('Formato de imagem inválido. Use PNG, JPG, WebP ou GIF.');
  }
  const mime = match[1].toLowerCase();
  const ext = MIME_EXT[mime];
  if (!ext) {
    throw new Error('Tipo de imagem não suportado. Envie PNG, JPG, WebP ou GIF.');
  }
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (buffer.length === 0 || buffer.length > 5 * 1024 * 1024) {
    throw new Error('A imagem deve ter no máximo 5 MB.');
  }
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 60);
  const filename = `${safePrefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(UPLOADS_DIR, filename), buffer);
  return `/uploads/${filename}`;
}

export function deleteUploadedFileIfLocal(url: string | undefined): void {
  if (!url || !url.startsWith('/uploads/')) return;
  const base = path.basename(url);
  const full = path.join(UPLOADS_DIR, base);
  try {
    if (fs.existsSync(full)) fs.unlinkSync(full);
  } catch {
    /* ignora */
  }
}
