import assert from 'node:assert/strict';
import { describe, it } from 'vitest';

import {
  ATTEMPT_RECORD_VERSION,
  AttemptLifecycleError,
  InMemoryAttemptPersistence,
  LocalStorageAttemptPersistence,
  TransactionAttemptTracker,
  isAttemptLifecycleError,
  type AttemptTrackerPolicy,
  type CanonicalAttemptStatus,
  type TransactionAttempt,
} from '../src/index.ts';

const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
const SIGNER = 'GBUSPACRAZBIXDMCLR6QH7JPWRFLYY3IS6ML3SGZGKUM3Y5HJ2WIUSTG';
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const TX_HASH = 'c'.repeat(64);

class FakeStorage implements Storage {
  private readonly values = new Map<string, string>();

  get length(): number {
    return this.values.size;
  }

  clear(): void {
    this.values.clear();
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  dump(): string {
    return [...this.values.entries()].map(([key, value]) => `${key}=${value}`).join('\n');
  }
}

function makePolicy(now: () => number, staleAfterMs = 60_000): AttemptTrackerPolicy {
  return {
    supportedNetworkPassphrases: [TESTNET_PASSPHRASE],
    supportedAssets: ['XLM'],
    now,
    staleAfterMs,
  };
}

function startInput(overrides: Record<string, unknown> = {}) {
  return {
    intentId: 'intent-fixture-0001',
    provider: 'freighter' as const,
    signerAddress: SIGNER,
    networkPassphrase: TESTNET_PASSPHRASE,
    asset: 'XLM',
    displayedIntentHash: HASH_A,
    preparedIntentHash: HASH_A,
    ...overrides,
  };
}

function expectCode(error: unknown, code: string): true {
  assert.equal(isAttemptLifecycleError(error), true);
  assert.equal((error as AttemptLifecycleError).code, code);
  return true;
}

describe('PACT-060 transaction attempt lifecycle and resume', () => {
  it('tracks success through preparation, signing, submission and confirmation', async () => {
    let now = 1_700_000_000_000;
    const persistence = new InMemoryAttemptPersistence();
    const tracker = new TransactionAttemptTracker(persistence, makePolicy(() => now));

    const prepared = await tracker.startAttempt(startInput());
    assert.equal(prepared.version, ATTEMPT_RECORD_VERSION);
    assert.equal(prepared.status, 'prepared');
    assert.equal(prepared.attempts, 0);

    now += 10;
    const signing = await tracker.beginSigning(prepared.intentId);
    assert.equal(signing.status, 'signing');

    now += 10;
    const submitting = await tracker.beginSubmission(prepared.intentId);
    assert.equal(submitting.status, 'submitting');
    assert.equal(submitting.attempts, 1);

    now += 10;
    const confirmed = await tracker.markConfirmed(prepared.intentId, {
      transactionHash: TX_HASH,
      ledger: 42,
    });
    assert.equal(confirmed.status, 'confirmed');
    assert.equal(confirmed.transactionHash, TX_HASH);
    assert.equal(confirmed.ledger, 42);
    assert.equal(confirmed.errorCode, null);

    // Recovery is idempotent for the same confirmed outcome.
    const same = await tracker.markConfirmed(prepared.intentId, {
      transactionHash: TX_HASH,
      ledger: 42,
    });
    assert.equal(same.transactionHash, TX_HASH);
  });

  it('rejects duplicate submission and conflicting terminal outcomes', async () => {
    const tracker = new TransactionAttemptTracker(
      new InMemoryAttemptPersistence(),
      makePolicy(() => 1_700_000_000_000),
    );
    await tracker.startAttempt(startInput());
    await tracker.beginSigning('intent-fixture-0001');
    await tracker.beginSubmission('intent-fixture-0001');

    await assert.rejects(
      tracker.beginSubmission('intent-fixture-0001'),
      (error: unknown) => expectCode(error, 'DUPLICATE_SUBMISSION'),
    );

    await tracker.markConfirmed('intent-fixture-0001', { transactionHash: TX_HASH, ledger: 7 });
    await assert.rejects(
      tracker.markConfirmed('intent-fixture-0001', {
        transactionHash: 'd'.repeat(64),
        ledger: 7,
      }),
      (error: unknown) => expectCode(error, 'STALE_ATTEMPT'),
    );
    await assert.rejects(
      tracker.beginSubmission('intent-fixture-0001'),
      (error: unknown) => expectCode(error, 'INVALID_TRANSITION'),
    );
  });

  it('keeps a user rejection retryable only through an explicit prepareRetry', async () => {
    let now = 1_700_000_000_000;
    const tracker = new TransactionAttemptTracker(
      new InMemoryAttemptPersistence(),
      makePolicy(() => now),
    );
    await tracker.startAttempt(startInput());
    await tracker.beginSigning('intent-fixture-0001');
    const failed = await tracker.markFailed('intent-fixture-0001', 'USER_REJECTED');
    assert.equal(failed.status, 'failed');
    assert.equal(failed.errorCode, 'USER_REJECTED');
    assert.equal(failed.transactionHash, null);

    await assert.rejects(
      tracker.beginSigning('intent-fixture-0001'),
      (error: unknown) => expectCode(error, 'INVALID_TRANSITION'),
    );
    await assert.rejects(
      tracker.prepareRetry('intent-fixture-0001', {
        displayedIntentHash: HASH_A,
        preparedIntentHash: HASH_B,
      }),
      (error: unknown) => expectCode(error, 'INTENT_MISMATCH'),
    );

    now += 100;
    const retry = await tracker.prepareRetry('intent-fixture-0001', {
      displayedIntentHash: HASH_B,
      preparedIntentHash: HASH_B,
    });
    assert.equal(retry.status, 'prepared');
    assert.equal(retry.canonicalHash, HASH_B);
    assert.equal(retry.errorCode, null);

    await tracker.beginSigning('intent-fixture-0001');
    const secondSubmit = await tracker.beginSubmission('intent-fixture-0001');
    assert.equal(secondSubmit.attempts, 1);
    const confirmed = await tracker.markConfirmed('intent-fixture-0001', {
      transactionHash: TX_HASH,
      ledger: 9,
    });
    assert.equal(confirmed.status, 'confirmed');
  });

  it('resumes after a tab close through read-only canonical status checks only', async () => {
    const storage = new FakeStorage();
    let now = 1_700_000_000_000;
    const firstSession = new TransactionAttemptTracker(
      new LocalStorageAttemptPersistence({ storage }),
      makePolicy(() => now, 600_000),
    );
    await firstSession.startAttempt(startInput());
    await firstSession.beginSigning('intent-fixture-0001');
    await firstSession.beginSubmission('intent-fixture-0001');

    // New tracker instance simulates reopening the tab with persisted metadata.
    const secondSession = new TransactionAttemptTracker(
      new LocalStorageAttemptPersistence({ storage }),
      makePolicy(() => now, 600_000),
    );
    assert.equal(typeof (secondSession as unknown as { submit?: unknown }).submit, 'undefined');

    const checked: TransactionAttempt[] = [];
    const result = await secondSession.resumeAttempt('intent-fixture-0001', async (attempt) => {
      checked.push(attempt);
      return { status: 'confirmed', transactionHash: TX_HASH, ledger: 123 };
    });
    assert.equal(checked.length, 1);
    assert.equal(checked[0]?.attempts, 1);
    assert.equal(result.resumed, true);
    assert.equal(result.attempt.status, 'confirmed');
    assert.equal(result.attempt.transactionHash, TX_HASH);
    assert.equal(result.attempt.ledger, 123);

    const persisted = await new LocalStorageAttemptPersistence({ storage }).load(
      'intent-fixture-0001',
    );
    assert.equal(persisted?.status, 'confirmed');
    assert.equal(persisted?.transactionHash, TX_HASH);
  });

  it('does not resubmit when canonical status is pending, failed, or missing', async () => {
    const cases: Array<{
      canonical: CanonicalAttemptStatus;
      expectedStatus: string;
      expectedError: string | null;
    }> = [
      { canonical: { status: 'pending' }, expectedStatus: 'submitting', expectedError: null },
      {
        canonical: { status: 'failed', errorCode: 'tx_failed' },
        expectedStatus: 'failed',
        expectedError: 'TX_FAILED',
      },
      {
        canonical: { status: 'not_found' },
        expectedStatus: 'unknown',
        expectedError: 'CANONICAL_STATUS_MISSING',
      },
    ];

    for (const [index, entry] of cases.entries()) {
      const tracker = new TransactionAttemptTracker(
        new InMemoryAttemptPersistence(),
        makePolicy(() => 1_700_000_000_000),
      );
      const intentId = `intent-resume-${index}`;
      await tracker.startAttempt(startInput({ intentId }));
      await tracker.beginSigning(intentId);
      await tracker.beginSubmission(intentId);
      const previous = await tracker.getAttempt(intentId);
      const result = await tracker.resumeAttempt(intentId, async () => entry.canonical);
      assert.equal(result.attempt.status, entry.expectedStatus);
      assert.equal(result.attempt.errorCode, entry.expectedError);
      assert.equal(result.attempt.attempts, previous?.attempts);
      assert.equal(result.attempt.transactionHash, null);
    }
  });

  it('resolves a closed prepared or signing attempt without moving funds', async () => {
    const tracker = new TransactionAttemptTracker(
      new InMemoryAttemptPersistence(),
      makePolicy(() => 1_700_000_000_000),
    );
    await tracker.startAttempt(startInput({ intentId: 'intent-prepared' }));
    await tracker.beginSigning('intent-prepared');
    const result = await tracker.resumeAttempt('intent-prepared', async () => ({
      status: 'not_found',
    }));
    assert.equal(result.attempt.status, 'failed');
    assert.equal(result.attempt.errorCode, 'NOT_SUBMITTED');
    assert.equal(result.attempt.attempts, 0);
  });

  it('marks stale unresolved attempts explicitly and never clears them on a failed check', async () => {
    let now = 1_700_000_000_000;
    const tracker = new TransactionAttemptTracker(
      new InMemoryAttemptPersistence(),
      makePolicy(() => now, 1_000),
    );
    await tracker.startAttempt(startInput());
    await tracker.beginSigning('intent-fixture-0001');
    await tracker.beginSubmission('intent-fixture-0001');
    now += 5_000;

    const stale = await tracker.resumeAttempt('intent-fixture-0001', async () => ({
      status: 'not_found',
    }));
    assert.equal(stale.stale, true);
    assert.equal(stale.attempt.stale, true);
    assert.equal(stale.attempt.status, 'unknown');
    assert.equal(stale.attempt.errorCode, 'CANONICAL_STATUS_MISSING');

    const unavailable = await tracker.resumeAttempt('intent-fixture-0001', async () => {
      throw new Error('RPC unavailable');
    });
    assert.equal(unavailable.resumed, false);
    assert.equal(unavailable.stale, true);
    assert.equal(unavailable.attempt.status, 'unknown');
    assert.equal(unavailable.attempt.errorCode, 'STATUS_UNAVAILABLE');

    const confirmed = await tracker.resumeAttempt('intent-fixture-0001', async () => ({
      status: 'confirmed',
      transactionHash: TX_HASH,
      ledger: 55,
    }));
    assert.equal(confirmed.stale, false);
    assert.equal(confirmed.attempt.stale, false);
    assert.equal(confirmed.attempt.status, 'confirmed');
  });

  it('fails closed on malformed canonical responses and conflicting transaction hashes', async () => {
    const tracker = new TransactionAttemptTracker(
      new InMemoryAttemptPersistence(),
      makePolicy(() => 1_700_000_000_000),
    );
    await tracker.startAttempt(startInput({ intentId: 'intent-malformed' }));
    await tracker.beginSigning('intent-malformed');
    await tracker.beginSubmission('intent-malformed');
    const malformed = await tracker.resumeAttempt(
      'intent-malformed',
      async () => ({ status: 'confirmed', transactionHash: 'not-a-hash', ledger: 2 }) as CanonicalAttemptStatus,
    );
    assert.equal(malformed.attempt.status, 'unknown');
    assert.equal(malformed.attempt.errorCode, 'MALFORMED_CANONICAL_STATUS');
    assert.equal(malformed.resumed, false);

    const conflictTracker = new TransactionAttemptTracker(
      new InMemoryAttemptPersistence(),
      makePolicy(() => 1_700_000_000_000),
    );
    await conflictTracker.startAttempt(startInput({ intentId: 'intent-conflict' }));
    await conflictTracker.beginSigning('intent-conflict');
    await conflictTracker.beginSubmission('intent-conflict');
    await conflictTracker.markUnknown('intent-conflict', 'NETWORK_AMBIGUOUS');
    const conflict = await conflictTracker.resumeAttempt('intent-conflict', async () => ({
      status: 'confirmed',
      transactionHash: TX_HASH,
      ledger: 3,
    }));
    assert.equal(conflict.attempt.status, 'confirmed');
    assert.equal(conflict.attempt.transactionHash, TX_HASH);
  });

  it('rejects unsupported networks, assets, providers, and mismatched intents before persistence', async () => {
    const persistence = new InMemoryAttemptPersistence();
    const tracker = new TransactionAttemptTracker(
      persistence,
      makePolicy(() => 1_700_000_000_000),
    );

    await assert.rejects(
      tracker.startAttempt(startInput({ networkPassphrase: 'Public Global Stellar Network ; September 2015' })),
      (error: unknown) => expectCode(error, 'UNSUPPORTED_NETWORK'),
    );
    await assert.rejects(
      tracker.startAttempt(startInput({ asset: 'USDC:GUNAVAILABLEASSET' })),
      (error: unknown) => expectCode(error, 'UNSUPPORTED_ASSET'),
    );
    await assert.rejects(
      tracker.startAttempt(startInput({ provider: 'unknown' as 'freighter' })),
      (error: unknown) => expectCode(error, 'UNSUPPORTED_PROVIDER'),
    );
    await assert.rejects(
      tracker.startAttempt(startInput({ displayedIntentHash: HASH_A, preparedIntentHash: HASH_B })),
      (error: unknown) => expectCode(error, 'INTENT_MISMATCH'),
    );
    await assert.rejects(
      tracker.startAttempt(startInput({ signerAddress: 'not-an-address' })),
      (error: unknown) => expectCode(error, 'INVALID_REQUEST'),
    );
    assert.deepEqual(await tracker.listAttempts(), []);
  });

  it('persists only allow-listed public metadata and ignores malformed records', async () => {
    const storage = new FakeStorage();
    const persistence = new LocalStorageAttemptPersistence({ storage });
    const now = 1_700_000_000_000;
    const tracker = new TransactionAttemptTracker(persistence, makePolicy(() => now));

    const attempt = await tracker.startAttempt(startInput());
    const polluted = {
      ...attempt,
      signedXdr: 'AAAA-signed-secret-material',
      unsignedXdr: 'AAAA-unsigned',
      seed: 'S' + 'A'.repeat(55),
      privateTerms: 'private agreement text',
    } as TransactionAttempt;
    await persistence.save(polluted);

    const dump = storage.dump();
    assert.doesNotMatch(dump, /signedXdr|unsignedXdr|seed|privateTerms|signed-secret/);
    assert.match(dump, /intent-fixture-0001/);

    storage.setItem('pactum.attempts.v1:broken', '{not-json');
    storage.setItem(
      'pactum.attempts.v1:future',
      JSON.stringify({ ...attempt, intentId: 'future', version: 'pact-060.v2' }),
    );
    const listed = await persistence.list();
    assert.deepEqual(listed.map((item) => item.intentId), ['intent-fixture-0001']);

    await persistence.remove('intent-fixture-0001');
    assert.equal(await persistence.load('intent-fixture-0001'), null);
  });

  it('checks only unresolved attempts in resumeAll and ignores terminal records', async () => {
    const tracker = new TransactionAttemptTracker(
      new InMemoryAttemptPersistence(),
      makePolicy(() => 1_700_000_000_000),
    );
    for (const intentId of ['intent-done', 'intent-open']) {
      await tracker.startAttempt(startInput({ intentId }));
      await tracker.beginSigning(intentId);
      await tracker.beginSubmission(intentId);
    }
    await tracker.markConfirmed('intent-done', { transactionHash: TX_HASH, ledger: 1 });

    const checked: string[] = [];
    const results = await tracker.resumeAll(async (attempt) => {
      checked.push(attempt.intentId);
      return { status: 'pending' };
    });
    assert.deepEqual(checked, ['intent-open']);
    assert.equal(results.length, 1);
    assert.equal(results[0]?.attempt.intentId, 'intent-open');
    assert.equal(results[0]?.attempt.status, 'submitting');
  });
});
