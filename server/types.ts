import type { Recipe } from '../src/types.ts';

export type UserRole = 'admin' | 'member';
export type MemberStatus = 'active' | 'pending' | 'suspended' | 'refunded' | 'canceled';

export interface StoredUser {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  passwordSalt: string;
  role: UserRole;
  status: MemberStatus;
  needsPasswordSetup: boolean;
  mustChangePassword?: boolean;
  kiwifyOrderId?: string;
  kiwifySubscriptionId?: string;
  kiwifyProduct?: string;
  nextPaymentAt?: string;
  suspendedReason?: string;
  accessEmailSentAt?: string;
  accessEmailStatus?: 'sent' | 'failed' | 'outbox';
  accessEmailError?: string;
  affiliateLink?: string;
  /** Pediu para não receber avisos nem lembretes por e-mail (os e-mails de acesso continuam). */
  emailOptOut?: boolean;
  emailOptOutAt?: string;
  loginCount: number;
  lastLoginAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** Marmita cadastrada pelo administrador. A foto fica em `recipeImages` (mesma chave: o id da receita). */
export interface StoredCustomRecipe extends Recipe {
  custom: true;
  /** Oculta para os membros (continua guardada). */
  hidden?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RecipeImageOverride {
  url: string;
  mode: 'link' | 'upload';
  updatedAt: string;
}

export interface AffiliateProduct {
  id: string;
  title: string;
  description: string;
  category: string;
  priceLabel: string;
  imageUrl: string;
  affiliateUrl: string;
  badge?: string;
  active: boolean;
  clicks: number;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookLog {
  id: string;
  receivedAt: string;
  event: string;
  orderId: string;
  email: string;
  status: string;
  accepted: boolean;
  detail: string;
}

export type EmailTemplateType =
  | 'welcome'
  | 'reactivated'
  | 'reset'
  | 'suspended'
  | 'test'
  | 'announcement'
  | 'activation_day1'
  | 'activation_day3'
  | 'activation_day6';

/** Fila de disparos organizados: quanto, quando e se está rodando. */
export interface EmailQueueSettings {
  /** Máximo de e-mails por dia (todos os tipos, no horário de Brasília). */
  dailyLimit: number;
  /** Início da janela de envio, "HH:MM" (Brasília). */
  windowStart: string;
  /** Fim da janela de envio, "HH:MM" (Brasília). */
  windowEnd: string;
  /** Espalha os envios pela janela em vez de mandar tudo de uma vez. */
  spread: boolean;
  /** Pausa tudo: nada sai até a pessoa retomar. */
  paused: boolean;
  /** Lembretes automáticos de ativação (dia 1, 3 e 6). Desligado até o admin ligar. */
  activationEnabled: boolean;
}

export type EmailJobStatus = 'pending' | 'sent' | 'failed' | 'canceled';

export interface EmailJob {
  id: string;
  createdAt: string;
  userId: string;
  to: string;
  name: string;
  type: EmailTemplateType;
  /** Nome legível do disparo, ex.: "Aviso manual" ou "Ativação · dia 3". */
  campaign: string;
  status: EmailJobStatus;
  attempts: number;
  /** Não tentar antes disto (nova tentativa depois de uma falha). */
  nextTryAt?: string;
  sentAt?: string;
  error?: string;
}

export interface EmailTemplateOverride {
  subject: string;
  html: string;
  updatedAt: string;
}

export interface EmailLog {
  id: string;
  sentAt: string;
  to: string;
  name: string;
  type: EmailTemplateType;
  subject: string;
  provider: 'smtp' | 'resend' | 'outbox';
  status: 'sent' | 'failed' | 'outbox';
  error?: string;
}

export interface DailyMetric {
  logins: number;
  recipeViews: number;
  productClicks: number;
  referralShares: number;
}

export type EmailProviderMode = 'auto' | 'smtp' | 'resend' | 'outbox';

export interface AppSettings {
  officialSiteUrl?: string;
  appBaseUrl?: string;
  kiwifyWebhookToken: string;
  kiwifyCheckoutUrl: string;
  kiwifyAffiliateInviteUrl: string;
  // Comunicação direta com API Pública da Kiwify (OAuth 2.0)
  kiwifyClientId?: string;
  kiwifyClientSecretEnc?: string;
  kiwifyAccountId?: string;
  kiwifyProductId?: string;
  kiwifyLastSyncAt?: string;
  // Envio de e-mail com credenciais aos alunos
  emailProvider?: EmailProviderMode;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpUser?: string;
  smtpPassEnc?: string;
  resendApiKeyEnc?: string;
  emailFromName?: string;
  emailFromAddress?: string;
  sendSuspensionEmail?: boolean;
  emailTemplates?: Partial<Record<EmailTemplateType, EmailTemplateOverride>>;
  emailQueue?: Partial<EmailQueueSettings>;
  /** IA configurável pelo Admin (chaves criptografadas; ver server/ai.ts). */
  ai?: Partial<import('./ai.ts').AiSettings>;
  updatedAt: string;
}

export interface AnalyticsData {
  totalLogins: number;
  recipeViews: Record<string, number>;
  whatsappReferralShares: number;
  daily: Record<string, DailyMetric>;
}

export interface Database {
  users: StoredUser[];
  settings: AppSettings;
  recipeImages: Record<string, RecipeImageOverride>;
  affiliateProducts: AffiliateProduct[];
  /** Marmitas cadastradas no Admin (opcional: bancos antigos não têm). */
  customRecipes?: StoredCustomRecipe[];
  webhookLogs: WebhookLog[];
  emailLogs: EmailLog[];
  /** Fila de disparos organizados (opcional: bancos antigos não têm). */
  emailQueue?: EmailJob[];
  /** E-mails enviados por dia (dia de Brasília → quantidade), de todos os tipos. */
  emailSentByDay?: Record<string, number>;
  /** Perguntas ao assistente por dia (dia de Brasília → id da pessoa → quantidade). */
  aiUsageByDay?: Record<string, Record<string, number>>;
  analytics: AnalyticsData;
}
