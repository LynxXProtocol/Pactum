/**
 * Pilot fee-sponsorship budget guard (PACT-386).
 *
 * The service key (oracle/indexer/relayer) pays Soroban fees on behalf of
 * users for sponsored actions. This module enforces operator-configured
 * spending/capacity caps so sponsorship cost is bounded and predictable.
 *
 * Design decisions:
 * - Budget enforcement is opt-in (`SPONSORSHIP_BUDGET_ENFORCED=true`). Existing
 *   deployments that do not opt in keep current behavior (no budget cap).
 * - When enforcement is enabled, config is fail-closed: missing/invalid caps
 *   throw at startup so sponsorship cannot run unlimited by accident.
 * - When an enforced cap is exhausted, callers receive a typed
 *   `SponsorshipExhaustedError` (HTTP 402 contract) so the user can self-pay
 *   or retry after reset; no silent drop.
 * - In-memory counters are process-local and reset on restart / at the next
 *   configured window. They are a safety cap, not a billing ledger. Operators
 *   should also monitor on-chain `fee_charged` totals (see deploy/payment-pacts).
 * - No secrets, no user data, no on-chain state.
 */

export const SPONSORSHIP_EXHAUSTED_CODE = 'SPONSORSHIP_EXHAUSTED' as const;

export type SponsorshipReason =
  | 'disabled'
  | 'misconfigured'
  | 'daily_tx_cap_reached'
  | 'monthly_tx_cap_reached'
  | 'monthly_stroops_cap_reached';

export interface SponsorshipCapSnapshot {
  metric:
    | 'maxSponsoredTxPerDay'
    | 'maxSponsoredTxPerMonth'
    | 'maxSponsoredStroopsPerMonth';
  limit: number;
  used: number;
}

export interface SponsorshipDecision {
  sponsored: boolean;
  reason?: SponsorshipReason;
  cap?: SponsorshipCapSnapshot;
  resetsAt?: string;
  selfPayAvailable: boolean;
}

export interface SponsorshipExhaustedErrorBody {
  error: {
    code: typeof SPONSORSHIP_EXHAUSTED_CODE;
    message: string;
    sponsorship: SponsorshipDecision;
  };
}

export interface SponsorshipBudgetConfig {
  /** When false, reserve() is a no-op (legacy behavior preserved). */
  enforced: boolean;
  /** When enforced, whether sponsorship is enabled at all. */
  enabled: boolean;
  maxSponsoredTxPerDay: number;
  maxSponsoredTxPerMonth: number;
  maxSponsoredStroopsPerMonth: number;
  /** For tests / deterministic windows. Defaults to Date.now. */
  now?: () => Date;
}

export class SponsorshipConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SponsorshipConfigurationError';
  }
}

export class SponsorshipExhaustedError extends Error {
  public readonly status = 402;

  public readonly code = SPONSORSHIP_EXHAUSTED_CODE;

  public readonly body: SponsorshipExhaustedErrorBody;

  constructor(decision: SponsorshipDecision) {
    super(SponsorshipExhaustedError.messageFor(decision));
    this.name = 'SponsorshipExhaustedError';
    this.body = {
      error: {
        code: SPONSORSHIP_EXHAUSTED_CODE,
        message: this.message,
        sponsorship: decision,
      },
    };
  }

  static messageFor(decision: SponsorshipDecision): string {
    if (decision.reason === 'disabled') {
      return 'Fee sponsorship is not enabled for this pilot environment. You can continue by paying the network fee from your own wallet when supported.';
    }
    if (decision.reason === 'misconfigured') {
      return 'Fee sponsorship is temporarily unavailable because the sponsorship budget is misconfigured. You can continue by paying the network fee from your own wallet when supported, or try again later.';
    }
    return "Pactum can't cover the network fee for this action right now because the pilot sponsorship limit has been reached. You can still continue by paying the network fee from your own wallet, or try again after the sponsorship budget resets.";
  }
}

function parseNonNegativeInt(name: string, raw: string | undefined): number {
  if (raw === undefined || raw === '') {
    throw new SponsorshipConfigurationError(`${name} is required when SPONSORSHIP_BUDGET_ENFORCED=true`);
  }
  if (!/^\d+$/.test(raw)) {
    throw new SponsorshipConfigurationError(`${name} must be a non-negative integer`);
  }
  return Number(raw);
}

export function loadSponsorshipBudgetConfig(
  env: NodeJS.ProcessEnv = process.env,
): SponsorshipBudgetConfig {
  const enforced = env.SPONSORSHIP_BUDGET_ENFORCED === 'true';
  if (!enforced) {
    return {
      enforced: false,
      enabled: true, // legacy behavior: sponsorship runs, but not budget-capped
      maxSponsoredTxPerDay: 0,
      maxSponsoredTxPerMonth: 0,
      maxSponsoredStroopsPerMonth: 0,
    };
  }
  return {
    enforced: true,
    enabled: env.SPONSORSHIP_ENABLED !== 'false',
    maxSponsoredTxPerDay: parseNonNegativeInt(
      'SPONSORSHIP_MAX_TX_PER_DAY',
      env.SPONSORSHIP_MAX_TX_PER_DAY,
    ),
    maxSponsoredTxPerMonth: parseNonNegativeInt(
      'SPONSORSHIP_MAX_TX_PER_MONTH',
      env.SPONSORSHIP_MAX_TX_PER_MONTH,
    ),
    maxSponsoredStroopsPerMonth: parseNonNegativeInt(
      'SPONSORSHIP_MAX_STROOPS_PER_MONTH',
      env.SPONSORSHIP_MAX_STROOPS_PER_MONTH,
    ),
  };
}

function utcDayKey(d: Date): string {
  return d.toISOString().slice(0, 10); // YYYY-MM-DD
}

function utcMonthKey(d: Date): string {
  return d.toISOString().slice(0, 7); // YYYY-MM
}

function nextUtcDay(d: Date): string {
  const next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));
  return next.toISOString();
}

function nextUtcMonth(d: Date): string {
  const next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
  return next.toISOString();
}

/**
 * Process-local sponsorship budget counter.
 *
 * It enforces configured caps. It does NOT persist usage across restarts; the
 * on-chain fee record remains the source of truth for actual spend. Operators
 * should set conservative caps and monitor real spend (deploy/payment-pacts).
 */
export class SponsorshipBudget {
  private dayKey = '';

  private monthKey = '';

  private txUsedToday = 0;

  private txUsedThisMonth = 0;

  private stroopsUsedThisMonth = 0;

  private readonly now: () => Date;

  constructor(private readonly config: SponsorshipBudgetConfig) {
    this.now = config.now ?? (() => new Date());
  }

  /** Current config (read-only snapshot). */
  getConfig(): Readonly<SponsorshipBudgetConfig> {
    return this.config;
  }

  /** Reserve one sponsored transaction, or throw a typed exhaustion error. */
  reserve(estimatedStroops = 0): SponsorshipDecision {
    const now = this.now();
    this.rollWindow(now);

    // Enforcement opt-in: preserve existing behavior unless explicitly enabled.
    if (!this.config.enforced) {
      return { sponsored: true, selfPayAvailable: true };
    }

    if (!this.config.enabled) {
      throw new SponsorshipExhaustedError({
        sponsored: false,
        reason: 'disabled',
        selfPayAvailable: true,
      });
    }

    if (this.txUsedToday >= this.config.maxSponsoredTxPerDay) {
      throw new SponsorshipExhaustedError({
        sponsored: false,
        reason: 'daily_tx_cap_reached',
        cap: {
          metric: 'maxSponsoredTxPerDay',
          limit: this.config.maxSponsoredTxPerDay,
          used: this.txUsedToday,
        },
        resetsAt: nextUtcDay(now),
        selfPayAvailable: true,
      });
    }

    if (this.txUsedThisMonth >= this.config.maxSponsoredTxPerMonth) {
      throw new SponsorshipExhaustedError({
        sponsored: false,
        reason: 'monthly_tx_cap_reached',
        cap: {
          metric: 'maxSponsoredTxPerMonth',
          limit: this.config.maxSponsoredTxPerMonth,
          used: this.txUsedThisMonth,
        },
        resetsAt: nextUtcMonth(now),
        selfPayAvailable: true,
      });
    }

    const projectedStroops = this.stroopsUsedThisMonth + Math.max(0, Math.floor(estimatedStroops));
    if (projectedStroops > this.config.maxSponsoredStroopsPerMonth) {
      throw new SponsorshipExhaustedError({
        sponsored: false,
        reason: 'monthly_stroops_cap_reached',
        cap: {
          metric: 'maxSponsoredStroopsPerMonth',
          limit: this.config.maxSponsoredStroopsPerMonth,
          used: this.stroopsUsedThisMonth,
        },
        resetsAt: nextUtcMonth(now),
        selfPayAvailable: true,
      });
    }

    this.txUsedToday += 1;
    this.txUsedThisMonth += 1;
    this.stroopsUsedThisMonth = projectedStroops;
    return { sponsored: true, selfPayAvailable: true };
  }

  /** Report actual fee charged after a sponsored tx completes (best-effort). */
  recordActualStroops(actualStroops: number): void {
    if (!this.config.enforced || !this.config.enabled) return;
    this.rollWindow(this.now());
    const actual = Math.max(0, Math.floor(actualStroops));
    // reserve() already counted an estimate; adjust upward if actual was higher.
    if (actual > 0 && this.stroopsUsedThisMonth === 0) {
      this.stroopsUsedThisMonth = actual;
    } else if (actual > 0) {
      // Keep the max of estimate and actual to avoid under-counting.
      this.stroopsUsedThisMonth = Math.max(this.stroopsUsedThisMonth, actual);
    }
  }

  snapshot(): {
    enforced: boolean;
    enabled: boolean;
    txUsedToday: number;
    txUsedThisMonth: number;
    stroopsUsedThisMonth: number;
    window: { day: string; month: string };
    caps: Pick<
      SponsorshipBudgetConfig,
      'maxSponsoredTxPerDay' | 'maxSponsoredTxPerMonth' | 'maxSponsoredStroopsPerMonth'
    >;
  } {
    this.rollWindow(this.now());
    return {
      enforced: this.config.enforced,
      enabled: this.config.enabled,
      txUsedToday: this.txUsedToday,
      txUsedThisMonth: this.txUsedThisMonth,
      stroopsUsedThisMonth: this.stroopsUsedThisMonth,
      window: { day: this.dayKey, month: this.monthKey },
      caps: {
        maxSponsoredTxPerDay: this.config.maxSponsoredTxPerDay,
        maxSponsoredTxPerMonth: this.config.maxSponsoredTxPerMonth,
        maxSponsoredStroopsPerMonth: this.config.maxSponsoredStroopsPerMonth,
      },
    };
  }

  private rollWindow(now: Date): void {
    const day = utcDayKey(now);
    const month = utcMonthKey(now);
    if (this.dayKey !== day) {
      this.dayKey = day;
      this.txUsedToday = 0;
    }
    if (this.monthKey !== month) {
      this.monthKey = month;
      this.txUsedThisMonth = 0;
      this.stroopsUsedThisMonth = 0;
    }
  }
}

/**
 * Build a budget from env. Returns a disabled budget when sponsorship is not
 * enabled. Throws SponsorshipConfigurationError only when explicitly enabled
 * but misconfigured (so callers can fail closed).
 */
export function createSponsorshipBudgetFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): SponsorshipBudget {
  const config = loadSponsorshipBudgetConfig(env);
  return new SponsorshipBudget(config);
}
