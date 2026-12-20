import { createHash, timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';

export type IntentScope = Readonly<{ actor: string; pactId: string; action: string }>;
export type CanonicalOutcome = Readonly<{
  transactionHash: string;
  ledger: number;
  outcome: 'confirmed' | 'failed';
}>;
export type IntentRecord = Readonly<{
  id: string;
  fingerprint: string;
  unsignedEnvelope: string;
  outcome: CanonicalOutcome | null;
}>;

/** These callbacks must be backed by real session/ownership and chain verification.
 * No route may create this service with request-supplied implementations. */
export interface IntentSecurityBoundary {
  authorize(principal: unknown, scope: IntentScope): Promise<void>;
  verifyUnsigned(scope: IntentScope, envelope: string): Promise<void>;
  verifyOutcome(scope: IntentScope, envelope: string, outcome: CanonicalOutcome): Promise<void>;
}

export class IntentStoreError extends Error {
  constructor(readonly code: 'INVALID_INPUT' | 'KEY_REUSED' | 'NOT_FOUND' | 'OUTCOME_CONFLICT') {
    super(code);
    this.name = 'IntentStoreError';
  }
}

function token(value: string, max: number): boolean {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    /^[A-Za-z0-9._:-]+$/.test(value) &&
    !/^S[A-Z2-7]{55}$/.test(value)
  );
}
function validate(scope: IntentScope, key: string): void {
  if (
    !token(scope.actor, 128) ||
    !token(scope.pactId, 128) ||
    !token(scope.action, 64) ||
    !token(key, 128)
  ) {
    throw new IntentStoreError('INVALID_INPUT');
  }
}
function fingerprint(scope: IntentScope, envelope: string): string {
  return createHash('sha256')
    .update(JSON.stringify(['pactum-intent-v1', scope.actor, scope.pactId, scope.action, envelope]))
    .digest('hex');
}
function equalHash(a: string, b: string): boolean {
  return (
    /^[a-f0-9]{64}$/.test(a) &&
    /^[a-f0-9]{64}$/.test(b) &&
    timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
  );
}

type IntentRow = { id: string; request_fingerprint: string; unsigned_envelope: string };
type OutcomeRow = { transaction_hash: string; ledger: string; outcome: 'confirmed' | 'failed' };

export class TransactionIntentStore {
  constructor(
    private readonly pool: Pool,
    private readonly security: IntentSecurityBoundary,
  ) {
    if (
      !security ||
      typeof security.authorize !== 'function' ||
      typeof security.verifyUnsigned !== 'function' ||
      typeof security.verifyOutcome !== 'function'
    ) {
      throw new IntentStoreError('INVALID_INPUT');
    }
  }

  async reserve(
    principal: unknown,
    scope: IntentScope,
    key: string,
    envelope: string,
  ): Promise<{ intent: IntentRecord; duplicate: boolean }> {
    scope = Object.freeze({ actor: scope.actor, pactId: scope.pactId, action: scope.action });
    validate(scope, key);
    await this.security.authorize(principal, scope);
    if (
      typeof envelope !== 'string' ||
      envelope.length === 0 ||
      envelope.length > 131072 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(envelope)
    ) {
      throw new IntentStoreError('INVALID_INPUT');
    }
    await this.security.verifyUnsigned(scope, envelope);
    const digest = fingerprint(scope, envelope);
    const inserted = await this.pool.query<IntentRow>(
      `INSERT INTO pact_transaction_intents (actor,pact_id,action,idempotency_key,request_fingerprint,unsigned_envelope)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (actor,pact_id,action,idempotency_key) DO NOTHING
       RETURNING id::text,request_fingerprint,unsigned_envelope`,
      [scope.actor, scope.pactId, scope.action, key, digest, envelope],
    );
    const row = inserted.rows[0] ?? (await this.findRow(scope, key));
    if (!row) throw new IntentStoreError('NOT_FOUND');
    if (!equalHash(row.request_fingerprint, digest)) throw new IntentStoreError('KEY_REUSED');
    return { intent: await this.toRecord(row), duplicate: inserted.rowCount === 0 };
  }

  async get(principal: unknown, scope: IntentScope, key: string): Promise<IntentRecord> {
    scope = Object.freeze({ actor: scope.actor, pactId: scope.pactId, action: scope.action });
    validate(scope, key);
    await this.security.authorize(principal, scope);
    const row = await this.findRow(scope, key);
    if (!row) throw new IntentStoreError('NOT_FOUND');
    return this.toRecord(row);
  }

  async recordOutcome(
    principal: unknown,
    scope: IntentScope,
    key: string,
    outcome: CanonicalOutcome,
  ): Promise<IntentRecord> {
    scope = Object.freeze({ actor: scope.actor, pactId: scope.pactId, action: scope.action });
    validate(scope, key);
    await this.security.authorize(principal, scope);
    if (
      !outcome ||
      !/^[a-f0-9]{64}$/.test(outcome.transactionHash) ||
      !Number.isSafeInteger(outcome.ledger) ||
      outcome.ledger <= 0 ||
      !['confirmed', 'failed'].includes(outcome.outcome)
    ) {
      throw new IntentStoreError('INVALID_INPUT');
    }
    outcome = Object.freeze({
      transactionHash: outcome.transactionHash,
      ledger: outcome.ledger,
      outcome: outcome.outcome,
    });
    const row = await this.findRow(scope, key);
    if (!row) throw new IntentStoreError('NOT_FOUND');
    await this.security.verifyOutcome(scope, row.unsigned_envelope, outcome);
    try {
      await this.pool.query(
        `INSERT INTO pact_transaction_outcomes (intent_id,transaction_hash,ledger,outcome) VALUES ($1,$2,$3,$4)
         ON CONFLICT DO NOTHING`,
        [row.id, outcome.transactionHash, outcome.ledger, outcome.outcome],
      );
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === '23505') {
        throw new IntentStoreError('OUTCOME_CONFLICT');
      }
      throw error;
    }
    const record = await this.toRecord(row);
    if (
      !record.outcome ||
      record.outcome.transactionHash !== outcome.transactionHash ||
      record.outcome.ledger !== outcome.ledger ||
      record.outcome.outcome !== outcome.outcome
    ) {
      throw new IntentStoreError('OUTCOME_CONFLICT');
    }
    return record;
  }

  private async findRow(scope: IntentScope, key: string): Promise<IntentRow | undefined> {
    const result = await this.pool.query<IntentRow>(
      `SELECT id::text,request_fingerprint,unsigned_envelope FROM pact_transaction_intents
       WHERE actor=$1 AND pact_id=$2 AND action=$3 AND idempotency_key=$4`,
      [scope.actor, scope.pactId, scope.action, key],
    );
    return result.rows[0];
  }
  private async toRecord(row: IntentRow): Promise<IntentRecord> {
    const result = await this.pool.query<OutcomeRow>(
      `SELECT transaction_hash,ledger::text,outcome FROM pact_transaction_outcomes WHERE intent_id=$1`,
      [row.id],
    );
    const outcome = result.rows[0];
    return Object.freeze({
      id: row.id,
      fingerprint: row.request_fingerprint,
      unsignedEnvelope: row.unsigned_envelope,
      outcome: outcome
        ? Object.freeze({
            transactionHash: outcome.transaction_hash,
            ledger: Number(outcome.ledger),
            outcome: outcome.outcome,
          })
        : null,
    });
  }
}
