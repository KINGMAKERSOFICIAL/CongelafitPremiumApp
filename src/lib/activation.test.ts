import { describe, expect, it } from 'vitest';
import { computeActivation, type ActivationMember } from '../../server/activation';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-17T12:00:00Z');
const iso = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString();

const member = (o: Partial<ActivationMember> = {}): ActivationMember => ({
  status: 'active',
  createdAt: iso(10),
  loginCount: 1,
  firstWeekBuiltAt: null,
  plannedMealsCount: 0,
  ...o,
});

describe('ativação: montou a primeira semana em até 7 dias', () => {
  it('sem compradores ativos não inventa percentual', () => {
    const s = computeActivation([], NOW);
    expect(s).toMatchObject({ activeMembers: 0, builtWeek: 0, builtWithin7Days: 0, pctWithin7Days: null });
  });

  it('conta só quem tem acesso ativo (cancelados, reembolsados e pendentes ficam de fora)', () => {
    const s = computeActivation(
      [member(), member({ status: 'canceled' }), member({ status: 'refunded' }), member({ status: 'pending' })],
      NOW,
    );
    expect(s.activeMembers).toBe(1);
  });

  it('dentro do prazo: montou 3 dias depois da compra', () => {
    const s = computeActivation([member({ createdAt: iso(10), firstWeekBuiltAt: iso(7) })], NOW);
    expect(s.builtWeek).toBe(1);
    expect(s.builtWithin7Days).toBe(1);
    expect(s.pctWithin7Days).toBe(100);
  });

  it('montou, mas depois dos 7 dias: conta como ativado, não como "em até 7 dias"', () => {
    const s = computeActivation([member({ createdAt: iso(20), firstWeekBuiltAt: iso(2) })], NOW);
    expect(s.builtWeek).toBe(1);
    expect(s.builtWithin7Days).toBe(0);
  });

  it('quem montou antes de o evento existir (planner preenchido) conta como ativado, sem data', () => {
    const s = computeActivation([member({ plannedMealsCount: 6 })], NOW);
    expect(s.builtWeek).toBe(1);
    expect(s.builtWithin7Days).toBe(0);
    expect(s.missedWindow).toBe(0);
  });

  it('prazo estourado sem montar nada entra em "perdeu o prazo"; comprador novo ainda não', () => {
    const s = computeActivation([member({ createdAt: iso(10) }), member({ createdAt: iso(2) })], NOW);
    expect(s.missedWindow).toBe(1);
    expect(s.builtWeek).toBe(0);
  });

  it('conta quem nunca entrou no app e calcula o percentual sobre os ativos', () => {
    const s = computeActivation(
      [
        member({ loginCount: 0 }),
        member({ loginCount: 0 }),
        member({ firstWeekBuiltAt: iso(8), createdAt: iso(9) }),
        member({ firstWeekBuiltAt: iso(3), createdAt: iso(9) }),
      ],
      NOW,
    );
    expect(s.neverLoggedIn).toBe(2);
    expect(s.activeMembers).toBe(4);
    expect(s.builtWithin7Days).toBe(2);
    expect(s.pctWithin7Days).toBe(50);
  });
});
