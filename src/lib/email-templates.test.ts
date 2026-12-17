import { describe, expect, it } from 'vitest';
import {
  EMAIL_TEMPLATE_META,
  EMAIL_TEMPLATE_TYPES,
  buildSimpleTemplateEmail,
  getAllEmailTemplatesState,
  renderPreviewForType,
} from '../../server/mailer';
import type { AppSettings, EmailTemplateType } from '../../server/types';

const settings = { updatedAt: '', officialSiteUrl: 'https://www.congelafit.com.br' } as AppSettings;
const NEW: EmailTemplateType[] = ['announcement', 'activation_day1', 'activation_day3', 'activation_day6'];

describe('modelos de e-mail da fila e da ativação', () => {
  it('todos os tipos têm descrição, variáveis e prévia', () => {
    for (const t of EMAIL_TEMPLATE_TYPES) {
      expect(EMAIL_TEMPLATE_META[t].label.length).toBeGreaterThan(3);
      expect(EMAIL_TEMPLATE_META[t].variables.length).toBeGreaterThan(0);
    }
    const state = getAllEmailTemplatesState({ settings, loginUrl: 'https://app.exemplo.com' });
    expect(state.map((s) => s.type)).toEqual([...EMAIL_TEMPLATE_TYPES]);
  });

  it.each(NEW)('%s: monta o e-mail com nome, link do primeiro acesso e sem variável sobrando', (type) => {
    const mail = buildSimpleTemplateEmail({
      type,
      to: 'maria@exemplo.com',
      name: 'Maria <b>Silva</b>',
      loginUrl: 'https://app.exemplo.com',
      settings,
    });
    expect(mail.subject.length).toBeGreaterThan(10);
    expect(mail.subject).not.toContain('{{');
    expect(mail.html).not.toMatch(/\{\{/);
    expect(mail.html).toContain('href="https://app.exemplo.com/#/comecar"');
    expect(mail.html).toContain('Maria &lt;b&gt;Silva&lt;/b&gt;'); // nome escapado: sem HTML injetado
    expect(mail.html).not.toContain('<b>Silva</b>');
    expect(mail.text).toContain('Maria');
  });

  it('o lembrete do dia 6 não fala em garantia nem reembolso', () => {
    const mail = buildSimpleTemplateEmail({ type: 'activation_day6', to: 'a@b.com', name: 'Ana', loginUrl: 'https://app.exemplo.com', settings });
    expect(`${mail.subject} ${mail.text}`).not.toMatch(/garantia|reembols|devolu/i);
  });

  it('o modelo editado pelo admin vale para o disparo', () => {
    const custom = {
      ...settings,
      emailTemplates: { announcement: { subject: 'Olá {{name}}!', html: '<p>Oi {{name}} <a href="{{startUrl}}">ir</a></p>', updatedAt: '' } },
    } as AppSettings;
    const mail = buildSimpleTemplateEmail({ type: 'announcement', to: 'a@b.com', name: 'Ana', loginUrl: 'https://app.exemplo.com', settings: custom });
    expect(mail.subject).toBe('Olá Ana!');
    expect(mail.html).toContain('Oi Ana');
  });

  it('a prévia do painel funciona para os novos tipos', () => {
    for (const type of NEW) {
      const p = renderPreviewForType({ type, settings, loginUrl: 'https://app.exemplo.com' });
      expect(p.html).toContain('Maria Silva');
    }
  });

  it('nenhum modelo de e-mail padrão nem a logo do cabeçalho contêm PREMIUM', () => {
    for (const type of EMAIL_TEMPLATE_TYPES) {
      const p = renderPreviewForType({ type, settings, loginUrl: 'https://app.exemplo.com' });
      expect(p.subject).not.toMatch(/premium/i);
      expect(p.html).not.toMatch(/premium/i);
      expect(p.text).not.toMatch(/premium/i);
      expect(p.html).toContain('CONGELA');
      expect(p.html).toContain('FIT');
    }
  });
});
