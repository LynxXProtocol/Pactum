/**
 * PACT-063 — serialized, approval-bound Soroban submission coordination.
 *
 * The adapter owns Stellar-specific RPC/XDR work. This module owns the
 * concurrency boundary: one submission at a time per source account, fresh
 * sequence/simulation on retry, and renewed approval when economic intent
 * changes. It deliberately never persists signed transaction material.
 */

export interface SubmissionSimulation<TTransaction> {
  transaction: TTransaction;
  /** Unix epoch milliseconds after which this simulation must not be used. */
  expiresAt: number;
  /** Stable hash of the canonical economic intent shown to the user. */
  economicIntentHash: string;
}

export interface SubmissionAdapter<TIntent, TTransaction, TSigned, TApproval, TResult> {
  getSequence(account: string): Promise<string | number>;
  simulate(
    account: string,
    sequence: string | number,
    intent: TIntent,
  ): Promise<SubmissionSimulation<TTransaction>>;
  /** Must present/obtain explicit user approval for this exact economic intent. */
  approve(simulation: SubmissionSimulation<TTransaction>): Promise<TApproval>;
  sign(
    transaction: TTransaction,
    approval: TApproval,
  ): Promise<TSigned>;
  submit(signed: TSigned): Promise<TResult>;
  isSequenceConflict(error: unknown): boolean;
  isSimulationExpired(error: unknown): boolean;
}

export interface SubmissionOptions {
  /** Number of fresh-sequence rebuild attempts after the initial attempt. */
  maxRetries?: number;
  now?: () => number;
}

export class SubmissionRetryExhaustedError extends Error {
  readonly attempts: number;
  readonly reason: 'sequence-contention' | 'simulation-expired';

  constructor(attempts: number, reason: SubmissionRetryExhaustedError['reason']) {
    super(`Soroban submission could not complete after ${attempts} attempts (${reason}).`);
    this.name = 'SubmissionRetryExhaustedError';
    this.attempts = attempts;
    this.reason = reason;
  }
}

/** A process-wide queue also coordinates separate coordinator instances. */
const accountTails = new Map<string, Promise<void>>();

async function withAccountLock<T>(account: string, action: () => Promise<T>): Promise<T> {
  const key = account.trim().toUpperCase();
  if (!key) throw new Error('A source account is required for submission.');
  const previous = accountTails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const turn = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => turn);
  accountTails.set(key, tail);
  await previous;
  try {
    return await action();
  } finally {
    release();
    if (accountTails.get(key) === tail) accountTails.delete(key);
  }
}

/**
 * Runs a single-account submission under a sequence lock.
 *
 * A rebuilt simulation with the same economicIntentHash may reuse the
 * approval; a changed hash always invokes approve again before signing.
 * Sequence conflicts and expired simulations are the only retryable failures.
 */
export async function submitWithSequenceReconciliation<
  TIntent,
  TTransaction,
  TSigned,
  TApproval,
  TResult,
>(
  account: string,
  intent: TIntent,
  adapter: SubmissionAdapter<TIntent, TTransaction, TSigned, TApproval, TResult>,
  options: SubmissionOptions = {},
): Promise<TResult> {
  return withAccountLock(account, async () => {
    const maxRetries = Math.max(0, Math.floor(options.maxRetries ?? 2));
    const now = options.now ?? Date.now;
    let previousHash: string | undefined;
    let approval: TApproval | undefined;
    let lastReason: SubmissionRetryExhaustedError['reason'] = 'sequence-contention';

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      try {
        const sequence = await adapter.getSequence(account);
        const simulation = await adapter.simulate(account, sequence, intent);

        if (
          !simulation.economicIntentHash ||
          !Number.isFinite(simulation.expiresAt) ||
          simulation.expiresAt <= now()
        ) {
          lastReason = 'simulation-expired';
          if (attempt === maxRetries) {
            throw new SubmissionRetryExhaustedError(attempt + 1, lastReason);
          }
          continue;
        }

        if (previousHash !== simulation.economicIntentHash || approval === undefined) {
          approval = await adapter.approve(simulation);
          previousHash = simulation.economicIntentHash;
        }

        // Check freshness again after the potentially interactive approval.
        if (simulation.expiresAt <= now()) {
          lastReason = 'simulation-expired';
          if (attempt === maxRetries) {
            throw new SubmissionRetryExhaustedError(attempt + 1, lastReason);
          }
          continue;
        }

        const signed = await adapter.sign(simulation.transaction, approval);
        return await adapter.submit(signed);
      } catch (error) {
        if (error instanceof SubmissionRetryExhaustedError) throw error;
        const sequenceConflict = adapter.isSequenceConflict(error);
        const simulationExpired = adapter.isSimulationExpired(error);
        if (!sequenceConflict && !simulationExpired) throw error;

        lastReason = sequenceConflict ? 'sequence-contention' : 'simulation-expired';
        if (attempt === maxRetries) {
          throw new SubmissionRetryExhaustedError(attempt + 1, lastReason);
        }
        // A signed envelope is intentionally discarded; the next iteration
        // fetches a new sequence and rebuilds before any further signing.
      }
    }

    throw new SubmissionRetryExhaustedError(maxRetries + 1, lastReason);
  });
}
