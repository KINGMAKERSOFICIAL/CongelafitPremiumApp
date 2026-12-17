import { describe, expect, it } from 'vitest';
import { INSTALL_SNOOZE_DAYS, installPromptSnoozed, installSnoozeUntil } from './pwa';

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0);
const DAY = 86_400_000;

describe('aviso de instalação: soneca de 14 dias', () => {
  it('sem nada guardado, o aviso pode aparecer', () => {
    expect(installPromptSnoozed(null, NOW)).toBe(false);
    expect(installPromptSnoozed(undefined, NOW)).toBe(false);
    expect(installPromptSnoozed('', NOW)).toBe(false);
  });

  it('depois de fechar, fica quieto por 14 dias e volta depois disso', () => {
    const until = installSnoozeUntil(NOW);
    expect(until - NOW).toBe(INSTALL_SNOOZE_DAYS * DAY);
    expect(INSTALL_SNOOZE_DAYS).toBe(14);
    expect(installPromptSnoozed(String(until), NOW)).toBe(true);
    expect(installPromptSnoozed(String(until), NOW + 13 * DAY)).toBe(true);
    expect(installPromptSnoozed(String(until), NOW + 14 * DAY)).toBe(false);
    expect(installPromptSnoozed(String(until), NOW + 30 * DAY)).toBe(false);
  });

  it('valor estragado no aparelho não esconde o aviso para sempre', () => {
    expect(installPromptSnoozed('abc', NOW)).toBe(false);
    expect(installPromptSnoozed('NaN', NOW)).toBe(false);
    expect(installPromptSnoozed('-5', NOW)).toBe(false);
  });
});
