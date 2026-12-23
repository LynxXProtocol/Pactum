import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk';
import {
  createReputationCommand,
  calculateTrustScore,
  formatTrustScoreBadge,
} from '../src/commands/reputation.js';

const mockGetPaidHistory = vi.fn();
const mockGetPublicReceipt = vi.fn();

vi.mock('@pactum/sdk', () => {
  class PaidHistoryError extends Error {
    code: string;
    status?: number;
    constructor(code: string, message: string, status?: number) {
      super(message);
      this.code = code;
      this.status = status;
      this.name = 'PaidHistoryError';
    }
  }
  return {
    PactumClient: class {
      getReputation = vi.fn().mockResolvedValue({
        fulfilledCount: 10n,
        lateCount: 2n,
        breachedCount: 1n,
      });
    },
    PaidHistoryClient: class {
      constructor(_baseUrl: string) {}
      getPaidHistory = mockGetPaidHistory;
      getPublicReceipt = mockGetPublicReceipt;
    },
    PaidHistoryError,
    getPublicReceiptExplorerLinks: (r: any) => ({
      transaction: `https://stellar.expert/explorer/${r.network}/tx/${r.transactionHash}`,
      contract: `https://stellar.expert/explorer/${r.network}/contract/${r.contractId}`,
    }),
  };
});

describe('Pactum CLI Reputation Command', () => {
  let logSpy: any;
  let errSpy: any;
  let originalExitCode: number | undefined;

  beforeEach(() => {
    originalExitCode = process.exitCode;
    process.exitCode = 0;
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    process.exitCode = originalExitCode;
    logSpy.mockRestore();
    errSpy.mockRestore();
    vi.clearAllMocks();
  });

  it('calculates trust score correctly', () => {
    expect(calculateTrustScore(0, 0, 0)).toBe(50); // neutral
    expect(calculateTrustScore(10, 0, 0)).toBe(100);
    expect(calculateTrustScore(0, 0, 10)).toBe(0);
    expect(calculateTrustScore(8, 2, 0)).toBe(90);
  });

  it('formats badges appropriately', () => {
    expect(formatTrustScoreBadge(95)).toContain('High Trust');
    expect(formatTrustScoreBadge(60)).toContain('Neutral / Fair');
    expect(formatTrustScoreBadge(30)).toContain('Low Trust');
  });

  it('queries on-chain legacy reputation and outputs JSON format by default', async () => {
    const keypair = Keypair.random();
    const address = keypair.publicKey();

    const cmd = createReputationCommand();
    await cmd.parseAsync(['node', 'test', 'get', address, '--json']);

    const output = logSpy.mock.calls[0][0];
    const parsed = JSON.parse(output);
    expect(parsed.address).toBe(address);
    expect(parsed.historyType).toBe('legacy');
    expect(parsed.reputation.fulfilled).toBe(10);
    expect(parsed.reputation.late).toBe(2);
    expect(parsed.reputation.breached).toBe(1);
    expect(parsed.score).toBe(85);
  });

  it('fetches paid history without computing legacy score for new paid profiles', async () => {
    const keypair = Keypair.random();
    const address = keypair.publicKey();
    mockGetPaidHistory.mockResolvedValueOnce({
      policyVersion: 'pact-005.v1',
      subject: address,
      eligible: false,
      reasonCodes: ['insufficient_qualifying_history'],
      requirements: { minimumQualifyingCompletedPacts: 3, minimumDistinctCounterparties: 2, maxCountedPactsPerCounterparty: 2 },
      categories: { paid: 0, late: 0, splitResolved: 0, refunded: 0, disputed: 0, cancelled: 0, legacy: 1 },
      qualifying: { total: 0, paidOnTime: 0, late: 0, splitResolved: 0, distinctCounterparties: 0, repeatedCounterpartyExcluded: 0 },
      diagnostics: { inputRecords: 1, acceptedRecords: 1, rejectedRecords: 0, duplicateRecordsIgnored: 0, rejectionReasons: {} },
      freshness: { status: 'stale', reason: 'indexer_lag' },
    });

    const cmd = createReputationCommand();
    await cmd.parseAsync(['node', 'test', 'get', address, '--history', 'paid', '--json']);

    const output = logSpy.mock.calls[0][0];
    const parsed = JSON.parse(output);
    expect(parsed.historyType).toBe('paid-history');
    expect(parsed.policyVersion).toBe('pact-005.v1');
    expect(parsed.eligible).toBe(false);
    expect(parsed.qualifying.total).toBe(0);
    expect(parsed.categories.legacy).toBe(1);
    expect(parsed.freshness.status).toBe('stale');
    expect(parsed).not.toHaveProperty('score');
    expect(parsed).not.toHaveProperty('legacyScore');
  });

  it('reads receipt token from stdin to avoid process-arg exposure', async () => {
    mockGetPublicReceipt.mockResolvedValueOnce({
      version: 'pact-public-receipt.v1',
      network: 'testnet',
      contractId: 'C' + 'A'.repeat(55),
      outcome: 'late',
      transactionHash: 'c'.repeat(64),
    });
    const stdin = process.stdin as any;
    const orig = stdin[Symbol.asyncIterator];
    stdin[Symbol.asyncIterator] = async function* () { yield Buffer.from('A'.repeat(43) + '\n'); };
    try {
      const cmd = createReputationCommand();
      await cmd.parseAsync(['node', 'test', 'receipt', '--token-stdin', '--json']);
    } finally {
      if (orig) stdin[Symbol.asyncIterator] = orig; else delete stdin[Symbol.asyncIterator];
    }
    const output = logSpy.mock.calls[0][0];
    const parsed = JSON.parse(output);
    expect(parsed.historyType).toBe('public-receipt');
    expect(parsed.outcome).toBe('late');
  });

  it('inspects a public receipt and prints verifiable links/network type', async () => {
    mockGetPublicReceipt.mockResolvedValueOnce({
      version: 'pact-public-receipt.v1',
      network: 'testnet',
      contractId: 'C' + 'A'.repeat(55),
      outcome: 'paid',
      transactionHash: 'b'.repeat(64),
    });

    const cmd = createReputationCommand();
    await cmd.parseAsync(['node', 'test', 'receipt', 'A'.repeat(43), '--json']);

    const output = logSpy.mock.calls[0][0];
    const parsed = JSON.parse(output);
    expect(parsed.historyType).toBe('public-receipt');
    expect(parsed.receiptType).toBe('pact-public-receipt.v1');
    expect(parsed.network).toBe('testnet');
    expect(parsed.outcome).toBe('paid');
    expect(parsed.explorer.transaction).toContain('https://stellar.expert/explorer/testnet/tx/');
    expect(parsed.explorer.contract).toContain('https://stellar.expert/explorer/testnet/contract/');
  });

  it('rejects an invalid stellar public address', async () => {
    const cmd = createReputationCommand();
    await cmd.parseAsync(['node', 'test', 'get', 'GBAD_NOT_VALID_STELLAR_ADDRESS', '--json']);

    expect(process.exitCode).toBe(1);
    const errOutput = errSpy.mock.calls[0][0];
    expect(errOutput).toContain('Invalid Stellar public key');
  });
});
