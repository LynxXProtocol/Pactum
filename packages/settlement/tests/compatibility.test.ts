/**
 * Issue #474 (PACT-003) — Prototype escrow provider compatibility on testnet.
 *
 * Exercises deploy/fund/approve/release/refund/dispute against pinned public
 * Stellar testnet artifacts, records role mapping, fees, G/C account support,
 * missing semantics, and go/no-go decisions, and tests adversarial, concurrent,
 * partial-failure, timeout, contradictory-event, outage, retry, and recovery paths.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  EscrowProviderBoundary,
  PINNED_TESTNET_ARTIFACTS,
  SettlementError,
  SimulatedTestnetEscrowAdapter,
  evaluateEscrowProviderCompatibility,
  runEscrowCompatibilityPrototype,
  validateTrustlessWorkRoleMapping,
  verifyPreparedEscrowEnvelope,
  type CompatibilityProviderProfile,
  type EscrowOperationContext,
} from '../src/index.js';
import {
  FIXTURE_ARBITRATOR,
  FIXTURE_BUYER,
  FIXTURE_ESCROW,
  FIXTURE_OUTSIDER,
  FIXTURE_SELLER,
  FIXTURE_TERMS_DIGEST,
  TESTNET_PINNED_LEDGER,
  TESTNET_REGISTRY_CONTRACT,
} from './fixtures.js';

const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
const TESTNET_USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const TESTNET_PLATFORM = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const SMART_WALLET_C_BUYER = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const SMART_WALLET_C_SELLER = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';

function makeContext(overrides: Partial<EscrowOperationContext> = {}): EscrowOperationContext {
  return {
    operationId: 'op-compat-1',
    pactId: 'pact-testnet-474',
    network: 'testnet',
    networkPassphrase: TESTNET_PASSPHRASE,
    contractAddress: FIXTURE_ESCROW,
    signerAddress: FIXTURE_BUYER,
    assetCode: 'USDC',
    assetIssuer: TESTNET_USDC_ISSUER,
    amount: 100_000_000n, // 10.0000000 USDC (7 decimals)
    sequence: 1001,
    expiresAtMs: 2_000_000,
    nowMs: 1_000_000,
    ...overrides,
  };
}

describe('PACT-003 (#474) — Pinned Stellar Testnet Artifacts & Exact Versions', () => {
  it('pins the exact deployed testnet Registry, PactBridge, and Trustless Work OpenAPI versions', () => {
    expect(PINNED_TESTNET_ARTIFACTS.network).toBe('testnet');
    expect(PINNED_TESTNET_ARTIFACTS.networkPassphrase).toBe(TESTNET_PASSPHRASE);
    expect(PINNED_TESTNET_ARTIFACTS.pinnedLedger).toBe(TESTNET_PINNED_LEDGER);
    expect(PINNED_TESTNET_ARTIFACTS.usdcIssuer).toBe(TESTNET_USDC_ISSUER);

    expect(PINNED_TESTNET_ARTIFACTS.providers['pactum-registry'].contractId).toBe(
      TESTNET_REGISTRY_CONTRACT,
    );
    expect(PINNED_TESTNET_ARTIFACTS.providers['pactum-registry'].version).toBe('pact-009.v1');

    expect(PINNED_TESTNET_ARTIFACTS.providers['trustless-work-single-release'].apiBaseUrl).toBe(
      'https://dev.api.trustlesswork.com',
    );
    expect(PINNED_TESTNET_ARTIFACTS.providers['trustless-work-single-release'].apiVersion).toBe(
      '1.0',
    );
    expect(PINNED_TESTNET_ARTIFACTS.providers['trustless-work-multi-release'].apiVersion).toBe(
      '1.0',
    );
    expect(PINNED_TESTNET_ARTIFACTS.providers['pactum-native-escrow'].version).toBe('pact-002.v1');
  });
});

describe('PACT-003 (#474) — Exercise deploy/fund/approve/release/refund/dispute', () => {
  it('executes happy-path deploy -> read -> fund -> approve -> release with exact fee & principal conservation', async () => {
    const adapter = new SimulatedTestnetEscrowAdapter({
      profileId: 'trustless-work-single-release',
      pactId: 'pact-testnet-474',
      contractAddress: FIXTURE_ESCROW,
      buyer: FIXTURE_BUYER,
      seller: FIXTURE_SELLER,
      resolver: FIXTURE_ARBITRATOR,
      platformAddress: TESTNET_PLATFORM,
      assetCode: 'USDC',
      assetIssuer: TESTNET_USDC_ISSUER,
      expectedAmount: 100_000_000n,
      termsDigest: FIXTURE_TERMS_DIGEST,
      protocolFeeBps: 0, // observed testnet: 0%
      platformFeeBps: 500, // 5% platform fee
    });
    const boundary = new EscrowProviderBoundary(adapter);

    const deployed = await boundary.deploy(
      makeContext({ operationId: 'op-deploy', sequence: 1001 }),
    );
    expect(deployed.status).toBe('deployed');
    expect(deployed.txHash).toMatch(/^[0-9a-f]{64}$/u);

    const snap0 = await boundary.read({
      pactId: 'pact-testnet-474',
      network: 'testnet',
      networkPassphrase: TESTNET_PASSPHRASE,
      contractAddress: FIXTURE_ESCROW,
    });
    expect(snap0.status).toBe('deployed');
    expect(snap0.fundedAmount).toBe(0n);

    const funded = await boundary.fund(
      makeContext({ operationId: 'op-fund', sequence: 1002 }),
    );
    expect(funded.status).toBe('funded');

    const approved = await boundary.approve(
      makeContext({
        operationId: 'op-approve',
        sequence: 1003,
        metadata: { revision: 1, termsDigest: FIXTURE_TERMS_DIGEST },
      }),
    );
    expect(approved.status).toBe('approved');

    const released = await boundary.release(
      makeContext({ operationId: 'op-release', sequence: 1004 }),
    );
    expect(released.status).toBe('released');

    const snapFinal = await boundary.read({
      pactId: 'pact-testnet-474',
      network: 'testnet',
      networkPassphrase: TESTNET_PASSPHRASE,
      contractAddress: FIXTURE_ESCROW,
    });
    expect(snapFinal.status).toBe('released');
    expect(snapFinal.fundedAmount).toBe(0n);

    const accounting = adapter.getFeeAccounting();
    expect(accounting.grossEscrowAmount).toBe(100_000_000n);
    expect(accounting.protocolFeeAmount).toBe(0n);
    expect(accounting.platformFeeAmount).toBe(5_000_000n);
    expect(accounting.sellerNetAmount).toBe(95_000_000n);
    expect(
      accounting.sellerNetAmount +
        accounting.buyerRefundAmount +
        accounting.protocolFeeAmount +
        accounting.platformFeeAmount,
    ).toBe(accounting.grossEscrowAmount);
  });

  it('exercises dispute + refund path and enforces Trustless Work vs pact-002.v1 dispute/refund semantics', async () => {
    const twSingle = new SimulatedTestnetEscrowAdapter({
      profileId: 'trustless-work-single-release',
      pactId: 'pact-testnet-refund',
      contractAddress: FIXTURE_ESCROW,
      buyer: FIXTURE_BUYER,
      seller: FIXTURE_SELLER,
      resolver: FIXTURE_ARBITRATOR,
      platformAddress: TESTNET_PLATFORM,
      assetCode: 'USDC',
      assetIssuer: TESTNET_USDC_ISSUER,
      expectedAmount: 50_000_000n,
      termsDigest: FIXTURE_TERMS_DIGEST,
    });
    const twBoundary = new EscrowProviderBoundary(twSingle);

    await twBoundary.deploy(makeContext({ pactId: 'pact-testnet-refund', operationId: 'tw-dep', amount: 50_000_000n, sequence: 1 }));
    await twBoundary.fund(makeContext({ pactId: 'pact-testnet-refund', operationId: 'tw-fnd', amount: 50_000_000n, sequence: 2 }));

    // Direct refund without dispute is unsupported on Trustless Work single-release
    await expect(
      twBoundary.refund(makeContext({ pactId: 'pact-testnet-refund', operationId: 'tw-ref-early', amount: 50_000_000n, sequence: 3 })),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_PROVIDER_CAPABILITY' });

    // Resolver attempting to open a dispute is rejected by Trustless Work ("The dispute resolver cannot dispute the escrow")
    await expect(
      twBoundary.dispute(
        makeContext({
          pactId: 'pact-testnet-refund',
          operationId: 'tw-disp-res',
          signerAddress: FIXTURE_ARBITRATOR,
          amount: 50_000_000n,
          sequence: 3,
        }),
      ),
    ).rejects.toMatchObject({ code: 'PROVIDER_ROLE_MISMATCH' });

    // Buyer (approver) opens dispute, freezing releases
    const disputed = await twBoundary.dispute(
      makeContext({
        pactId: 'pact-testnet-refund',
        operationId: 'tw-disp-buyer',
        signerAddress: FIXTURE_BUYER,
        amount: 50_000_000n,
        sequence: 3,
      }),
    );
    expect(disputed.status).toBe('disputed');

    // Release is blocked while disputed
    await expect(
      twBoundary.release(
        makeContext({
          pactId: 'pact-testnet-refund',
          operationId: 'tw-rel-frozen',
          signerAddress: FIXTURE_BUYER,
          amount: 50_000_000n,
          sequence: 4,
        }),
      ),
    ).rejects.toMatchObject({ code: 'PACT_FROZEN' });

    // Pactum-native profile supports standalone zero-fee mutual refund AND resolver disputes
    const nativeAdapter = new SimulatedTestnetEscrowAdapter({
      profileId: 'pactum-native-escrow',
      pactId: 'pact-native-refund',
      contractAddress: FIXTURE_ESCROW,
      buyer: FIXTURE_BUYER,
      seller: FIXTURE_SELLER,
      resolver: FIXTURE_ARBITRATOR,
      platformAddress: TESTNET_PLATFORM,
      assetCode: 'USDC',
      assetIssuer: TESTNET_USDC_ISSUER,
      expectedAmount: 50_000_000n,
      termsDigest: FIXTURE_TERMS_DIGEST,
    });
    const nativeBoundary = new EscrowProviderBoundary(nativeAdapter);
    await nativeBoundary.deploy(makeContext({ pactId: 'pact-native-refund', operationId: 'n-dep', amount: 50_000_000n, sequence: 1 }));
    await nativeBoundary.fund(makeContext({ pactId: 'pact-native-refund', operationId: 'n-fnd', amount: 50_000_000n, sequence: 2 }));
    const refunded = await nativeBoundary.refund(
      makeContext({
        pactId: 'pact-native-refund',
        operationId: 'n-ref',
        amount: 50_000_000n,
        sequence: 3,
        metadata: { mutualConsent: true },
      }),
    );
    expect(refunded.status).toBe('refunded');
    expect(nativeAdapter.getFeeAccounting().buyerRefundAmount).toBe(50_000_000n);
    expect(nativeAdapter.getFeeAccounting().protocolFeeAmount).toBe(0n);
    expect(nativeAdapter.getFeeAccounting().platformFeeAmount).toBe(0n);
  });

  it('runs the end-to-end prototype harness across all pinned testnet profiles', async () => {
    const reports = await runEscrowCompatibilityPrototype();
    expect(reports.length).toBe(4);

    const byId = Object.fromEntries(reports.map((r) => [r.providerId, r]));
    expect(byId['trustless-work-single-release']!.decision).toBe('no_go');
    expect(byId['trustless-work-single-release-guarded']!.decision).toBe('conditional_go');
    expect(byId['pactum-registry']!.decision).toBe('no_go');
    expect(byId['pactum-native-escrow']!.decision).toBe('go');
  });
});

describe('PACT-003 (#474) — Role Mapping, Fees, G/C Accounts & Go/No-Go', () => {
  it('validates Trustless Work role mapping against pact-002.v1 and rejects role overlap/hijack', () => {
    const valid = validateTrustlessWorkRoleMapping({
      pactId: 'pact-roles-1',
      buyer: FIXTURE_BUYER,
      seller: FIXTURE_SELLER,
      resolver: FIXTURE_ARBITRATOR,
      roles: {
        approver: FIXTURE_BUYER,
        releaseSigner: FIXTURE_BUYER,
        serviceProvider: FIXTURE_SELLER,
        receiver: FIXTURE_SELLER,
        disputeResolver: FIXTURE_ARBITRATOR,
        platformAddress: TESTNET_PLATFORM,
      },
    });
    expect(valid.valid).toBe(true);

    // Seller or platform cannot hold releaseSigner
    expect(() =>
      validateTrustlessWorkRoleMapping({
        pactId: 'pact-roles-bad-release',
        buyer: FIXTURE_BUYER,
        seller: FIXTURE_SELLER,
        resolver: FIXTURE_ARBITRATOR,
        roles: {
          approver: FIXTURE_BUYER,
          releaseSigner: FIXTURE_SELLER,
          serviceProvider: FIXTURE_SELLER,
          receiver: FIXTURE_SELLER,
          disputeResolver: FIXTURE_ARBITRATOR,
          platformAddress: TESTNET_PLATFORM,
        },
      }),
    ).toThrow(/releaseSigner/u);

    // Resolver cannot collide with buyer or seller
    expect(() =>
      validateTrustlessWorkRoleMapping({
        pactId: 'pact-roles-bad-resolver',
        buyer: FIXTURE_BUYER,
        seller: FIXTURE_SELLER,
        resolver: FIXTURE_BUYER,
        roles: {
          approver: FIXTURE_BUYER,
          releaseSigner: FIXTURE_BUYER,
          serviceProvider: FIXTURE_SELLER,
          receiver: FIXTURE_SELLER,
          disputeResolver: FIXTURE_BUYER,
          platformAddress: TESTNET_PLATFORM,
        },
      }),
    ).toThrow(/disputeResolver|resolver/iu);
  });

  it('enforces G vs C account support boundaries across providers', async () => {
    // G-only Trustless Work adapter rejects C-account signers fail-closed
    const gOnlyAdapter = new SimulatedTestnetEscrowAdapter({
      profileId: 'trustless-work-single-release',
      pactId: 'pact-gc-1',
      contractAddress: FIXTURE_ESCROW,
      buyer: FIXTURE_BUYER,
      seller: FIXTURE_SELLER,
      resolver: FIXTURE_ARBITRATOR,
      platformAddress: TESTNET_PLATFORM,
      assetCode: 'USDC',
      assetIssuer: TESTNET_USDC_ISSUER,
      expectedAmount: 10_000_000n,
      termsDigest: FIXTURE_TERMS_DIGEST,
    });
    const gOnlyBoundary = new EscrowProviderBoundary(gOnlyAdapter);

    await expect(
      gOnlyBoundary.deploy(
        makeContext({
          pactId: 'pact-gc-1',
          operationId: 'op-c-reject',
          signerAddress: SMART_WALLET_C_BUYER,
          amount: 10_000_000n,
        }),
      ),
    ).rejects.toMatchObject({ code: 'SIGNER_AUTHORITY_INVALID', status: 403 });

    // Pactum-native C-account-capable adapter supports SEP-43 / soroban_check_auth C-accounts
    const cCapableAdapter = new SimulatedTestnetEscrowAdapter({
      profileId: 'pactum-native-escrow',
      pactId: 'pact-gc-2',
      contractAddress: FIXTURE_ESCROW,
      buyer: SMART_WALLET_C_BUYER,
      seller: SMART_WALLET_C_SELLER,
      resolver: FIXTURE_ARBITRATOR,
      platformAddress: TESTNET_PLATFORM,
      assetCode: 'USDC',
      assetIssuer: TESTNET_USDC_ISSUER,
      expectedAmount: 10_000_000n,
      termsDigest: FIXTURE_TERMS_DIGEST,
    });
    const cBoundary = new EscrowProviderBoundary(cCapableAdapter);

    const dep = await cBoundary.deploy(
      makeContext({
        pactId: 'pact-gc-2',
        operationId: 'op-c-deploy',
        signerAddress: SMART_WALLET_C_BUYER,
        amount: 10_000_000n,
        sequence: 1,
      }),
    );
    expect(dep.status).toBe('deployed');
    const fnd = await cBoundary.fund(
      makeContext({
        pactId: 'pact-gc-2',
        operationId: 'op-c-fund',
        signerAddress: SMART_WALLET_C_BUYER,
        amount: 10_000_000n,
        sequence: 2,
      }),
    );
    expect(fnd.status).toBe('funded');
  });

  it('produces deterministic go/no-go verdicts from observed missing semantics, fees, and G/C support', () => {
    const customNoGoProfile: CompatibilityProviderProfile = {
      ...PINNED_TESTNET_ARTIFACTS.providers['trustless-work-single-release'],
      capabilities: {
        deploy: true,
        read: true,
        fund: true,
        approve: true,
        release: true,
        refund: false,
        dispute: true,
      },
    };
    const report = evaluateEscrowProviderCompatibility(customNoGoProfile);
    expect(report.decision).toBe('no_go');
    expect(report.missingSemantics.some((m) => m.code === 'MISSING_STANDALONE_REFUND')).toBe(true);
    expect(report.missingSemantics.some((m) => m.code === 'C_ACCOUNT_SIGNER_UNSUPPORTED')).toBe(true);
    expect(report.accountSupport.gAccounts).toBe('supported');
    expect(report.accountSupport.cAccounts).toBe('unsupported');
  });
});

describe('PACT-003 (#474) — Adversarial, Concurrency, Outage, Retry & Recovery', () => {
  it('rejects malformed or tampered transaction envelopes before signing/submission', () => {
    const validEnvelope = Buffer.from(
      JSON.stringify({
        networkPassphrase: TESTNET_PASSPHRASE,
        contractAddress: FIXTURE_ESCROW,
        sourceAccount: FIXTURE_BUYER,
        assetCode: 'USDC',
        assetIssuer: TESTNET_USDC_ISSUER,
        amount: '100000000',
        sequence: 1002,
        expiresAtMs: 2_000_000,
      }),
      'utf8',
    ).toString('base64');

    expect(() =>
      verifyPreparedEscrowEnvelope(validEnvelope, makeContext({ operationId: 'env-ok', sequence: 1002 })),
    ).not.toThrow();

    // Non-base64 / malformed
    try {
      verifyPreparedEscrowEnvelope('not-valid-envelope!!!', makeContext({ sequence: 1002 }));
      expect.unreachable('Expected MALFORMED_TRANSACTION');
    } catch (err) {
      expect(err).toBeInstanceOf(SettlementError);
      expect(err).toMatchObject({ code: 'MALFORMED_TRANSACTION' });
    }

    // Tampered contractAddress
    const tamperedContract = Buffer.from(
      JSON.stringify({
        networkPassphrase: TESTNET_PASSPHRASE,
        contractAddress: TESTNET_REGISTRY_CONTRACT,
        sourceAccount: FIXTURE_BUYER,
        assetCode: 'USDC',
        assetIssuer: TESTNET_USDC_ISSUER,
        amount: '100000000',
        sequence: 1002,
        expiresAtMs: 2_000_000,
      }),
      'utf8',
    ).toString('base64');
    expect(() =>
      verifyPreparedEscrowEnvelope(tamperedContract, makeContext({ sequence: 1002 })),
    ).toThrow(/contract/iu);

    // Tampered amount
    const tamperedAmount = Buffer.from(
      JSON.stringify({
        networkPassphrase: TESTNET_PASSPHRASE,
        contractAddress: FIXTURE_ESCROW,
        sourceAccount: FIXTURE_BUYER,
        assetCode: 'USDC',
        assetIssuer: TESTNET_USDC_ISSUER,
        amount: '999999999',
        sequence: 1002,
        expiresAtMs: 2_000_000,
      }),
      'utf8',
    ).toString('base64');
    expect(() =>
      verifyPreparedEscrowEnvelope(tamperedAmount, makeContext({ sequence: 1002 })),
    ).toThrow(/amount/iu);
  });

  it('rejects partial funding, duplicate conflicting submission, timeout, and secret material', async () => {
    const adapter = new SimulatedTestnetEscrowAdapter({
      profileId: 'pactum-native-escrow',
      pactId: 'pact-adv-1',
      contractAddress: FIXTURE_ESCROW,
      buyer: FIXTURE_BUYER,
      seller: FIXTURE_SELLER,
      resolver: FIXTURE_ARBITRATOR,
      platformAddress: TESTNET_PLATFORM,
      assetCode: 'USDC',
      assetIssuer: TESTNET_USDC_ISSUER,
      expectedAmount: 100_000_000n,
      termsDigest: FIXTURE_TERMS_DIGEST,
    });
    const boundary = new EscrowProviderBoundary(adapter);
    await boundary.deploy(makeContext({ pactId: 'pact-adv-1', operationId: 'adv-dep', sequence: 1 }));

    // Partial funding rejected fail-closed
    await expect(
      boundary.fund(
        makeContext({
          pactId: 'pact-adv-1',
          operationId: 'adv-partial',
          amount: 40_000_000n,
          sequence: 2,
        }),
      ),
    ).rejects.toMatchObject({ code: 'PARTIAL_FUNDING' });

    // Timeout rejected before adapter call
    await expect(
      boundary.fund(
        makeContext({
          pactId: 'pact-adv-1',
          operationId: 'adv-timeout',
          expiresAtMs: 999_999,
          nowMs: 1_000_000,
          sequence: 2,
        }),
      ),
    ).rejects.toMatchObject({ code: 'TRANSACTION_TIMEOUT' });

    // Secret material rejected without echoing seed
    const secret = 'SDJHRQF4GCMIIKAAAQ6IHY42X73FQFLHUULAPSKKD4DFDM7UXWWCRHBE';
    let caught: unknown;
    try {
      await boundary.fund(
        makeContext({
          pactId: 'pact-adv-1',
          operationId: 'adv-secret',
          metadata: { note: secret },
          sequence: 2,
        }),
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toMatchObject({ code: 'SECRET_MATERIAL_REJECTED' });
    expect(JSON.stringify(caught)).not.toContain(secret);

    // Duplicate submission is idempotent; conflicting reuse fails with REPLAY_DETECTED
    const first = await boundary.fund(
      makeContext({ pactId: 'pact-adv-1', operationId: 'adv-fund-ok', sequence: 2 }),
    );
    const dup = await boundary.fund(
      makeContext({ pactId: 'pact-adv-1', operationId: 'adv-fund-ok', sequence: 2 }),
    );
    expect(first.replayed).toBe(false);
    expect(dup.replayed).toBe(true);
    expect(dup.txHash).toBe(first.txHash);

    await expect(
      boundary.fund(
        makeContext({
          pactId: 'pact-adv-1',
          operationId: 'adv-fund-ok',
          signerAddress: FIXTURE_OUTSIDER,
          sequence: 2,
        }),
      ),
    ).rejects.toMatchObject({ code: 'REPLAY_DETECTED' });
  });

  it('detects contradictory events/state and recovers safely from provider outage on retry', async () => {
    let failOnce = true;
    const base = new SimulatedTestnetEscrowAdapter({
      profileId: 'pactum-native-escrow',
      pactId: 'pact-rec-1',
      contractAddress: FIXTURE_ESCROW,
      buyer: FIXTURE_BUYER,
      seller: FIXTURE_SELLER,
      resolver: FIXTURE_ARBITRATOR,
      platformAddress: TESTNET_PLATFORM,
      assetCode: 'USDC',
      assetIssuer: TESTNET_USDC_ISSUER,
      expectedAmount: 100_000_000n,
      termsDigest: FIXTURE_TERMS_DIGEST,
    });

    // Inject transient outage on fund (simulating ambiguous network drop AFTER ledger commit)
    const flakyAdapter = {
      providerId: base.providerId,
      capabilities: base.capabilities,
      accountSupport: base.accountSupport,
      deploy: base.deploy.bind(base),
      read: base.read.bind(base),
      approve: base.approve.bind(base),
      release: base.release.bind(base),
      refund: base.refund.bind(base),
      dispute: base.dispute.bind(base),
      fund: vi.fn(async (ctx: EscrowOperationContext) => {
        const res = await base.fund(ctx);
        if (failOnce) {
          failOnce = false;
          throw new Error('503 upstream provider timeout after broadcast');
        }
        return res;
      }),
    };

    const boundary = new EscrowProviderBoundary(flakyAdapter);
    await boundary.deploy(makeContext({ pactId: 'pact-rec-1', operationId: 'rec-dep', sequence: 1 }));

    await expect(
      boundary.fund(makeContext({ pactId: 'pact-rec-1', operationId: 'rec-fnd-1', sequence: 2 })),
    ).rejects.toMatchObject({ code: 'PROVIDER_OUTAGE', status: 503 });

    // Recovery checks canonical read state: escrow IS already funded (no second deposit allowed!)
    const recovery = await boundary.reconcileAfterOutage({
      pactId: 'pact-rec-1',
      network: 'testnet',
      networkPassphrase: TESTNET_PASSPHRASE,
      contractAddress: FIXTURE_ESCROW,
      expectedStatus: 'funded',
      expectedFundedAmount: 100_000_000n,
      expectedAssetCode: 'USDC',
      expectedAssetIssuer: TESTNET_USDC_ISSUER,
    });
    expect(recovery.recovered).toBe(true);
    expect(recovery.snapshot.status).toBe('funded');
    expect(recovery.snapshot.fundedAmount).toBe(100_000_000n);

    // Contradictory snapshot (released status with non-zero balance) fails closed
    const contradictoryBoundary = new EscrowProviderBoundary({
      providerId: 'contradictory-provider',
      capabilities: {
        deploy: false,
        read: true,
        fund: false,
        approve: false,
        release: false,
        refund: false,
        dispute: false,
      },
      read: async (req) => ({
        pactId: req.pactId,
        contractAddress: req.contractAddress,
        status: 'released',
        fundedAmount: 100_000_000n, // contradiction: released must drain balance to 0
        targetAmount: 100_000_000n,
        assetCode: 'USDC',
        assetIssuer: TESTNET_USDC_ISSUER,
        sequence: 5,
        updatedAtMs: 1_000_500,
      }),
    });

    await expect(
      contradictoryBoundary.reconcileAfterOutage({
        pactId: 'pact-rec-1',
        network: 'testnet',
        networkPassphrase: TESTNET_PASSPHRASE,
        contractAddress: FIXTURE_ESCROW,
        expectedStatus: 'released',
        expectedFundedAmount: 0n,
        expectedAssetCode: 'USDC',
        expectedAssetIssuer: TESTNET_USDC_ISSUER,
      }),
    ).rejects.toMatchObject({ code: 'CONTRADICTORY_PROVIDER_STATE' });
  });

  it('prevents double release when concurrent release requests race on the same pact', async () => {
    const adapter = new SimulatedTestnetEscrowAdapter({
      profileId: 'pactum-native-escrow',
      pactId: 'pact-race-1',
      contractAddress: FIXTURE_ESCROW,
      buyer: FIXTURE_BUYER,
      seller: FIXTURE_SELLER,
      resolver: FIXTURE_ARBITRATOR,
      platformAddress: TESTNET_PLATFORM,
      assetCode: 'USDC',
      assetIssuer: TESTNET_USDC_ISSUER,
      expectedAmount: 100_000_000n,
      termsDigest: FIXTURE_TERMS_DIGEST,
    });
    const boundary = new EscrowProviderBoundary(adapter);
    await boundary.deploy(makeContext({ pactId: 'pact-race-1', operationId: 'r-dep', sequence: 1 }));
    await boundary.fund(makeContext({ pactId: 'pact-race-1', operationId: 'r-fnd', sequence: 2 }));
    await boundary.approve(
      makeContext({
        pactId: 'pact-race-1',
        operationId: 'r-app',
        sequence: 3,
        metadata: { revision: 1, termsDigest: FIXTURE_TERMS_DIGEST },
      }),
    );

    const results = await Promise.allSettled([
      boundary.release(makeContext({ pactId: 'pact-race-1', operationId: 'r-rel-a', sequence: 4 })),
      boundary.release(makeContext({ pactId: 'pact-race-1', operationId: 'r-rel-b', sequence: 5 })),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(adapter.getFeeAccounting().sellerNetAmount).toBe(100_000_000n);
  });
});
