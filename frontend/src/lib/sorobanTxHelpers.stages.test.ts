/**
 * PACT-111 / #453: every failure of a money action records how far the
 * transaction got, so the UI can tell "nothing was sent" from "it may be on
 * the network".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { moneyActionInfo } from '../features/pacts/moneyAction';

const HASH = 'd'.repeat(64);

const mocks = vi.hoisted(() => ({
  getAccount: vi.fn(async () => ({})),
  prepare: vi.fn(async () => ({ fee: '200', toXDR: () => 'unsigned' })),
  sign: vi.fn(async () => 'signed-xdr'),
  send: vi.fn(),
  getTransaction: vi.fn(),
  authorize: vi.fn(),
  latestLedger: vi.fn(async () => ({ sequence: 500 })),
  record: vi.fn(),
}));

vi.mock('@stellar/stellar-sdk', () => ({
  Networks: {
    TESTNET: 'Test SDF Network ; September 2015',
    STANDALONE: 'Standalone Network ; February 2017',
    PUBLIC: 'Public Global Stellar Network ; September 2015',
  },
  Contract: class {
    call() {
      return {};
    }
  },
  TransactionBuilder: class {
    static fromXDR() {
      return {
        hash: () => ({ toString: () => 'd'.repeat(64) }),
        timeBounds: { minTime: '0', maxTime: '1900000000' },
      };
    }
    addOperation() {
      return this;
    }
    setTimeout() {
      return this;
    }
    build() {
      return {};
    }
  },
  xdr: {
    ScVal: {
      scvU64: (v: unknown) => v,
      scvSymbol: (v: unknown) => v,
      scvString: (v: unknown) => v,
    },
    Uint64: {
      fromString: (v: string) => {
        if (!/^\d+$/.test(v)) throw new Error(`Invalid uint64: ${v}`);
        return v;
      },
    },
  },
  rpc: {
    Api: { GetTransactionStatus: { SUCCESS: 'SUCCESS', FAILED: 'FAILED', NOT_FOUND: 'NOT_FOUND' } },
  },
}));
// Stage tests isolate submission lifecycle; preview validation has its own suite.
vi.mock('./transactionPreview', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./transactionPreview')>()),
  buildTransactionPreview: vi.fn(() => ({ canConfirm: true })),
  stakeIntentFromExplanation: vi.fn(() => null),
}));
const previewOptions = { onPreview: async () => true };

vi.mock('./walletReadiness', () => ({ assertPaymentReadiness: vi.fn() }));
vi.mock('./wallet-adapters/capability-adapter', () => ({ signTransactionWithWallet: mocks.sign }));
vi.mock('./wallet-adapters/transaction-explanation', () => ({
  assertExplanationMatchesIntent: vi.fn(),
  explainTransactionEnvelope: vi.fn(() => ({ txHash: 'hash' })),
}));
vi.mock('./soroban', () => ({
  SorobanSimulationError: class extends Error {},
  extractDiagnosticEventBlobs: vi.fn(() => []),
  resolveSorobanRpcUrls: vi.fn(() => []),
  DEFAULT_NETWORK_PASSPHRASE: 'test-network',
  DEFAULT_CONTRACT_ID: 'test-contract',
  getOrCreatePool: vi.fn(() => ({
    getAccount: mocks.getAccount,
    prepareTransaction: mocks.prepare,
    sendTransaction: mocks.send,
    getTransaction: mocks.getTransaction,
    getLatestLedger: mocks.latestLedger,
  })),
}));
vi.mock('./xdrDecode', () => ({ decodeSimulationError: vi.fn(() => ({ message: 'decoded' })) }));
vi.mock('./walletAuthority', () => ({ authorizeProtectedAction: mocks.authorize }));
vi.mock('../features/pacts/moneyActionStore', () => ({
  recordMoneyActionSubmission: mocks.record,
}));

import {
  lookupSorobanTransaction,
  submitAttest,
  submitAuthorizedSorobanTx,
  submitGenericSorobanTx,
} from './sorobanTxHelpers';

const submit = () =>
  submitGenericSorobanTx({
    methodName: 'resolve',
    args: [],
    signerAddress: 'GSIGNER',
    contractId: 'test-contract',
    networkPassphrase: 'test-network',
    ...previewOptions,
  });

function sendError(code: string) {
  return { result: () => ({ switch: () => ({ name: code }) }) };
}

async function failure(): Promise<unknown> {
  try {
    await submit();
  } catch (error) {
    return error;
  }
  throw new Error('expected submitGenericSorobanTx to fail');
}

beforeEach(() => {
  mocks.getAccount.mockResolvedValue({});
  mocks.prepare.mockResolvedValue({ fee: '200', toXDR: () => 'unsigned' });
  mocks.sign.mockResolvedValue('signed-xdr');
  mocks.send.mockResolvedValue({ status: 'PENDING', hash: HASH });
  mocks.getTransaction.mockResolvedValue({ status: 'SUCCESS' });
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('submitGenericSorobanTx failure stages', () => {
  it('tags an unfunded account or failed simulation as prepare, with no hash', async () => {
    mocks.getAccount.mockRejectedValueOnce(new Error('not found'));
    expect(moneyActionInfo(await failure())).toEqual({
      stage: 'prepare',
      txHash: null,
      validUntil: null,
      submittedLedger: null,
    });
    mocks.prepare.mockRejectedValueOnce(new Error('HostError'));
    expect(moneyActionInfo(await failure())?.stage).toBe('prepare');
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('tags a declined signature as sign, and keeps the original error', async () => {
    const declined = new Error('User declined access');
    mocks.sign.mockRejectedValueOnce(declined);
    const error = await failure();
    expect(error).toBe(declined);
    expect(moneyActionInfo(error)?.stage).toBe('sign');
    mocks.sign.mockResolvedValueOnce('');
    expect(moneyActionInfo(await failure())?.stage).toBe('sign');
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('tags a send that throws as submit, with the hash and expiry known before sending', async () => {
    mocks.send.mockRejectedValueOnce(new Error('socket hang up'));
    expect(moneyActionInfo(await failure())).toEqual({
      stage: 'submit',
      txHash: HASH,
      validUntil: 1_900_000_000,
      submittedLedger: 500,
    });
  });

  it('tags a send the node refused as rejected', async () => {
    mocks.send.mockResolvedValueOnce({
      status: 'ERROR',
      hash: HASH,
      errorResult: sendError('txInsufficientFee'),
    });
    expect(moneyActionInfo(await failure())?.stage).toBe('rejected');
  });

  it('keeps a refusal that a resend can cause unknown, to be reconciled', async () => {
    for (const code of ['txBadSeq', 'txTooLate']) {
      mocks.send.mockResolvedValueOnce({
        status: 'ERROR',
        hash: HASH,
        errorResult: sendError(code),
      });
      const info = moneyActionInfo(await failure());
      expect(info?.stage).toBe('submit');
      expect(info?.txHash).not.toBeNull();
    }
    mocks.send.mockResolvedValueOnce({ status: 'ERROR', hash: HASH, errorResult: 'unreadable' });
    expect(moneyActionInfo(await failure())?.stage).toBe('submit');
  });

  it('saves the signed transaction before sending it, so a reload can look it up', async () => {
    mocks.send.mockRejectedValueOnce(new Error('socket hang up'));
    await failure();
    expect(mocks.record).toHaveBeenCalledWith({
      txHash: HASH,
      validUntil: 1_900_000_000,
      submittedLedger: 500,
    });
    expect(mocks.record.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.send.mock.invocationCallOrder[0],
    );
  });

  it('records the ledger current before sending, or null if it cannot be read', async () => {
    mocks.send.mockRejectedValueOnce(new Error('socket hang up'));
    expect(moneyActionInfo(await failure())?.submittedLedger).toBe(500);
    mocks.latestLedger.mockRejectedValueOnce(new Error('Failed to fetch'));
    mocks.send.mockRejectedValueOnce(new Error('socket hang up'));
    expect(moneyActionInfo(await failure())?.submittedLedger).toBeNull();
  });

  it('tags a failed status lookup during confirmation as confirm', async () => {
    vi.useFakeTimers();
    mocks.getTransaction.mockRejectedValueOnce(new Error('Failed to fetch'));
    const pending = failure();
    await vi.advanceTimersByTimeAsync(1_200);
    expect(moneyActionInfo(await pending)).toMatchObject({ stage: 'confirm', txHash: HASH });
  });

  it('tags a confirmation timeout as confirm', async () => {
    vi.useFakeTimers();
    mocks.getTransaction.mockResolvedValue({ status: 'NOT_FOUND' });
    const pending = failure();
    await vi.advanceTimersByTimeAsync(25 * 1_200);
    const error = await pending;
    expect((error as Error).message).toContain('timed out');
    expect(moneyActionInfo(error)).toMatchObject({ stage: 'confirm', txHash: HASH });
  });

  it('tags a transaction that failed on-chain as rejected', async () => {
    vi.useFakeTimers();
    mocks.getTransaction.mockResolvedValueOnce({ status: 'FAILED' });
    const pending = failure();
    await vi.advanceTimersByTimeAsync(1_200);
    expect(moneyActionInfo(await pending)?.stage).toBe('rejected');
  });

  it('still returns the hash on success', async () => {
    vi.useFakeTimers();
    const pending = submit();
    await vi.advanceTimersByTimeAsync(1_200);
    await expect(pending).resolves.toEqual({ hash: HASH, status: 'SUCCESS' });
  });
});

describe('wallet session checks (PACT-064)', () => {
  function sessionThatChangesAt(check: number) {
    let calls = 0;
    const release = vi.fn();
    const session = {
      getSnapshot: () => ({ epoch: 1 }),
      assertSessionMatches: vi.fn(() => {
        calls += 1;
        if (calls === check) throw new Error('Wallet session changed');
      }),
      beginProtectedOperation: vi.fn(() => ({ release })),
    };
    return { session, release };
  }

  async function submitWith(session: unknown): Promise<unknown> {
    try {
      await submitGenericSorobanTx({
        methodName: 'resolve',
        args: [],
        signerAddress: 'GSIGNER',
        contractId: 'test-contract',
        networkPassphrase: 'test-network',
        session: session as never,
        requireActiveSession: true,
        ...previewOptions,
      });
    } catch (error) {
      return error;
    }
    throw new Error('expected submitGenericSorobanTx to fail');
  }

  it('tags a wallet switch caught before signing as prepare, and releases the lock', async () => {
    const { session, release } = sessionThatChangesAt(2);
    const error = await submitWith(session);
    expect(moneyActionInfo(error)?.stage).toBe('prepare');
    expect(mocks.sign).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  });

  it('rechecks the wallet session after reading the ledger, still before sending', async () => {
    const { session, release } = sessionThatChangesAt(5);
    const error = await submitWith(session);
    expect(moneyActionInfo(error)?.stage).toBe('sign');
    expect(mocks.latestLedger).toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  });

  it('tags a wallet switch caught after signing as sign, since nothing was sent', async () => {
    const { session, release } = sessionThatChangesAt(4);
    const error = await submitWith(session);
    expect(moneyActionInfo(error)?.stage).toBe('sign');
    expect(mocks.send).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  });
});

describe('work before submitGenericSorobanTx', () => {
  it('tags a failure while building arguments as prepare', async () => {
    let caught: unknown;
    try {
      await submitAttest(1.5, 'Fulfilled', 'GSIGNER', 'freighter', undefined, previewOptions);
    } catch (error) {
      caught = error;
    }
    expect(moneyActionInfo(caught)?.stage).toBe('prepare');
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('tags a refused device authority as prepare', async () => {
    mocks.authorize.mockRejectedValueOnce(new Error('credential revoked'));
    let caught: unknown;
    try {
      await submitAuthorizedSorobanTx({
        ...previewOptions,
        action: 'commitment.resolve',
        payload: {},
        methodName: 'resolve',
        args: [],
        signerAddress: 'GSIGNER',
      });
    } catch (error) {
      caught = error;
    }
    expect(moneyActionInfo(caught)?.stage).toBe('prepare');
    expect(mocks.sign).not.toHaveBeenCalled();
  });
});

describe('lookupSorobanTransaction', () => {
  it('reads the status by hash without signing or sending', async () => {
    mocks.getTransaction.mockResolvedValueOnce({ status: 'NOT_FOUND' });
    await expect(lookupSorobanTransaction(HASH)).resolves.toEqual({ status: 'NOT_FOUND' });
    expect(mocks.getTransaction).toHaveBeenCalledWith(HASH);
    expect(mocks.sign).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
