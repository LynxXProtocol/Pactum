import { describe, expect, it, vi } from 'vitest';
import {
  EscrowProviderBoundary,
  SettlementError,
  type EscrowOperationContext,
  type EscrowProviderAdapter,
} from '../src/index.js';
const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
const TEST_CONTRACT_ID = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';
const TEST_BUYER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

function makeContext(overrides: Partial<EscrowOperationContext> = {}): EscrowOperationContext {
  return {
    operationId: 'op-1',
    pactId: 'pact-1',
    network: 'testnet',
    networkPassphrase: TESTNET_PASSPHRASE,
    contractAddress: TEST_CONTRACT_ID,
    signerAddress: TEST_BUYER,
    assetCode: 'USDC',
    amount: 1_000_000n,
    sequence: 1,
    expiresAtMs: 2_000_000,
    nowMs: 1_000_000,
    ...overrides,
  };
}

function makeAdapter(overrides: Partial<EscrowProviderAdapter> = {}): EscrowProviderAdapter {
  return {
    providerId: 'stellar-escrow-v1',
    capabilities: {
      deploy: true,
      read: true,
      fund: true,
      approve: true,
      release: true,
      refund: true,
      dispute: true,
    },
    deploy: vi.fn(async (ctx) => ({
      operationId: ctx.operationId,
      capability: 'deploy',
      providerId: 'stellar-escrow-v1',
      txHash: 'tx-deploy',
      status: 'deployed',
      sequence: ctx.sequence,
    })),
    read: vi.fn(async (req) => ({
      pactId: req.pactId,
      contractAddress: req.contractAddress,
      status: 'funded',
      fundedAmount: 1_000_000n,
      targetAmount: 1_000_000n,
      assetCode: 'USDC',
      sequence: 2,
      updatedAtMs: 1_000_500,
    })),
    fund: vi.fn(async (ctx) => ({
      operationId: ctx.operationId,
      capability: 'fund',
      providerId: 'stellar-escrow-v1',
      txHash: 'tx-fund',
      status: 'funded',
      sequence: ctx.sequence,
    })),
    approve: vi.fn(async (ctx) => ({
      operationId: ctx.operationId,
      capability: 'approve',
      providerId: 'stellar-escrow-v1',
      txHash: 'tx-approve',
      status: 'approved',
      sequence: ctx.sequence,
    })),
    release: vi.fn(async (ctx) => ({
      operationId: ctx.operationId,
      capability: 'release',
      providerId: 'stellar-escrow-v1',
      txHash: 'tx-release',
      status: 'released',
      sequence: ctx.sequence,
    })),
    refund: vi.fn(async (ctx) => ({
      operationId: ctx.operationId,
      capability: 'refund',
      providerId: 'stellar-escrow-v1',
      txHash: 'tx-refund',
      status: 'refunded',
      sequence: ctx.sequence,
    })),
    dispute: vi.fn(async (ctx) => ({
      operationId: ctx.operationId,
      capability: 'dispute',
      providerId: 'stellar-escrow-v1',
      txHash: 'tx-dispute',
      status: 'disputed',
      sequence: ctx.sequence,
    })),
    ...overrides,
  };
}

describe('EscrowProviderBoundary (#479)', () => {
  it('maps deploy, read, fund, approve, release, refund, and dispute capabilities', async () => {
    const boundary = new EscrowProviderBoundary(makeAdapter());

    expect((await boundary.deploy(makeContext({ operationId: 'op-deploy' }))).status).toBe('deployed');
    expect((await boundary.read({
      pactId: 'pact-1',
      network: 'testnet',
      networkPassphrase: TESTNET_PASSPHRASE,
      contractAddress: TEST_CONTRACT_ID,
    })).status).toBe('funded');
    expect((await boundary.fund(makeContext({ operationId: 'op-fund' }))).status).toBe('funded');
    expect((await boundary.approve(makeContext({ operationId: 'op-approve' }))).status).toBe('approved');
    expect((await boundary.release(makeContext({ operationId: 'op-release' }))).status).toBe('released');
    expect((await boundary.refund(makeContext({ operationId: 'op-refund' }))).status).toBe('refunded');
    expect((await boundary.dispute(makeContext({ operationId: 'op-dispute' }))).status).toBe('disputed');
  });

  it('returns explicit UNSUPPORTED_PROVIDER_CAPABILITY instead of emulating authority', async () => {
    const adapter = makeAdapter({
      capabilities: {
        deploy: true,
        read: true,
        fund: true,
        approve: false,
        release: false,
        refund: false,
        dispute: false,
      },
      dispute: undefined,
    });
    const boundary = new EscrowProviderBoundary(adapter);

    await expect(boundary.dispute(makeContext())).rejects.toMatchObject({
      code: 'UNSUPPORTED_PROVIDER_CAPABILITY',
      status: 501,
    });
  });

  it('validates network, contract, signer, amount, sequence, timeout, and secret material', async () => {
    const boundary = new EscrowProviderBoundary(makeAdapter());

    await expect(
      boundary.fund(makeContext({ networkPassphrase: 'wrong-passphrase' })),
    ).rejects.toMatchObject({ code: 'NETWORK_MISMATCH' });

    await expect(
      boundary.fund(makeContext({ contractAddress: 'INVALID' })),
    ).rejects.toMatchObject({ code: 'CONTRACT_MISMATCH' });

    await expect(
      boundary.fund(makeContext({ signerAddress: 'INVALID' })),
    ).rejects.toMatchObject({ code: 'SIGNER_AUTHORITY_INVALID' });

    await expect(
      boundary.fund(makeContext({ amount: 0n })),
    ).rejects.toMatchObject({ code: 'AMOUNT_MISMATCH' });

    await expect(
      boundary.fund(makeContext({ sequence: -1 })),
    ).rejects.toMatchObject({ code: 'SEQUENCE_MISMATCH' });

    await expect(
      boundary.fund(makeContext({ expiresAtMs: 900_000, nowMs: 1_000_000 })),
    ).rejects.toMatchObject({ code: 'TRANSACTION_TIMEOUT' });

    await expect(
      boundary.fund(makeContext({ metadata: { secretSeed: 'SDJHRQF4GCMIIKAAAQ6IHY42X73FQFLHUULAPSKKD4DFDM7UXWWCRHBE' } })),
    ).rejects.toBeInstanceOf(SettlementError);
  });

  it('is idempotent on identical replays and fails closed on conflicting operationId reuse', async () => {
    const adapter = makeAdapter();
    const boundary = new EscrowProviderBoundary(adapter);
    const ctx = makeContext({ operationId: 'op-replay' });

    const first = await boundary.release(ctx);
    const second = await boundary.release(ctx);

    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.txHash).toBe(first.txHash);
    expect(adapter.release).toHaveBeenCalledTimes(1);

    await expect(
      boundary.release(makeContext({ operationId: 'op-replay', amount: 2_000_000n })),
    ).rejects.toMatchObject({ code: 'REPLAY_DETECTED' });
  });

  it('maps unexpected provider errors to PROVIDER_OUTAGE', async () => {
    const adapter = makeAdapter({
      release: vi.fn(async () => {
        throw new Error('upstream 503');
      }),
    });
    const boundary = new EscrowProviderBoundary(adapter);

    await expect(boundary.release(makeContext())).rejects.toMatchObject({
      code: 'PROVIDER_OUTAGE',
      status: 503,
    });
  });

  it('enforces G vs C account signer policy and asset issuer validity', async () => {
    const gOnlyBoundary = new EscrowProviderBoundary(makeAdapter());
    await expect(
      gOnlyBoundary.fund(makeContext({ signerAddress: TEST_CONTRACT_ID })),
    ).rejects.toMatchObject({ code: 'SIGNER_AUTHORITY_INVALID', status: 403 });

    const cCapableBoundary = new EscrowProviderBoundary(
      makeAdapter({ accountSupport: { signerTypes: ['G', 'C'], partyTypes: ['G', 'C'] } }),
    );
    const res = await cCapableBoundary.fund(
      makeContext({ operationId: 'op-c-signer', signerAddress: TEST_CONTRACT_ID }),
    );
    expect(res.status).toBe('funded');

    await expect(
      gOnlyBoundary.fund(makeContext({ assetCode: 'USDC', assetIssuer: 'INVALID_ISSUER' })),
    ).rejects.toMatchObject({ code: 'ASSET_MISMATCH', status: 422 });
  });
});
