import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  categorizeError,
  classifyAppError,
  createSupportReference,
  isSupportReference,
  MAX_READ_RETRIES,
  readRetryDelay,
  redactDiagnosticText,
  shouldRetryRead,
  toSupportDiagnostic,
} from './appErrors';
import { tagMoneyActionError } from './moneyAction';

const HASH = 'b'.repeat(64);
const REF = 'PCT-TEST-0001';
const read = { kind: 'read' as const, operation: 'Load agreements', supportReference: REF };
const money = { kind: 'money-action' as const, operation: 'Release funds', supportReference: REF };

function httpError(status: number, extra: Record<string, unknown> = {}) {
  return Object.assign(new Error(`HTTP ${status}`), { status, ...extra });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('categorizeError', () => {
  it.each([
    ['Soroban RPC request timed out', 'rpc'],
    ['sendTransaction returned TRY_AGAIN_LATER', 'rpc'],
    ['All RPC endpoints failed', 'rpc'],
    ['User declined access', 'provider'],
    ['Transaction signing was cancelled.', 'provider'],
    ['Freighter is not installed', 'provider'],
    ['Failed to fetch', 'unavailable'],
    ['Failed to fetch dynamically imported module: remoteEntry.js', 'unavailable'],
    ['HostError: Error(Contract, #8)', 'contract'],
    ['something odd', 'unknown'],
  ])('%s -> %s', (message, category) => {
    expect(categorizeError(new Error(message))).toBe(category);
  });

  it('reads HTTP status and API error codes', () => {
    expect(categorizeError(httpError(503))).toBe('unavailable');
    expect(categorizeError(httpError(429))).toBe('rpc');
    expect(categorizeError(httpError(422))).toBe('validation');
    expect(categorizeError(Object.assign(new Error('x'), { code: 'NETWORK' }))).toBe('unavailable');
    expect(
      categorizeError(Object.assign(new Error('Request was cancelled.'), { code: 'ABORTED' })),
    ).toBe('unknown');
  });

  it('treats any failure while the browser is offline as unavailable', () => {
    vi.stubGlobal('navigator', { onLine: false });
    expect(categorizeError(new Error('something odd'))).toBe('unavailable');
  });

  it('does not call a simulation that failed on the network a contract error', () => {
    const wrapped = Object.assign(new Error('Transaction simulation failed: Failed to fetch'), {
      name: 'SorobanSimulationError',
      decodedXdrError: { rawError: 'Failed to fetch' },
    });
    expect(categorizeError(wrapped)).toBe('unavailable');
    const contract = Object.assign(new Error('Dispute window expired'), {
      name: 'SorobanSimulationError',
      decodedXdrError: { rawError: 'HostError: Error(Contract, #8)' },
    });
    expect(categorizeError(contract)).toBe('contract');
  });

  it('accepts non-Error values', () => {
    expect(categorizeError('Failed to fetch')).toBe('unavailable');
    expect(categorizeError(null)).toBe('unknown');
    expect(categorizeError(42)).toBe('unknown');
  });
});

describe('read failures', () => {
  it('offers a safe retry for RPC and unavailable failures', () => {
    for (const error of [new Error('Soroban RPC timed out'), new Error('Failed to fetch')]) {
      const descriptor = classifyAppError(error, read);
      expect(descriptor.recovery).toBe('retry-read');
      expect(descriptor.nextStep).toMatch(/agreements are unchanged/);
    }
  });

  it('does not offer a retry that would fail the same way', () => {
    expect(classifyAppError(new Error('Error(Contract, #2)'), read)).toMatchObject({
      category: 'contract',
      recovery: 'none',
      message: 'Commitment not found',
    });
    expect(classifyAppError(httpError(400), read).recovery).toBe('none');
  });

  it('asks to reconnect the wallet for a provider failure', () => {
    expect(classifyAppError(new Error('Wallet is locked'), read).recovery).toBe('reconnect-wallet');
  });
});

describe('money-action failures', () => {
  it('reconciles when the transaction may be on the network', () => {
    for (const stage of ['submit', 'confirm'] as const) {
      const error = tagMoneyActionError(new Error('socket hang up'), {
        stage,
        txHash: HASH,
        validUntil: 1_900_000_000,
      });
      const descriptor = classifyAppError(error, money);
      expect(descriptor).toMatchObject({
        recovery: 'reconcile',
        title: 'Transaction status unknown',
        txHash: HASH,
        validUntil: 1_900_000_000,
      });
      expect(descriptor.nextStep).toMatch(/Do not sign a new transaction/);
    }
  });

  it('allows signing again when nothing left the browser', () => {
    for (const stage of ['prepare', 'sign'] as const) {
      const error = tagMoneyActionError(new Error('Soroban RPC timed out'), {
        stage,
        txHash: null,
        validUntil: null,
      });
      expect(classifyAppError(error, money).recovery).toBe('retry-action');
    }
  });

  it('allows signing again after the network refused or failed the transaction', () => {
    const refused = tagMoneyActionError(new Error('RPC submission error: ERROR'), {
      stage: 'rejected',
      txHash: HASH,
      validUntil: null,
    });
    expect(classifyAppError(refused, money).recovery).toBe('retry-action');
    const failedOnChain = tagMoneyActionError(
      Object.assign(new Error('Transaction execution failed'), { name: 'SorobanSimulationError' }),
      { stage: 'rejected', txHash: HASH, validUntil: null },
    );
    expect(classifyAppError(failedOnChain, money)).toMatchObject({
      category: 'contract',
      recovery: 'retry-action',
    });
  });

  it('separates a declined signature from a disconnected wallet', () => {
    expect(classifyAppError(new Error('User declined access'), money)).toMatchObject({
      recovery: 'retry-action',
      title: 'Signature cancelled',
    });
    expect(classifyAppError(new Error('Please connect your wallet'), money).recovery).toBe(
      'reconnect-wallet',
    );
  });

  it('fails safe when no stage was recorded', () => {
    expect(classifyAppError(new Error('socket hang up'), money).recovery).toBe('reconcile');
    expect(
      classifyAppError(new Error(`Transaction confirmation timed out. Hash: ${HASH}`), money),
    ).toMatchObject({ recovery: 'reconcile', txHash: HASH });
    expect(classifyAppError(new Error('Error(Contract, #8)'), money)).toMatchObject({
      recovery: 'none',
      message:
        'The Pactum contract rejected this action. It was not applied. Reason: Dispute window expired.',
    });
  });

  it('never repeats the raw error text in what the user sees', () => {
    const descriptor = classifyAppError(new Error('terms: deliver 40 units to Lagos'), money);
    expect(JSON.stringify(descriptor)).not.toContain('Lagos');
  });
});

describe('support references', () => {
  it('are short, unambiguous and unique', () => {
    const refs = new Set(Array.from({ length: 200 }, () => createSupportReference()));
    expect(refs.size).toBe(200);
    for (const ref of refs) {
      expect(isSupportReference(ref)).toBe(true);
      expect(ref).not.toMatch(/[ILOU]/);
    }
  });

  it('are new for each failure unless one is supplied', () => {
    const fresh = { kind: 'read' as const, operation: 'Load agreements' };
    const first = classifyAppError(new Error('x'), fresh).supportReference;
    expect(isSupportReference(first)).toBe(true);
    expect(classifyAppError(new Error('x'), fresh).supportReference).not.toBe(first);
    expect(classifyAppError(new Error('x'), read).supportReference).toBe(REF);
  });
});

describe('support diagnostics', () => {
  it('carry the reference and stage, but never the error text', () => {
    const secret = `S${'A'.repeat(55)}`;
    const error = tagMoneyActionError(
      Object.assign(new Error(`escrow terms: 900 XLM to project falcon ${secret}`), {
        status: 503,
        code: 'ECONNRESET',
      }),
      { stage: 'confirm', txHash: HASH, validUntil: null },
    );
    const diagnostic = toSupportDiagnostic(classifyAppError(error, money), error);
    expect(diagnostic).toMatchObject({
      supportReference: REF,
      stage: 'confirm',
      recovery: 'reconcile',
      operation: 'Release funds',
      txHash: HASH,
      errorName: 'Error',
      httpStatus: 503,
      errorCode: 'ECONNRESET',
    });
    const serialized = JSON.stringify(diagnostic);
    expect(serialized).not.toContain('escrow terms');
    expect(serialized).not.toContain('falcon');
    expect(serialized).not.toContain(secret);
  });

  it('drops a name or code that is not a plain identifier', () => {
    const error = Object.assign(new Error('x'), {
      name: 'Pay 900 XLM to falcon',
      code: 'terms: 900 XLM',
    });
    const diagnostic = toSupportDiagnostic(classifyAppError(error, money), error);
    expect(diagnostic.errorName).toBe('Error');
    expect(diagnostic.errorCode).toBeNull();
  });

  it('still caps redacted text', () => {
    expect(redactDiagnosticText('x'.repeat(1000)).length).toBeLessThanOrEqual(301);
  });
});

describe('read retry policy', () => {
  it('retries transient failures up to the limit', () => {
    const transient = new Error('Failed to fetch');
    expect(shouldRetryRead(0, transient)).toBe(true);
    expect(shouldRetryRead(MAX_READ_RETRIES - 1, transient)).toBe(true);
    expect(shouldRetryRead(MAX_READ_RETRIES, transient)).toBe(false);
  });

  it('does not retry failures a repeat cannot fix', () => {
    expect(shouldRetryRead(0, new Error('Error(Contract, #2)'))).toBe(false);
    expect(shouldRetryRead(0, new Error('User declined access'))).toBe(false);
    expect(shouldRetryRead(0, httpError(404))).toBe(false);
    expect(shouldRetryRead(0, httpError(403))).toBe(false);
  });

  it('retries rate limits and timeouts, and honours an explicit retryable flag', () => {
    expect(shouldRetryRead(0, httpError(429))).toBe(true);
    expect(shouldRetryRead(0, httpError(408))).toBe(true);
    expect(shouldRetryRead(0, httpError(503, { retryable: false }))).toBe(false);
    expect(shouldRetryRead(0, httpError(404, { retryable: true }))).toBe(true);
  });

  it('backs off exponentially with a cap', () => {
    expect([0, 1, 2, 3, 10].map(readRetryDelay)).toEqual([1000, 2000, 4000, 8000, 8000]);
  });
});
