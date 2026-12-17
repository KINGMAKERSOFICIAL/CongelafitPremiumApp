/**
 * Ativação: quantos compradores chegaram a montar a primeira semana, e quantos em até 7 dias
 * depois da compra. É o número que mostra se o app está sendo usado, não só instalado.
 */

export const ACTIVATION_WINDOW_DAYS = 7;

export interface ActivationMember {
  status: string;
  createdAt: string;
  loginCount: number;
  /** Primeira vez que montou a semana (evento `week_built`), se houver. */
  firstWeekBuiltAt: string | null;
  /** Refeições no planner da conta (cobre quem montou antes de o evento existir). */
  plannedMealsCount: number;
}

export interface ActivationStats {
  /** Compradores com acesso ativo. */
  activeMembers: number;
  /** Ativos que nunca entraram no app. */
  neverLoggedIn: number;
  /** Ativos que montaram a semana (evento ou planner preenchido). */
  builtWeek: number;
  /** Ativos que montaram a primeira semana em até 7 dias depois da compra. */
  builtWithin7Days: number;
  /** Ativos cujo prazo de 7 dias já passou sem montar a semana. */
  missedWindow: number;
  /** builtWithin7Days ÷ activeMembers, de 0 a 100 (null sem ativos). */
  pctWithin7Days: number | null;
}

export function computeActivation(members: readonly ActivationMember[], now: number = Date.now()): ActivationStats {
  const windowMs = ACTIVATION_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const active = members.filter((m) => m.status === 'active');
  let neverLoggedIn = 0;
  let builtWeek = 0;
  let builtWithin7Days = 0;
  let missedWindow = 0;

  for (const m of active) {
    if (!m.loginCount) neverLoggedIn += 1;
    const created = Date.parse(m.createdAt);
    const built = m.firstWeekBuiltAt ? Date.parse(m.firstWeekBuiltAt) : NaN;
    const didBuild = Number.isFinite(built) || m.plannedMealsCount > 0;
    if (didBuild) builtWeek += 1;
    if (Number.isFinite(built) && Number.isFinite(created) && built - created <= windowMs) builtWithin7Days += 1;
    else if (!didBuild && Number.isFinite(created) && now - created > windowMs) missedWindow += 1;
  }

  return {
    activeMembers: active.length,
    neverLoggedIn,
    builtWeek,
    builtWithin7Days,
    missedWindow,
    pctWithin7Days: active.length ? Math.round((builtWithin7Days / active.length) * 100) : null,
  };
}
