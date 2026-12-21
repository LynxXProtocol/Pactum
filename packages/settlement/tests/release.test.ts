/**
 * PACT-035 / issue #483 — "Implement buyer approval and release authorization".
 *
 * Exercises end-to-end integration across PACT-032 (ExactAmountFunding),
 * PACT-034 (DeliveryLedger), and PACT-035 (ReleaseAuthorizer) against pinned
 * Stellar testnet fixtures:
 *
 * - Pinned testnet registry contract: CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E
 * - Pinned testnet ledger snapshot: 6292302 (closeTime 1797485164, Test SDF Network ; September 2015)
 * - Pinned testnet USDC issuer: GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN
 * - Pinned escrow fixture: CCLVGFF5QV2GSBGS77YBK7XZFDNMUWYKPRJCX7RXFW3PTHVKU477DKLT
 */
import { describe, expect, it } from 'vitest';

import { sha256Hex, toBytes } from '../src/canonical.js';
import { DeliveryLedger } from '../src/delivery.js';
import { isSettlementError, SettlementError } from '../src/errors.js';
import {
  ExactAmountFunding,
  type FundingReceipt,
  type FundingReceiptStore,
} from '../src/funding.js';
import {
  computePreparedReleasePayloadDigest,
  InMemoryReleaseStore,
  ReleaseAuthorizer,
  validateProviderRoleMapping,
  type DisputeSnapshot,
  type PreparedReleaseTransaction,
  type ProviderEscrowState,
  type ProviderReleaseEvent,
  type ProviderReleaseSubmission,
  type ProviderRoleMapping,
  type ProviderSubmissionStatus,
  type ReleaseEnvelopeVerifier,
  type ReleaseEscrowProvider,
  type ReleaseEvent,
  type ReleaseSigner,
} from '../src/release.js';
import {
  expectedNetworkPassphrase,
  isValidAccountAddress,
  isValidContractAddress,
  isValidEscrowAddress,
  isValidSecretSeed,
  STELLAR_NETWORK_PASSPHRASES,
} from '../src/strkey.js';
import { FixedClock, type PactSnapshot, type SettlementPolicy } from '../src/types.js';
import {
  DEFAULT_POLICY,
  DELIVERY_V1,
  DELIVERY_V1_DIGEST,
  DELIVERY_V2,
  DELIVERY_V2_DIGEST,
  EVIDENCE_V1,
  EVIDENCE_V1_DIGEST,
  FIXTURE_ARBITRATOR,
  FIXTURE_BUYER,
  FIXTURE_ESCROW,
  FIXTURE_NOW,
  FIXTURE_OUTSIDER,
  FIXTURE_SELLER,
  FIXTURE_TERMS_DIGEST,
  FixturePactReader,
  FixturePolicyReader,
  makePact,
  makePolicy,
  TESTNET_PINNED_LEDGER,
  TESTNET_PINNED_LEDGER_CLOSE_TIME,
  TESTNET_REGISTRY_CONTRACT,
  TESTNET_USDC_ISSUER,
} from './fixtures.js';

const PINNED_RELEASE_TX_HASH = sha256Hex(toBytes('pactum-testnet-release-tx-fixture-0001'));
const PINNED_FUNDING_TX_HASH = sha256Hex(toBytes('pactum-testnet-funding-tx-fixture-0001'));
const PINNED_ENVELOPE_XDR = Buffer.from('pactum-testnet-release-envelope-v1').toString('base64');

/** Generates a synthetic checksum-valid Stellar StrKey `S...` seed for negative secret-leak tests. */
function makeSyntheticTestSeed(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const payload = new Uint8Array(35);
  payload[0] = 18 << 3; // version byte for S... seed
  payload.fill(7, 1, 33);
  let crc = 0x0000;
  for (let i = 0; i < 33; i++) {
    let code = (crc >>> 8) & 0xff;
    code ^= payload[i]!;
    code ^= code >>> 4;
    crc = (crc << 8) & 0xffff;
    crc ^= code;
    code = (code << 5) & 0xffff;
    crc ^= code;
    code = (code << 7) & 0xffff;
    crc ^= code;
  }
  payload[33] = crc & 0xff;
  payload[34] = (crc >> 8) & 0xff;

  let out = '';
  let value = 0;
  let bits = 0;
  for (const byte of payload) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += alphabet[(value >> bits) & 0x1f]!;
    }
  }
  return out;
}

function makeDefaultRoles(overrides: Partial<ProviderRoleMapping> = {}): ProviderRoleMapping {
  return {
    providerId: 'pactum-soroban-escrow',
    providerVersion: '1.2.0',
    buyerAddress: FIXTURE_BUYER,
    sellerAddress: FIXTURE_SELLER,
    releaseAuthority: FIXTURE_BUYER,
    arbitratorAddress: FIXTURE_ARBITRATOR,
    roleMap: {
      approver: FIXTURE_BUYER,
      releaseSigner: FIXTURE_BUYER,
      serviceProvider: FIXTURE_SELLER,
      receiver: FIXTURE_SELLER,
      disputeResolver: FIXTURE_ARBITRATOR,
    },
    ...overrides,
  };
}

function makeValidPreparedTx(
  pact: PactSnapshot,
  revision: number,
  contentDigest: string,
  now: number,
  overrides: Partial<PreparedReleaseTransaction> = {},
): PreparedReleaseTransaction {
  const base: Omit<PreparedReleaseTransaction, 'payloadDigest' | 'envelopeXdr'> = {
    pactId: pact.pactId,
    network: pact.network,
    networkPassphrase: expectedNetworkPassphrase(pact.network),
    contractAddress: pact.escrowAddress,
    method: 'release',
    asset: pact.asset,
    amount: pact.amount,
    sourceAccount: pact.buyer,
    payeeAddress: pact.seller,
    sequence: 1001n,
    minTime: now,
    maxTime: now + 30,
    requiredSigners: [pact.buyer],
    termsDigest: pact.termsDigest,
    revision,
    contentDigest,
  };
  const merged = { ...base, ...overrides };
  const payloadDigest =
    overrides.payloadDigest ??
    computePreparedReleasePayloadDigest({
      pactId: merged.pactId,
      network: merged.network,
      networkPassphrase: merged.networkPassphrase,
      contractAddress: merged.contractAddress,
      method: merged.method,
      asset: merged.asset,
      amount: merged.amount,
      sourceAccount: merged.sourceAccount,
      payeeAddress: merged.payeeAddress,
      sequence: merged.sequence,
      minTime: merged.minTime,
      maxTime: merged.maxTime,
      requiredSigners: merged.requiredSigners,
      termsDigest: merged.termsDigest,
      revision: merged.revision,
      contentDigest: merged.contentDigest,
    });
  return {
    ...merged,
    payloadDigest,
    envelopeXdr: overrides.envelopeXdr ?? PINNED_ENVELOPE_XDR,
  };
}

interface HarnessOptions {
  pact?: PactSnapshot;
  policies?: readonly SettlementPolicy[];
  buyerAccepted?: boolean;
  sellerAccepted?: boolean;
  termsDigest?: string;
  escrowOverrides?: Partial<ProviderEscrowState>;
  dispute?: DisputeSnapshot;
  fundingReceipt?: FundingReceipt;
  envelopeVerifier?: ReleaseEnvelopeVerifier;
  customNetworkPassphrase?: string;
}

function makeHarness(options: HarnessOptions = {}) {
  const clock = new FixedClock(FIXTURE_NOW);
  const pact = options.pact ?? makePact();
  const pacts = new FixturePactReader([pact]);
  const policies = new FixturePolicyReader(options.policies ?? [makePolicy()]);
  const delivery = new DeliveryLedger({ pacts, policies, clock });
  const store = new InMemoryReleaseStore();
  const events: ReleaseEvent[] = [];

  let escrowState: ProviderEscrowState = {
    escrowAddress: pact.escrowAddress,
    network: pact.network,
    asset: pact.asset,
    balance: pact.amount,
    status: 'funded',
    termsDigest: pact.termsDigest,
    roles: makeDefaultRoles(),
    ...options.escrowOverrides,
  };

  let disputeState: DisputeSnapshot = options.dispute ?? { status: 'none', disputedRevision: null };
  let termsRecord = {
    pactId: pact.pactId,
    digest: options.termsDigest ?? pact.termsDigest,
    buyerAccepted: options.buyerAccepted ?? true,
    sellerAccepted: options.sellerAccepted ?? true,
  };

  let prepareCalls = 0;
  let signCalls = 0;
  let submitCalls = 0;
  let submissionStatus: ProviderSubmissionStatus = { status: 'not_found' };

  let customPrepare:
    | ((
        tx: PreparedReleaseTransaction,
      ) => PreparedReleaseTransaction | Promise<PreparedReleaseTransaction>)
    | null = null;
  let customSubmit:
    | ((
        defaultResult: ProviderReleaseSubmission,
      ) => ProviderReleaseSubmission | Promise<ProviderReleaseSubmission>)
    | null = null;
  let customGetEscrow:
    | ((current: ProviderEscrowState) => ProviderEscrowState | Promise<ProviderEscrowState>)
    | null = null;
  let customSign:
    | ((tx: PreparedReleaseTransaction) => ReturnType<ReleaseSigner['signRelease']>)
    | null = null;

  const provider: ReleaseEscrowProvider = {
    async getEscrowState() {
      if (customGetEscrow) {
        return customGetEscrow(escrowState);
      }
      return escrowState;
    },
    async prepareRelease({ authorization, expectedSequence }) {
      prepareCalls += 1;
      const defaultTx = makeValidPreparedTx(
        pacts.get(authorization.pactId)!,
        authorization.revision,
        authorization.contentDigest,
        clock.nowSeconds(),
        expectedSequence !== undefined ? { sequence: expectedSequence } : {},
      );
      return customPrepare ? customPrepare(defaultTx) : defaultTx;
    },
    async submitRelease({ authorization, preparedTx }) {
      submitCalls += 1;
      const releaseEvent: ProviderReleaseEvent = {
        type: 'released',
        escrowAddress: preparedTx.contractAddress,
        asset: preparedTx.asset,
        amount: preparedTx.amount,
        payeeAddress: preparedTx.payeeAddress,
        revision: authorization.revision,
        contentDigest: authorization.contentDigest,
        termsDigest: authorization.termsDigest,
        transactionHash: PINNED_RELEASE_TX_HASH,
      };
      const defaultSubmission: ProviderReleaseSubmission = {
        transactionHash: PINNED_RELEASE_TX_HASH,
        ledger: TESTNET_PINNED_LEDGER,
        events: [releaseEvent],
      };
      const result = customSubmit ? await customSubmit(defaultSubmission) : defaultSubmission;
      escrowState = {
        ...escrowState,
        balance: 0n,
        status: 'released',
      };
      submissionStatus = {
        status: 'confirmed',
        transactionHash: result.transactionHash,
        ledger: result.ledger,
        events: result.events,
      };
      return result;
    },
    async getSubmissionStatus() {
      return submissionStatus;
    },
  };

  const signer: ReleaseSigner = {
    async signRelease(tx) {
      signCalls += 1;
      if (customSign) {
        return customSign(tx);
      }
      return {
        signerPublicKey: pact.buyer,
        signedPayload: `signed:${tx.payloadDigest}`,
        payloadDigest: tx.payloadDigest,
      };
    },
  };

  const authorizer = new ReleaseAuthorizer({
    pacts,
    policies,
    acceptedTerms: { get: (id) => (id === termsRecord.pactId ? termsRecord : undefined) },
    delivery,
    disputes: { getDisputeState: () => disputeState },
    fundingReceipts: options.fundingReceipt
      ? { getCompletedByPact: () => options.fundingReceipt }
      : undefined,
    provider,
    signer,
    envelopeVerifier: options.envelopeVerifier,
    store,
    clock,
    config: options.customNetworkPassphrase
      ? { customNetworkPassphrase: options.customNetworkPassphrase }
      : undefined,
    onEvent: (event) => events.push(event),
  });

  const deliver = (rev: number, content: string, key = `del-${rev}`) =>
    delivery.submitDelivery({
      pactId: pact.pactId,
      actor: FIXTURE_SELLER,
      expectedRevision: rev,
      content,
      evidence: EVIDENCE_V1,
      idempotencyKey: key,
    }).revision;

  return {
    clock,
    pact,
    pacts,
    policies,
    delivery,
    store,
    events,
    authorizer,
    deliver,
    setEscrowState(next: Partial<ProviderEscrowState>) {
      escrowState = { ...escrowState, ...next };
    },
    setDisputeState(next: DisputeSnapshot) {
      disputeState = next;
    },
    setTermsAccepted(next: Partial<typeof termsRecord>) {
      termsRecord = { ...termsRecord, ...next };
    },
    setSubmissionStatus(next: ProviderSubmissionStatus) {
      submissionStatus = next;
    },
    onPrepare(
      fn:
        | ((
            tx: PreparedReleaseTransaction,
          ) => PreparedReleaseTransaction | Promise<PreparedReleaseTransaction>)
        | null,
    ) {
      customPrepare = fn;
    },
    onSubmit(
      fn:
        | ((
            defaultResult: ProviderReleaseSubmission,
          ) => ProviderReleaseSubmission | Promise<ProviderReleaseSubmission>)
        | null,
    ) {
      customSubmit = fn;
    },
    onGetEscrow(
      fn:
        | ((current: ProviderEscrowState) => ProviderEscrowState | Promise<ProviderEscrowState>)
        | null,
    ) {
      customGetEscrow = fn;
    },
    onSign(
      fn: ((tx: PreparedReleaseTransaction) => ReturnType<ReleaseSigner['signRelease']>) | null,
    ) {
      customSign = fn;
    },
    get counts() {
      return { prepareCalls, signCalls, submitCalls };
    },
  };
}

async function expectSettlementCode(
  fn: () => Promise<unknown> | unknown,
  code: SettlementError['code'],
  forbiddenSecrets: string[] = [],
): Promise<SettlementError> {
  try {
    await fn();
  } catch (error) {
    expect(isSettlementError(error)).toBe(true);
    const err = error as SettlementError;
    expect(err.code).toBe(code);
    const wire = JSON.stringify(err.toJSON());
    expect(wire).not.toContain(DELIVERY_V1);
    for (const secret of forbiddenSecrets) {
      expect(wire).not.toContain(secret);
      expect(err.message).not.toContain(secret);
    }
    return err;
  }
  throw new Error(`Expected SettlementError ${code}, but call succeeded.`);
}

describe('StrKey & testnet artifact validation', () => {
  it('validates pinned public Stellar testnet contract, account, issuer, and secret seed formats', () => {
    expect(isValidContractAddress(TESTNET_REGISTRY_CONTRACT)).toBe(true);
    expect(isValidContractAddress(FIXTURE_ESCROW)).toBe(true);
    expect(isValidEscrowAddress(FIXTURE_ESCROW)).toBe(true);
    expect(isValidAccountAddress(FIXTURE_BUYER)).toBe(true);
    expect(isValidAccountAddress(FIXTURE_SELLER)).toBe(true);
    expect(isValidAccountAddress(TESTNET_USDC_ISSUER)).toBe(true);
    expect(isValidAccountAddress(TESTNET_REGISTRY_CONTRACT)).toBe(false);
    expect(isValidContractAddress(FIXTURE_BUYER)).toBe(false);

    // Corrupted checksum fails closed
    const tampered = `${FIXTURE_BUYER.slice(0, -1)}A`;
    expect(isValidAccountAddress(tampered)).toBe(false);

    const syntheticSeed = makeSyntheticTestSeed();
    expect(isValidSecretSeed(syntheticSeed)).toBe(true);
    expect(isValidSecretSeed(FIXTURE_BUYER)).toBe(false);
    expect(STELLAR_NETWORK_PASSPHRASES.testnet).toBe('Test SDF Network ; September 2015');
    expect(TESTNET_PINNED_LEDGER).toBe(6_292_302);
    expect(TESTNET_PINNED_LEDGER_CLOSE_TIME).toBe(1_797_485_164);
  });
});

describe('PACT-035 happy path & end-to-end PACT-032 + PACT-034 integration', () => {
  it('reports whether a release reservation is active for a pact', () => {
    const h = makeHarness();
    const reservation = {
      pactId: h.pact.pactId,
      idempotencyKey: 'release-in-flight',
      authorizationId: 'authorization-fixture',
      requestFingerprint: 'fingerprint-fixture',
      amount: h.pact.amount,
      status: 'pending_submission' as const,
      sequence: null,
      transactionHash: null,
      createdAt: FIXTURE_NOW,
      updatedAt: FIXTURE_NOW,
    };

    expect(h.authorizer.getReleaseState(h.pact.pactId).hasActiveReservation).toBe(false);
    expect(h.store.reserveExecution(reservation)).toBe(true);
    expect(h.authorizer.getReleaseState(h.pact.pactId).hasActiveReservation).toBe(true);
  });

  it('funds via ExactAmountFunding, records delivery via DeliveryLedger, binds approval, and executes release with fund conservation', async () => {
    const clock = new FixedClock(FIXTURE_NOW);
    const awaitingPact = makePact({ fundingState: 'awaiting_funding' });
    const pacts = new FixturePactReader([awaitingPact]);
    const policies = new FixturePolicyReader([makePolicy()]);
    const terms = {
      pactId: awaitingPact.pactId,
      digest: FIXTURE_TERMS_DIGEST,
      buyerAccepted: true,
      sellerAccepted: true,
    };

    const records = new Map<string, FundingReceipt>();
    const reserved = new Set<string>();
    const receipts: FundingReceiptStore = {
      get: (id, key) => records.get(`${id}:${key}`),
      reserve: (id, key) => {
        const k = `${id}:${key}`;
        if (reserved.has(k)) return false;
        reserved.add(k);
        return true;
      },
      complete: (r) => records.set(`${r.pactId}:${r.idempotencyKey}`, r),
      release: (id, key) => reserved.delete(`${id}:${key}`),
    };

    let escrowBalance = 0n;
    let escrowStatus: ProviderEscrowState['status'] = 'awaiting_funding';
    const funding = new ExactAmountFunding({
      pacts,
      policies,
      acceptedTerms: { get: () => terms },
      receipts,
      escrow: {
        balance: async () => escrowBalance,
        deposit: async ({ amount }) => {
          escrowBalance = amount;
          escrowStatus = 'funded';
          pacts.put(makePact({ fundingState: 'funded' }));
          return PINNED_FUNDING_TX_HASH;
        },
      },
    });

    const fundResult = await funding.fund({
      pactId: awaitingPact.pactId,
      actor: FIXTURE_BUYER,
      idempotencyKey: 'fund-e2e-1',
    });
    expect(fundResult.receipt.amount).toBe(25_000_000n);

    const delivery = new DeliveryLedger({ pacts, policies, clock });
    const rev1 = delivery.submitDelivery({
      pactId: awaitingPact.pactId,
      actor: FIXTURE_SELLER,
      expectedRevision: 1,
      content: DELIVERY_V1,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'deliver-e2e-1',
    }).revision;

    const events: ReleaseEvent[] = [];
    const authorizer = new ReleaseAuthorizer({
      pacts,
      policies,
      acceptedTerms: { get: () => terms },
      delivery,
      fundingReceipts: { getCompletedByPact: () => fundResult.receipt },
      provider: {
        async getEscrowState() {
          return {
            escrowAddress: FIXTURE_ESCROW,
            network: 'testnet',
            asset: { code: 'XLM', issuer: null },
            balance: escrowBalance,
            status: escrowStatus,
            termsDigest: FIXTURE_TERMS_DIGEST,
            roles: makeDefaultRoles(),
          };
        },
        async prepareRelease({ authorization }) {
          return makeValidPreparedTx(
            pacts.get(authorization.pactId)!,
            authorization.revision,
            authorization.contentDigest,
            clock.nowSeconds(),
          );
        },
        async submitRelease({ authorization, preparedTx }) {
          escrowBalance = 0n;
          escrowStatus = 'released';
          return {
            transactionHash: PINNED_RELEASE_TX_HASH,
            ledger: TESTNET_PINNED_LEDGER,
            events: [
              {
                type: 'released',
                escrowAddress: preparedTx.contractAddress,
                asset: preparedTx.asset,
                amount: preparedTx.amount,
                payeeAddress: preparedTx.payeeAddress,
                revision: authorization.revision,
                contentDigest: authorization.contentDigest,
                termsDigest: authorization.termsDigest,
                transactionHash: PINNED_RELEASE_TX_HASH,
              },
            ],
          };
        },
        async getSubmissionStatus() {
          return { status: 'confirmed', transactionHash: PINNED_RELEASE_TX_HASH };
        },
      },
      signer: {
        async signRelease(tx) {
          return {
            signerPublicKey: FIXTURE_BUYER,
            signedPayload: `sig:${tx.payloadDigest}`,
            payloadDigest: tx.payloadDigest,
          };
        },
      },
      clock,
      onEvent: (e) => events.push(e),
    });

    const authResult = await authorizer.authorizeRelease({
      pactId: awaitingPact.pactId,
      actor: FIXTURE_BUYER,
      termsDigest: FIXTURE_TERMS_DIGEST,
      revision: rev1.revision,
      contentDigest: rev1.contentDigest,
      evidenceDigest: rev1.evidenceDigest,
      idempotencyKey: 'auth-e2e-1',
    });

    expect(authResult.duplicate).toBe(false);
    expect(authResult.authorization.status).toBe('authorized');
    expect(delivery.getSettlementApprovalState(awaitingPact.pactId).status).toBe('approved');

    const releaseResult = await authorizer.executeRelease({
      pactId: awaitingPact.pactId,
      actor: FIXTURE_BUYER,
      authorizationId: authResult.authorization.authorizationId,
      expectedAuthorizationDigest: authResult.authorization.authorizationDigest,
      idempotencyKey: 'exec-e2e-1',
      expectedSequence: 1001n,
    });

    expect(releaseResult.duplicate).toBe(false);
    expect(releaseResult.recovered).toBe(false);
    expect(releaseResult.receipt).toMatchObject({
      pactId: awaitingPact.pactId,
      authorizationId: authResult.authorization.authorizationId,
      buyer: FIXTURE_BUYER,
      seller: FIXTURE_SELLER,
      amount: 25_000_000n,
      revision: 1,
      contentDigest: DELIVERY_V1_DIGEST,
      termsDigest: FIXTURE_TERMS_DIGEST,
      transactionHash: PINNED_RELEASE_TX_HASH,
      ledger: TESTNET_PINNED_LEDGER,
    });
    expect(escrowBalance).toBe(0n);
    expect(events.map((e) => e.type)).toEqual(['release.authorized', 'release.confirmed']);
  });

  it('supports issued Stellar assets (USDC) when allow-listed by the pinned policy', async () => {
    const asset = { code: 'USDC', issuer: TESTNET_USDC_ISSUER };
    const pact = makePact({ asset, amount: 50_000_000n });
    const policy = makePolicy({
      supportedAssets: Object.freeze([`USDC:${TESTNET_USDC_ISSUER}`]),
    });
    const h = makeHarness({ pact, policies: [policy] });
    const rev1 = h.deliver(1, DELIVERY_V1);

    const { authorization } = await h.authorizer.authorizeRelease({
      pactId: pact.pactId,
      actor: FIXTURE_BUYER,
      termsDigest: FIXTURE_TERMS_DIGEST,
      revision: rev1.revision,
      contentDigest: rev1.contentDigest,
      idempotencyKey: 'usdc-auth',
    });

    const { receipt } = await h.authorizer.executeRelease({
      pactId: pact.pactId,
      actor: FIXTURE_BUYER,
      authorizationId: authorization.authorizationId,
      idempotencyKey: 'usdc-exec',
    });
    expect(receipt.asset).toEqual(asset);
    expect(receipt.amount).toBe(50_000_000n);
  });
});

describe('terms, delivery binding, and provider role mapping enforcement', () => {
  it('rejects non-buyer actors on authorizeRelease and executeRelease', async () => {
    const h = makeHarness();
    const rev1 = h.deliver(1, DELIVERY_V1);

    await expectSettlementCode(
      () =>
        h.authorizer.authorizeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_SELLER,
          termsDigest: FIXTURE_TERMS_DIGEST,
          revision: 1,
          contentDigest: rev1.contentDigest,
          idempotencyKey: 'seller-auth',
        }),
      'BUYER_ROLE_REQUIRED',
    );

    const { authorization } = await h.authorizer.authorizeRelease({
      pactId: h.pact.pactId,
      actor: FIXTURE_BUYER,
      termsDigest: FIXTURE_TERMS_DIGEST,
      revision: 1,
      contentDigest: rev1.contentDigest,
      idempotencyKey: 'buyer-auth',
    });

    await expectSettlementCode(
      () =>
        h.authorizer.executeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_OUTSIDER,
          authorizationId: authorization.authorizationId,
          idempotencyKey: 'outsider-exec',
        }),
      'BUYER_ROLE_REQUIRED',
    );
  });

  it('rejects unaccepted terms and terms digest mismatches', async () => {
    const h = makeHarness({ sellerAccepted: false });
    const rev1 = h.deliver(1, DELIVERY_V1);

    await expectSettlementCode(
      () =>
        h.authorizer.authorizeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          termsDigest: FIXTURE_TERMS_DIGEST,
          revision: 1,
          contentDigest: rev1.contentDigest,
          idempotencyKey: 'unaccepted-terms',
        }),
      'TERMS_NOT_ACCEPTED',
    );

    h.setTermsAccepted({ sellerAccepted: true });
    await expectSettlementCode(
      () =>
        h.authorizer.authorizeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          termsDigest: DELIVERY_V2_DIGEST,
          revision: 1,
          contentDigest: rev1.contentDigest,
          idempotencyKey: 'wrong-terms',
        }),
      'TERMS_MISMATCH',
    );
  });

  it('enforces provider role mapping and rejects swapped, missing, or colliding roles', async () => {
    const pact = makePact();
    expect(() =>
      validateProviderRoleMapping(pact, makeDefaultRoles({ releaseAuthority: FIXTURE_SELLER })),
    ).toThrow(/releaseAuthority/);

    const h = makeHarness({
      escrowOverrides: {
        roles: makeDefaultRoles({
          roleMap: {
            approver: FIXTURE_BUYER,
            releaseSigner: FIXTURE_SELLER, // adversarial seller mapped as releaseSigner
            serviceProvider: FIXTURE_SELLER,
          },
        }),
      },
    });
    const rev1 = h.deliver(1, DELIVERY_V1);

    await expectSettlementCode(
      () =>
        h.authorizer.authorizeRelease({
          pactId: pact.pactId,
          actor: FIXTURE_BUYER,
          termsDigest: FIXTURE_TERMS_DIGEST,
          revision: 1,
          contentDigest: rev1.contentDigest,
          idempotencyKey: 'bad-role-map',
        }),
      'PROVIDER_ROLE_MISMATCH',
    );

    // Arbitrator colliding with buyer must also fail closed
    h.setEscrowState({
      roles: makeDefaultRoles({ arbitratorAddress: FIXTURE_BUYER, roleMap: undefined }),
    });
    await expectSettlementCode(
      () =>
        h.authorizer.authorizeRelease({
          pactId: pact.pactId,
          actor: FIXTURE_BUYER,
          termsDigest: FIXTURE_TERMS_DIGEST,
          revision: 1,
          contentDigest: rev1.contentDigest,
          idempotencyKey: 'arb-collision',
        }),
      'PROVIDER_ROLE_MISMATCH',
    );

    // Provider version drift between authorize and execute fails closed
    h.setEscrowState({ roles: makeDefaultRoles() });
    const { authorization } = await h.authorizer.authorizeRelease({
      pactId: pact.pactId,
      actor: FIXTURE_BUYER,
      termsDigest: FIXTURE_TERMS_DIGEST,
      revision: 1,
      contentDigest: rev1.contentDigest,
      idempotencyKey: 'good-auth',
      expectedProviderId: 'pactum-soroban-escrow',
      expectedProviderVersion: '1.2.0',
    });

    h.setEscrowState({ roles: makeDefaultRoles({ providerVersion: '2.0.0-mutated' }) });
    await expectSettlementCode(
      () =>
        h.authorizer.executeRelease({
          pactId: pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: authorization.authorizationId,
          idempotencyKey: 'exec-role-drift',
        }),
      'PROVIDER_ROLE_MISMATCH',
    );
  });
});

describe('disputed and changed deliveries cannot consume old approval', () => {
  it('invalidates old authorization when seller submits a newer delivery revision', async () => {
    const h = makeHarness();
    const rev1 = h.deliver(1, DELIVERY_V1, 'rev-1');

    const { authorization } = await h.authorizer.authorizeRelease({
      pactId: h.pact.pactId,
      actor: FIXTURE_BUYER,
      termsDigest: FIXTURE_TERMS_DIGEST,
      revision: rev1.revision,
      contentDigest: rev1.contentDigest,
      evidenceDigest: EVIDENCE_V1_DIGEST,
      idempotencyKey: 'auth-rev-1',
    });

    // Seller delivers revision 2 after buyer authorized revision 1
    h.deliver(2, DELIVERY_V2, 'rev-2');

    await expectSettlementCode(
      () =>
        h.authorizer.executeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: authorization.authorizationId,
          idempotencyKey: 'exec-stale-rev-1',
        }),
      'STALE_REVISION',
    );

    expect(h.counts.signCalls).toBe(0);
    expect(h.counts.submitCalls).toBe(0);
    const updated = h.authorizer.getAuthorization(h.pact.pactId, authorization.authorizationId)!;
    expect(updated.status).toBe('invalidated');
    expect(updated.invalidationReason).toBe('delivery_changed');

    // Replaying authorizeRelease for rev 1 also fails closed
    await expectSettlementCode(
      () =>
        h.authorizer.authorizeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          termsDigest: FIXTURE_TERMS_DIGEST,
          revision: rev1.revision,
          contentDigest: rev1.contentDigest,
          evidenceDigest: EVIDENCE_V1_DIGEST,
          idempotencyKey: 'auth-rev-1',
        }),
      'APPROVAL_INVALIDATED',
    );
  });

  it('blocks and permanently invalidates old approval when pact is disputed or frozen', async () => {
    const h = makeHarness();
    const rev1 = h.deliver(1, DELIVERY_V1);

    const { authorization } = await h.authorizer.authorizeRelease({
      pactId: h.pact.pactId,
      actor: FIXTURE_BUYER,
      termsDigest: FIXTURE_TERMS_DIGEST,
      revision: 1,
      contentDigest: rev1.contentDigest,
      idempotencyKey: 'auth-before-dispute',
    });

    // Pact freezes due to dispute (PACT-038 boundary)
    h.pacts.put(makePact({ lifecycle: 'frozen' }));

    await expectSettlementCode(
      () =>
        h.authorizer.executeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: authorization.authorizationId,
          idempotencyKey: 'exec-while-frozen',
        }),
      'PACT_FROZEN',
    );

    expect(h.counts.submitCalls).toBe(0);
    expect(
      h.authorizer.getAuthorization(h.pact.pactId, authorization.authorizationId)?.status,
    ).toBe('invalidated');

    // Even if lifecycle later unfreezes, the invalidated old authorization CANNOT be consumed
    h.pacts.put(makePact({ lifecycle: 'active' }));
    h.setDisputeState({ status: 'resolved', disputedRevision: 1, requiresReapproval: true });

    await expectSettlementCode(
      () =>
        h.authorizer.executeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: authorization.authorizationId,
          idempotencyKey: 'exec-after-dispute-old-auth',
        }),
      'APPROVAL_INVALIDATED',
    );

    // Re-authorizing the disputed revision without a new delivery/reapproval override is also blocked
    await expectSettlementCode(
      () =>
        h.authorizer.authorizeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          termsDigest: FIXTURE_TERMS_DIGEST,
          revision: 1,
          contentDigest: rev1.contentDigest,
          idempotencyKey: 'auth-disputed-rev-1',
        }),
      'DELIVERY_DISPUTED',
    );
  });
});

describe('malformed or tampered transaction, signer authority, and secret material guards', () => {
  it('rejects tampered network, contract, asset/issuer, amount, payee, sequence, signer, payloadDigest, and XDR before signing', async () => {
    const h = makeHarness();
    const rev1 = h.deliver(1, DELIVERY_V1);
    const { authorization } = await h.authorizer.authorizeRelease({
      pactId: h.pact.pactId,
      actor: FIXTURE_BUYER,
      termsDigest: FIXTURE_TERMS_DIGEST,
      revision: 1,
      contentDigest: rev1.contentDigest,
      idempotencyKey: 'tamper-auth',
    });

    const cases: Array<{
      name: string;
      patch: Partial<PreparedReleaseTransaction>;
      code: SettlementError['code'];
    }> = [
      {
        name: 'wrong network passphrase',
        patch: { networkPassphrase: STELLAR_NETWORK_PASSPHRASES.mainnet },
        code: 'NETWORK_MISMATCH',
      },
      {
        name: 'wrong escrow contract',
        patch: { contractAddress: TESTNET_REGISTRY_CONTRACT },
        code: 'CONTRACT_MISMATCH',
      },
      {
        name: 'wrong asset issuer',
        patch: { asset: { code: 'USDC', issuer: TESTNET_USDC_ISSUER } },
        code: 'ASSET_MISMATCH',
      },
      {
        name: 'tampered amount',
        patch: { amount: 24_999_999n },
        code: 'AMOUNT_MISMATCH',
      },
      {
        name: 'tampered payee redirecting funds to outsider',
        patch: { payeeAddress: FIXTURE_OUTSIDER },
        code: 'PROVIDER_ROLE_MISMATCH',
      },
      {
        name: 'seller added to requiredSigners',
        patch: { requiredSigners: [FIXTURE_BUYER, FIXTURE_SELLER] },
        code: 'SIGNER_AUTHORITY_INVALID',
      },
      {
        name: 'wrong method',
        patch: { method: 'refund' },
        code: 'MALFORMED_TRANSACTION',
      },
      {
        name: 'tampered payloadDigest',
        patch: { payloadDigest: sha256Hex(toBytes('tampered')) },
        code: 'MALFORMED_TRANSACTION',
      },
      {
        name: 'malformed base64 envelopeXdr',
        patch: { envelopeXdr: 'not-valid-xdr!!!' },
        code: 'MALFORMED_TRANSACTION',
      },
      {
        name: 'stale or zero sequence',
        patch: { sequence: 0n },
        code: 'SEQUENCE_MISMATCH',
      },
    ];

    for (const [index, testCase] of cases.entries()) {
      h.onPrepare((tx) =>
        makeValidPreparedTx(h.pact, 1, rev1.contentDigest, h.clock.nowSeconds(), testCase.patch),
      );
      await expectSettlementCode(
        () =>
          h.authorizer.executeRelease({
            pactId: h.pact.pactId,
            actor: FIXTURE_BUYER,
            authorizationId: authorization.authorizationId,
            idempotencyKey: `tamper-${index}`,
          }),
        testCase.code,
      );
    }

    // No tampered transaction was ever signed or submitted
    expect(h.counts.signCalls).toBe(0);
    expect(h.counts.submitCalls).toBe(0);

    // Custom XDR envelopeVerifier rejects tampered raw XDR too
    const hWithVerifier = makeHarness({
      envelopeVerifier: {
        verify() {
          throw new Error('XDR op count mismatch');
        },
      },
    });
    const revVerifier = hWithVerifier.deliver(1, DELIVERY_V1);
    const { authorization: authVerifier } = await hWithVerifier.authorizer.authorizeRelease({
      pactId: hWithVerifier.pact.pactId,
      actor: FIXTURE_BUYER,
      termsDigest: FIXTURE_TERMS_DIGEST,
      revision: 1,
      contentDigest: revVerifier.contentDigest,
      idempotencyKey: 'xdr-verifier-auth',
    });
    await expectSettlementCode(
      () =>
        hWithVerifier.authorizer.executeRelease({
          pactId: hWithVerifier.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: authVerifier.authorizationId,
          idempotencyKey: 'xdr-verifier-exec',
        }),
      'MALFORMED_TRANSACTION',
    );
  });

  it('rejects sequence mismatch, sequence replay, and unauthorized signer public key', async () => {
    const h = makeHarness();
    const rev1 = h.deliver(1, DELIVERY_V1);
    const { authorization } = await h.authorizer.authorizeRelease({
      pactId: h.pact.pactId,
      actor: FIXTURE_BUYER,
      termsDigest: FIXTURE_TERMS_DIGEST,
      revision: 1,
      contentDigest: rev1.contentDigest,
      idempotencyKey: 'seq-auth',
    });

    h.onPrepare(() =>
      makeValidPreparedTx(h.pact, 1, rev1.contentDigest, h.clock.nowSeconds(), { sequence: 555n }),
    );
    await expectSettlementCode(
      () =>
        h.authorizer.executeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: authorization.authorizationId,
          idempotencyKey: 'wrong-seq-2',
          expectedSequence: 1001n,
        }),
      'SEQUENCE_MISMATCH',
    );

    // Pre-consumed sequence fails as REPLAY_DETECTED
    h.store.markSequenceConsumed(FIXTURE_BUYER, 1001n);
    h.onPrepare(null);
    await expectSettlementCode(
      () =>
        h.authorizer.executeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: authorization.authorizationId,
          idempotencyKey: 'replay-seq',
        }),
      'REPLAY_DETECTED',
    );

    // Wrong signer public key returned by signer fails before submit
    h.onPrepare((tx) =>
      makeValidPreparedTx(h.pact, 1, rev1.contentDigest, h.clock.nowSeconds(), { sequence: 1002n }),
    );
    h.onSign(async (tx) => ({
      signerPublicKey: FIXTURE_OUTSIDER,
      signedPayload: `sig:${tx.payloadDigest}`,
      payloadDigest: tx.payloadDigest,
    }));
    await expectSettlementCode(
      () =>
        h.authorizer.executeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: authorization.authorizationId,
          idempotencyKey: 'bad-signer-pk',
        }),
      'SIGNER_AUTHORITY_INVALID',
    );
    expect(h.counts.submitCalls).toBe(0);
  });

  it('rejects and never leaks Stellar secret seeds or private signing fields', async () => {
    const h = makeHarness();
    const rev1 = h.deliver(1, DELIVERY_V1);
    const seed = makeSyntheticTestSeed();

    await expectSettlementCode(
      () =>
        h.authorizer.authorizeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          termsDigest: FIXTURE_TERMS_DIGEST,
          revision: 1,
          contentDigest: rev1.contentDigest,
          idempotencyKey: `leak-${seed}`,
        }),
      'SECRET_MATERIAL_REJECTED',
      [seed],
    );

    const { authorization } = await h.authorizer.authorizeRelease({
      pactId: h.pact.pactId,
      actor: FIXTURE_BUYER,
      termsDigest: FIXTURE_TERMS_DIGEST,
      revision: 1,
      contentDigest: rev1.contentDigest,
      idempotencyKey: 'clean-auth',
    });

    h.onSign(async () => ({
      signerPublicKey: FIXTURE_BUYER,
      signedPayload: seed,
    }));

    await expectSettlementCode(
      () =>
        h.authorizer.executeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: authorization.authorizationId,
          idempotencyKey: 'clean-exec',
        }),
      'SECRET_MATERIAL_REJECTED',
      [seed],
    );
    expect(h.counts.submitCalls).toBe(0);
  });
});

describe('partial funding, duplicate submission, concurrency, and timeout handling', () => {
  it('rejects partial funding on escrow and on PACT-032 funding receipts', async () => {
    const hPartialEscrow = makeHarness({
      escrowOverrides: { balance: 12_500_000n },
    });
    const rev1 = hPartialEscrow.deliver(1, DELIVERY_V1);

    await expectSettlementCode(
      () =>
        hPartialEscrow.authorizer.authorizeRelease({
          pactId: hPartialEscrow.pact.pactId,
          actor: FIXTURE_BUYER,
          termsDigest: FIXTURE_TERMS_DIGEST,
          revision: 1,
          contentDigest: rev1.contentDigest,
          idempotencyKey: 'partial-escrow',
        }),
      'PARTIAL_FUNDING',
    );

    const hPartialReceipt = makeHarness({
      fundingReceipt: {
        idempotencyKey: 'fund-partial',
        pactId: 'pact-fixture-0001',
        amount: 20_000_000n,
        transactionHash: PINNED_FUNDING_TX_HASH,
      },
    });
    const revReceipt = hPartialReceipt.deliver(1, DELIVERY_V1);
    await expectSettlementCode(
      () =>
        hPartialReceipt.authorizer.authorizeRelease({
          pactId: hPartialReceipt.pact.pactId,
          actor: FIXTURE_BUYER,
          termsDigest: FIXTURE_TERMS_DIGEST,
          revision: 1,
          contentDigest: revReceipt.contentDigest,
          idempotencyKey: 'partial-receipt',
        }),
      'PARTIAL_FUNDING',
    );
  });

  it('replays duplicate authorizeRelease and executeRelease safely and blocks concurrent or second releases', async () => {
    const h = makeHarness();
    const rev1 = h.deliver(1, DELIVERY_V1);

    const auth1 = await h.authorizer.authorizeRelease({
      pactId: h.pact.pactId,
      actor: FIXTURE_BUYER,
      termsDigest: FIXTURE_TERMS_DIGEST,
      revision: 1,
      contentDigest: rev1.contentDigest,
      idempotencyKey: 'auth-dup-1',
    });
    const auth2 = await h.authorizer.authorizeRelease({
      pactId: h.pact.pactId,
      actor: FIXTURE_BUYER,
      termsDigest: FIXTURE_TERMS_DIGEST,
      revision: 1,
      contentDigest: rev1.contentDigest,
      idempotencyKey: 'auth-dup-1',
    });
    expect(auth2.duplicate).toBe(true);
    expect(auth2.authorization).toEqual(auth1.authorization);

    // Reusing key with different contentDigest fails
    await expectSettlementCode(
      () =>
        h.authorizer.authorizeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          termsDigest: FIXTURE_TERMS_DIGEST,
          revision: 1,
          contentDigest: DELIVERY_V2_DIGEST,
          idempotencyKey: 'auth-dup-1',
        }),
      'IDEMPOTENCY_KEY_REUSED',
    );

    // Concurrent execution on two keys permits at most one submission
    const [r1, r2] = await Promise.allSettled([
      h.authorizer.executeRelease({
        pactId: h.pact.pactId,
        actor: FIXTURE_BUYER,
        authorizationId: auth1.authorization.authorizationId,
        idempotencyKey: 'exec-concurrent-1',
      }),
      h.authorizer.executeRelease({
        pactId: h.pact.pactId,
        actor: FIXTURE_BUYER,
        authorizationId: auth1.authorization.authorizationId,
        idempotencyKey: 'exec-concurrent-2',
      }),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0]!.reason as SettlementError).code).toBe('RELEASE_IN_PROGRESS');
    expect(h.counts.submitCalls).toBe(1);

    // Duplicate replay on winning key returns the stored receipt without re-submitting
    const replay = await h.authorizer.executeRelease({
      pactId: h.pact.pactId,
      actor: FIXTURE_BUYER,
      authorizationId: auth1.authorization.authorizationId,
      idempotencyKey: 'exec-concurrent-1',
    });
    expect(replay.duplicate).toBe(true);
    expect(h.counts.submitCalls).toBe(1);

    // Second release with a new key is rejected by fund conservation
    await expectSettlementCode(
      () =>
        h.authorizer.executeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: auth1.authorization.authorizationId,
          idempotencyKey: 'exec-second-attempt',
        }),
      'PACT_ALREADY_SETTLED',
    );
  });

  it('rejects expired authorizations and invalid, expired, or unbounded transaction timeouts', async () => {
    const h = makeHarness();
    const rev1 = h.deliver(1, DELIVERY_V1);

    const { authorization } = await h.authorizer.authorizeRelease({
      pactId: h.pact.pactId,
      actor: FIXTURE_BUYER,
      termsDigest: FIXTURE_TERMS_DIGEST,
      revision: 1,
      contentDigest: rev1.contentDigest,
      idempotencyKey: 'ttl-auth',
      ttlSeconds: 60,
    });

    // Unbounded maxTime (0) or expired tx timebounds fail before signing
    h.onPrepare((tx) =>
      makeValidPreparedTx(h.pact, 1, rev1.contentDigest, h.clock.nowSeconds(), { maxTime: 0 }),
    );
    await expectSettlementCode(
      () =>
        h.authorizer.executeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: authorization.authorizationId,
          idempotencyKey: 'unbounded-tx',
        }),
      'TRANSACTION_TIMEOUT',
    );

    h.onPrepare((tx) =>
      makeValidPreparedTx(h.pact, 1, rev1.contentDigest, h.clock.nowSeconds(), {
        minTime: h.clock.nowSeconds() - 100,
        maxTime: h.clock.nowSeconds() - 1,
      }),
    );
    await expectSettlementCode(
      () =>
        h.authorizer.executeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: authorization.authorizationId,
          idempotencyKey: 'expired-tx',
        }),
      'TRANSACTION_TIMEOUT',
    );

    // Advance clock past authorization TTL
    h.onPrepare(null);
    h.clock.advance(61);
    await expectSettlementCode(
      () =>
        h.authorizer.executeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: authorization.authorizationId,
          idempotencyKey: 'expired-auth',
        }),
      'AUTHORIZATION_EXPIRED',
    );
    expect(
      h.authorizer.getAuthorization(h.pact.pactId, authorization.authorizationId)?.status,
    ).toBe('expired');
  });
});

describe('contradictory events, provider outage, retry, and recovery', () => {
  it('fails closed and quarantines contradictory provider events or fund conservation violations', async () => {
    const h = makeHarness();
    const rev1 = h.deliver(1, DELIVERY_V1);
    const { authorization } = await h.authorizer.authorizeRelease({
      pactId: h.pact.pactId,
      actor: FIXTURE_BUYER,
      termsDigest: FIXTURE_TERMS_DIGEST,
      revision: 1,
      contentDigest: rev1.contentDigest,
      idempotencyKey: 'contradiction-auth',
    });

    // Contradictory refunded event during release submission
    h.onSubmit((def) => ({
      ...def,
      events: [
        ...(def.events ?? []),
        {
          type: 'refunded',
          escrowAddress: h.pact.escrowAddress,
          asset: h.pact.asset,
          amount: h.pact.amount,
          transactionHash: PINNED_RELEASE_TX_HASH,
        },
      ],
    }));

    await expectSettlementCode(
      () =>
        h.authorizer.executeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: authorization.authorizationId,
          idempotencyKey: 'exec-contradiction-event',
        }),
      'CONTRADICTORY_PROVIDER_STATE',
    );
    expect(h.store.getReservation(h.pact.pactId, 'exec-contradiction-event')?.status).toBe(
      'contradiction',
    );

    // Fund conservation violation: provider claims released but escrow still holds funds
    const h2 = makeHarness();
    const rev2 = h2.deliver(1, DELIVERY_V1);
    const { authorization: auth2 } = await h2.authorizer.authorizeRelease({
      pactId: h2.pact.pactId,
      actor: FIXTURE_BUYER,
      termsDigest: FIXTURE_TERMS_DIGEST,
      revision: 1,
      contentDigest: rev2.contentDigest,
      idempotencyKey: 'conservation-auth',
    });
    h2.onGetEscrow((current) => ({ ...current, status: 'released', balance: 5_000_000n }));
    // Initial check inside authorize already passed; override after authorize:
    const h3 = makeHarness();
    const rev3 = h3.deliver(1, DELIVERY_V1);
    const { authorization: auth3 } = await h3.authorizer.authorizeRelease({
      pactId: h3.pact.pactId,
      actor: FIXTURE_BUYER,
      termsDigest: FIXTURE_TERMS_DIGEST,
      revision: 1,
      contentDigest: rev3.contentDigest,
      idempotencyKey: 'conservation-auth-3',
    });
    let escrowReads = 0;
    h3.onGetEscrow((current) => {
      escrowReads += 1;
      // First read during executeRelease pre-check is healthy; second read post-submit leaks balance
      if (escrowReads >= 2) {
        return { ...current, status: 'released', balance: 5_000_000n };
      }
      return current;
    });
    await expectSettlementCode(
      () =>
        h3.authorizer.executeRelease({
          pactId: h3.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: auth3.authorizationId,
          idempotencyKey: 'exec-conservation-fail',
        }),
      'FUND_CONSERVATION_VIOLATION',
    );
    expect(
      h3.authorizer.getReleaseReceipt(h3.pact.pactId, 'exec-conservation-fail'),
    ).toBeUndefined();
    void auth2;
  });

  it('recovers cleanly from provider outage during prepareRelease (safe retry) and submitRelease (reconcile)', async () => {
    const h = makeHarness();
    const rev1 = h.deliver(1, DELIVERY_V1);
    const { authorization } = await h.authorizer.authorizeRelease({
      pactId: h.pact.pactId,
      actor: FIXTURE_BUYER,
      termsDigest: FIXTURE_TERMS_DIGEST,
      revision: 1,
      contentDigest: rev1.contentDigest,
      idempotencyKey: 'outage-auth',
    });

    // 1. Outage during prepareRelease (pre-submission) -> safe retry succeeds
    h.onPrepare(() => {
      throw new Error('Soroban RPC 503');
    });
    await expectSettlementCode(
      () =>
        h.authorizer.executeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: authorization.authorizationId,
          idempotencyKey: 'exec-outage-prepare',
        }),
      'PROVIDER_OUTAGE',
    );
    h.onPrepare(null);

    // 2. Ambiguous outage during submitRelease -> reservation kept, blind retry blocked, reconcile recovers
    let submitLandedOnChain = false;
    h.onSubmit(() => {
      submitLandedOnChain = true;
      h.setEscrowState({ balance: 0n, status: 'released' });
      h.setSubmissionStatus({
        status: 'confirmed',
        transactionHash: PINNED_RELEASE_TX_HASH,
        ledger: TESTNET_PINNED_LEDGER,
        events: [
          {
            type: 'released',
            escrowAddress: h.pact.escrowAddress,
            asset: h.pact.asset,
            amount: h.pact.amount,
            payeeAddress: h.pact.seller,
            revision: 1,
            contentDigest: rev1.contentDigest,
            termsDigest: FIXTURE_TERMS_DIGEST,
            transactionHash: PINNED_RELEASE_TX_HASH,
          },
        ],
      });
      throw new Error('Gateway timeout after broadcast');
    });

    await expectSettlementCode(
      () =>
        h.authorizer.executeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: authorization.authorizationId,
          idempotencyKey: 'exec-outage-prepare',
        }),
      'PROVIDER_OUTAGE',
    );
    expect(submitLandedOnChain).toBe(true);

    // Blind retry with same OR new idempotency key is blocked while pending_submission
    await expectSettlementCode(
      () =>
        h.authorizer.executeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: authorization.authorizationId,
          idempotencyKey: 'exec-outage-prepare',
        }),
      'RELEASE_IN_PROGRESS',
    );

    // Reconcile recovers the confirmed on-chain release and completes the receipt
    const reconciled = await h.authorizer.reconcileRelease({
      pactId: h.pact.pactId,
      idempotencyKey: 'exec-outage-prepare',
    });
    expect(reconciled.status).toBe('confirmed');
    expect(reconciled.recovered).toBe(true);
    expect(reconciled.receipt?.transactionHash).toBe(PINNED_RELEASE_TX_HASH);

    // Subsequent executeRelease replay returns duplicate: true with no second submission
    const replay = await h.authorizer.executeRelease({
      pactId: h.pact.pactId,
      actor: FIXTURE_BUYER,
      authorizationId: authorization.authorizationId,
      idempotencyKey: 'exec-outage-prepare',
    });
    expect(replay.duplicate).toBe(true);
    expect(replay.receipt.transactionHash).toBe(PINNED_RELEASE_TX_HASH);
    expect(h.counts.submitCalls).toBe(1);
  });

  it('resets a definitively failed submission on reconcile so a clean retry succeeds, and detects contradictory reconcile status', async () => {
    const h = makeHarness();
    const rev1 = h.deliver(1, DELIVERY_V1);
    const { authorization } = await h.authorizer.authorizeRelease({
      pactId: h.pact.pactId,
      actor: FIXTURE_BUYER,
      termsDigest: FIXTURE_TERMS_DIGEST,
      revision: 1,
      contentDigest: rev1.contentDigest,
      idempotencyKey: 'fail-recover-auth',
    });

    // Submit throws timeout and transaction did NOT land on chain
    h.onSubmit(() => {
      h.setSubmissionStatus({ status: 'expired' });
      throw new Error('RPC connection reset');
    });

    await expectSettlementCode(
      () =>
        h.authorizer.executeRelease({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: authorization.authorizationId,
          idempotencyKey: 'exec-fail-recover',
        }),
      'PROVIDER_OUTAGE',
    );

    const rec = await h.authorizer.reconcileRelease({
      pactId: h.pact.pactId,
      idempotencyKey: 'exec-fail-recover',
    });
    expect(rec.status).toBe('failed_recoverable');
    expect(rec.receipt).toBeNull();

    // Retry on the same key now succeeds cleanly
    h.onSubmit(null);
    const retried = await h.authorizer.executeRelease({
      pactId: h.pact.pactId,
      actor: FIXTURE_BUYER,
      authorizationId: authorization.authorizationId,
      idempotencyKey: 'exec-fail-recover',
    });
    expect(retried.duplicate).toBe(false);
    expect(retried.receipt.transactionHash).toBe(PINNED_RELEASE_TX_HASH);

    // Contradictory reconcile check: pending submission when escrow is refunded
    const hContra = makeHarness();
    const revC = hContra.deliver(1, DELIVERY_V1);
    const { authorization: authC } = await hContra.authorizer.authorizeRelease({
      pactId: hContra.pact.pactId,
      actor: FIXTURE_BUYER,
      termsDigest: FIXTURE_TERMS_DIGEST,
      revision: 1,
      contentDigest: revC.contentDigest,
      idempotencyKey: 'contra-reconcile-auth',
    });
    hContra.onSubmit(() => {
      hContra.setSubmissionStatus({ status: 'pending' });
      hContra.setEscrowState({ status: 'refunded', balance: 0n });
      throw new Error('Timeout');
    });
    await expectSettlementCode(
      () =>
        hContra.authorizer.executeRelease({
          pactId: hContra.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: authC.authorizationId,
          idempotencyKey: 'contra-reconcile-exec',
        }),
      'PROVIDER_OUTAGE',
    );
    await expectSettlementCode(
      () =>
        hContra.authorizer.reconcileRelease({
          pactId: hContra.pact.pactId,
          idempotencyKey: 'contra-reconcile-exec',
        }),
      'CONTRADICTORY_PROVIDER_STATE',
    );

    // Provider released event with mismatched payeeAddress is rejected as contradictory
    const hPayeeEvent = makeHarness();
    const revPE = hPayeeEvent.deliver(1, DELIVERY_V1);
    const { authorization: authPE } = await hPayeeEvent.authorizer.authorizeRelease({
      pactId: hPayeeEvent.pact.pactId,
      actor: FIXTURE_BUYER,
      termsDigest: FIXTURE_TERMS_DIGEST,
      revision: 1,
      contentDigest: revPE.contentDigest,
      idempotencyKey: 'payee-event-auth',
    });
    hPayeeEvent.onSubmit((def) => ({
      ...def,
      events: [
        {
          type: 'released',
          escrowAddress: hPayeeEvent.pact.escrowAddress,
          asset: hPayeeEvent.pact.asset,
          amount: hPayeeEvent.pact.amount,
          payeeAddress: FIXTURE_OUTSIDER,
          revision: 1,
          contentDigest: revPE.contentDigest,
          termsDigest: FIXTURE_TERMS_DIGEST,
          transactionHash: PINNED_RELEASE_TX_HASH,
        },
      ],
    }));
    await expectSettlementCode(
      () =>
        hPayeeEvent.authorizer.executeRelease({
          pactId: hPayeeEvent.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: authPE.authorizationId,
          idempotencyKey: 'payee-event-exec',
        }),
      'CONTRADICTORY_PROVIDER_STATE',
    );

    // Outage on post-submit escrow balance verification is recovered via reconcileRelease
    const hPostOutage = makeHarness();
    const revPO = hPostOutage.deliver(1, DELIVERY_V1);
    const { authorization: authPO } = await hPostOutage.authorizer.authorizeRelease({
      pactId: hPostOutage.pact.pactId,
      actor: FIXTURE_BUYER,
      termsDigest: FIXTURE_TERMS_DIGEST,
      revision: 1,
      contentDigest: revPO.contentDigest,
      idempotencyKey: 'post-outage-auth',
    });
    let reads = 0;
    hPostOutage.onGetEscrow((current) => {
      reads += 1;
      if (reads === 2) {
        throw new Error('Post-submit RPC timeout');
      }
      return current;
    });
    await expectSettlementCode(
      () =>
        hPostOutage.authorizer.executeRelease({
          pactId: hPostOutage.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: authPO.authorizationId,
          idempotencyKey: 'post-outage-exec',
        }),
      'PROVIDER_OUTAGE',
    );
    const recoveredPostOutage = await hPostOutage.authorizer.reconcileRelease({
      pactId: hPostOutage.pact.pactId,
      idempotencyKey: 'post-outage-exec',
    });
    expect(recoveredPostOutage.status).toBe('confirmed');
    expect(recoveredPostOutage.recovered).toBe(true);
    expect(
      hPostOutage.authorizer.getReleaseState(hPostOutage.pact.pactId).completedReceipt
        ?.transactionHash,
    ).toBe(PINNED_RELEASE_TX_HASH);
  });
});
