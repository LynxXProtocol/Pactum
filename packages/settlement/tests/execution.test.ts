/**
 * PACT-036 / issue #484 — "Implement idempotent settlement execution".
 *
 * Covers durable transaction attempt persistence, canonical ledger inspection
 * before retry, the confirmed-transfer + fee-accounting gate before marking
 * `paid`, and adversarial failure/recovery modes against pinned public Stellar
 * testnet fixtures:
 *
 * - Registry contract: CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E
 * - Pinned ledger: 6292302 (closeTime 1797485164, Test SDF Network ; September 2015)
 * - Pinned USDC issuer: GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN
 * - Fixture escrow: CCLVGFF5QV2GSBGS77YBK7XZFDNMUWYKPRJCX7RXFW3PTHVKU477DKLT
 */
import { describe, expect, it } from 'vitest';

import { digestCanonical, sha256Hex, toBytes } from '../src/canonical.js';
import { DeliveryLedger } from '../src/delivery.js';
import { isSettlementError, SettlementError } from '../src/errors.js';
import {
  computePreparedSettlementEnvelopeDigest,
  EXECUTION_NETWORK_PASSPHRASES,
  IdempotentSettlementExecutor,
  InMemorySettlementExecutionStore,
  type CanonicalTransactionInspection,
  type EscrowSnapshot,
  type ExecutionEvent,
  type PreparedSettlementTx,
  type SettlementAuthorization,
  type SettlementChainAdapter,
  type SettlementEnvelopeVerifier,
  type SettlementSubmissionResult,
  type SettlementTxSigner,
} from '../src/execution.js';
import {
  ExactAmountFunding,
  type FundingReceipt,
  type FundingReceiptStore,
} from '../src/funding.js';
import { FixedClock, type PactSnapshot, type SettlementPolicy } from '../src/types.js';
import {
  DELIVERY_V1,
  DELIVERY_V1_DIGEST,
  DELIVERY_V2,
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

const PINNED_TX_HASH_1 = sha256Hex(toBytes('pactum-testnet-exec-tx-attempt-1'));
const PINNED_TX_HASH_2 = sha256Hex(toBytes('pactum-testnet-exec-tx-attempt-2'));
const PINNED_FUNDING_TX_HASH = sha256Hex(toBytes('pactum-testnet-funding-tx-0001'));
const PINNED_ENVELOPE_XDR = Buffer.from('pactum-testnet-settlement-envelope-v1').toString('base64');

/** Generates a synthetic checksum-valid StrKey `S...` seed for negative secret-leak tests. */
function makeSyntheticTestSeed(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const payload = new Uint8Array(35);
  payload[0] = 18 << 3;
  payload.fill(9, 1, 33);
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

function makeAuthorization(
  pact: PactSnapshot,
  overrides: Partial<SettlementAuthorization> = {},
): SettlementAuthorization {
  const base: Omit<SettlementAuthorization, 'authorizationDigest' | 'authorizationId'> = {
    pactId: pact.pactId,
    buyer: pact.buyer,
    seller: pact.seller,
    network: pact.network,
    escrowAddress: pact.escrowAddress,
    asset: pact.asset,
    amount: pact.amount,
    termsDigest: pact.termsDigest,
    revision: 1,
    contentDigest: DELIVERY_V1_DIGEST,
    evidenceDigest: EVIDENCE_V1_DIGEST,
    policyId: pact.acceptedPolicyId,
    policyVersion: pact.acceptedPolicyVersion,
    expiresAt: FIXTURE_NOW + 3_600,
    status: 'authorized',
  };
  const merged = { ...base, ...overrides };
  const digest = digestCanonical(merged);
  return Object.freeze({
    ...merged,
    authorizationDigest: overrides.authorizationDigest ?? digest,
    authorizationId: overrides.authorizationId ?? `relauth-${digest.slice(0, 24)}`,
  });
}

function makePreparedTx(
  pact: PactSnapshot,
  overrides: Partial<PreparedSettlementTx> = {},
): PreparedSettlementTx {
  const grossAmount = overrides.grossAmount ?? pact.amount;
  const protocolFeeAmount = overrides.protocolFeeAmount ?? 0n;
  const netPayeeAmount = overrides.netPayeeAmount ?? grossAmount - protocolFeeAmount;
  const base: Omit<PreparedSettlementTx, 'envelopeDigest' | 'transactionHash' | 'envelopeXdr'> = {
    pactId: pact.pactId,
    network: pact.network,
    networkPassphrase: EXECUTION_NETWORK_PASSPHRASES.testnet,
    contractAddress: pact.escrowAddress,
    method: 'release',
    asset: pact.asset,
    grossAmount,
    protocolFeeAmount,
    netPayeeAmount,
    feeCollector: overrides.feeCollector ?? null,
    maxNetworkFeeStroops: overrides.maxNetworkFeeStroops ?? 100_000n,
    sourceAccount: pact.buyer,
    payeeAddress: pact.seller,
    sequence: overrides.sequence ?? 5001n,
    minTime: overrides.minTime ?? FIXTURE_NOW,
    maxTime: overrides.maxTime ?? FIXTURE_NOW + 30,
    requiredSigners: overrides.requiredSigners ?? [pact.buyer],
    termsDigest: pact.termsDigest,
    revision: overrides.revision ?? 1,
    contentDigest: overrides.contentDigest ?? DELIVERY_V1_DIGEST,
  };
  const merged = { ...base, ...overrides };
  const envelopeDigest =
    overrides.envelopeDigest ??
    computePreparedSettlementEnvelopeDigest({
      pactId: merged.pactId,
      network: merged.network,
      networkPassphrase: merged.networkPassphrase,
      contractAddress: merged.contractAddress,
      method: merged.method,
      asset: merged.asset,
      grossAmount: merged.grossAmount,
      protocolFeeAmount: merged.protocolFeeAmount,
      netPayeeAmount: merged.netPayeeAmount,
      feeCollector: merged.feeCollector,
      maxNetworkFeeStroops: merged.maxNetworkFeeStroops,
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
    envelopeDigest,
    envelopeXdr: overrides.envelopeXdr ?? PINNED_ENVELOPE_XDR,
    transactionHash: overrides.transactionHash,
  };
}

interface HarnessOptions {
  pact?: PactSnapshot;
  policies?: readonly SettlementPolicy[];
  approveDelivery?: boolean;
  escrowOverrides?: Partial<EscrowSnapshot>;
  authOverrides?: Partial<SettlementAuthorization>;
  envelopeVerifier?: SettlementEnvelopeVerifier;
}

function makeHarness(options: HarnessOptions = {}) {
  const clock = new FixedClock(FIXTURE_NOW);
  const pact = options.pact ?? makePact();
  const pacts = new FixturePactReader([pact]);
  const policies = new FixturePolicyReader(options.policies ?? [makePolicy()]);
  const delivery = new DeliveryLedger({ pacts, policies, clock });
  const store = new InMemorySettlementExecutionStore();
  const events: ExecutionEvent[] = [];

  delivery.submitDelivery({
    pactId: pact.pactId,
    actor: FIXTURE_SELLER,
    expectedRevision: 1,
    content: DELIVERY_V1,
    evidence: EVIDENCE_V1,
    idempotencyKey: 'deliver-v1',
  });
  if (options.approveDelivery !== false) {
    delivery.approveDelivery({
      pactId: pact.pactId,
      actor: FIXTURE_BUYER,
      revision: 1,
      contentDigest: DELIVERY_V1_DIGEST,
    });
  }

  let auth = makeAuthorization(pact, options.authOverrides);
  const authMap = new Map<string, SettlementAuthorization>([
    [`${pact.pactId}:${auth.authorizationId}`, auth],
  ]);

  let escrow: EscrowSnapshot = {
    escrowAddress: pact.escrowAddress,
    network: pact.network,
    asset: pact.asset,
    balance: pact.amount,
    status: 'funded',
    ...options.escrowOverrides,
  };

  let prepareCalls = 0;
  let signCalls = 0;
  let submitCalls = 0;
  let inspectCalls = 0;
  let nextSequence = 5001n;

  let customGetEscrow: ((cur: EscrowSnapshot) => EscrowSnapshot | Promise<EscrowSnapshot>) | null =
    null;
  let customPrepare:
    | ((tx: PreparedSettlementTx) => PreparedSettlementTx | Promise<PreparedSettlementTx>)
    | null = null;
  let customSubmit:
    | ((
        tx: PreparedSettlementTx,
        attemptNumber: number,
      ) => SettlementSubmissionResult | Promise<SettlementSubmissionResult>)
    | null = null;
  let customInspect:
    | ((
        input: Parameters<SettlementChainAdapter['inspectCanonicalTransaction']>[0],
      ) => CanonicalTransactionInspection | Promise<CanonicalTransactionInspection>)
    | null = null;
  let customSign:
    | ((tx: PreparedSettlementTx) => ReturnType<SettlementTxSigner['signTransaction']>)
    | null = null;

  let lastInspection: CanonicalTransactionInspection = {
    status: 'not_found',
    currentLedgerCloseTime: FIXTURE_NOW,
    escrowBalance: escrow.balance,
    escrowStatus: escrow.status,
  };

  const adapter: SettlementChainAdapter = {
    async getEscrowState() {
      if (customGetEscrow) return customGetEscrow(escrow);
      return escrow;
    },
    async prepareTransaction({
      authorization,
      protocolFeeAmount,
      netPayeeAmount,
      feeCollector,
      maxNetworkFeeStroops,
      minTime,
      maxTime,
      expectedSequence,
    }) {
      prepareCalls += 1;
      const seq = expectedSequence ?? nextSequence++;
      const defaultTx = makePreparedTx(pacts.get(authorization.pactId)!, {
        protocolFeeAmount,
        netPayeeAmount,
        feeCollector,
        maxNetworkFeeStroops,
        minTime,
        maxTime,
        sequence: seq,
      });
      return customPrepare ? customPrepare(defaultTx) : defaultTx;
    },
    async submitTransaction({ attempt, preparedTx }) {
      submitCalls += 1;
      if (customSubmit) {
        return customSubmit(preparedTx, attempt.attemptNumber);
      }
      const txHash = attempt.attemptNumber === 1 ? PINNED_TX_HASH_1 : PINNED_TX_HASH_2;
      escrow = { ...escrow, balance: 0n, status: 'released' };
      const transfers = [
        {
          type: 'payout' as const,
          fromAddress: preparedTx.contractAddress,
          toAddress: preparedTx.payeeAddress,
          asset: preparedTx.asset,
          amount: preparedTx.netPayeeAmount,
          transactionHash: txHash,
        },
        ...(preparedTx.protocolFeeAmount > 0n && preparedTx.feeCollector
          ? [
              {
                type: 'protocol_fee' as const,
                fromAddress: preparedTx.contractAddress,
                toAddress: preparedTx.feeCollector,
                asset: preparedTx.asset,
                amount: preparedTx.protocolFeeAmount,
                transactionHash: txHash,
              },
            ]
          : []),
      ];
      lastInspection = {
        status: 'confirmed',
        transactionHash: txHash,
        ledger: TESTNET_PINNED_LEDGER + attempt.attemptNumber - 1,
        ledgerCloseTime: clock.nowSeconds(),
        currentLedgerCloseTime: clock.nowSeconds(),
        chargedNetworkFeeStroops: 12_500n,
        feeSourceAccount: preparedTx.sourceAccount,
        transfers,
        escrowBalance: 0n,
        escrowStatus: 'released',
      };
      return { transactionHash: txHash, status: 'confirmed' };
    },
    async inspectCanonicalTransaction(input) {
      inspectCalls += 1;
      if (customInspect) return customInspect(input);
      return lastInspection;
    },
  };

  const signer: SettlementTxSigner = {
    async signTransaction(tx) {
      signCalls += 1;
      if (customSign) return customSign(tx);
      return {
        signerPublicKey: pact.buyer,
        signedPayload: `sig:${tx.envelopeDigest}`,
        envelopeDigest: tx.envelopeDigest,
      };
    },
  };

  const executor = new IdempotentSettlementExecutor({
    pacts,
    policies,
    authorizations: { get: (id, authId) => authMap.get(`${id}:${authId}`) },
    delivery,
    adapter,
    signer,
    store,
    clock,
    envelopeVerifier: options.envelopeVerifier,
    onEvent: (e) => events.push(e),
  });

  return {
    clock,
    pact,
    pacts,
    delivery,
    store,
    events,
    executor,
    auth,
    setAuthorization(next: SettlementAuthorization) {
      auth = next;
      authMap.set(`${next.pactId}:${next.authorizationId}`, next);
    },
    setEscrow(next: Partial<EscrowSnapshot>) {
      escrow = { ...escrow, ...next };
    },
    setInspection(next: CanonicalTransactionInspection) {
      lastInspection = next;
    },
    onGetEscrow(fn: typeof customGetEscrow) {
      customGetEscrow = fn;
    },
    onPrepare(fn: typeof customPrepare) {
      customPrepare = fn;
    },
    onSubmit(fn: typeof customSubmit) {
      customSubmit = fn;
    },
    onInspect(fn: typeof customInspect) {
      customInspect = fn;
    },
    onSign(fn: typeof customSign) {
      customSign = fn;
    },
    get counts() {
      return { prepareCalls, signCalls, submitCalls, inspectCalls };
    },
  };
}

async function expectCode(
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

describe('PACT-036 happy path & fee accounting', () => {
  it('funds via PACT-032, delivers via PACT-034, persists attempt, verifies transfer + fee accounting, and marks paid', async () => {
    const clock = new FixedClock(FIXTURE_NOW);
    const pactFunding = makePact({ fundingState: 'awaiting_funding' });
    const pacts = new FixturePactReader([pactFunding]);
    const policies = new FixturePolicyReader([makePolicy()]);
    const records = new Map<string, FundingReceipt>();
    const reserved = new Set<string>();
    const fundingStore: FundingReceiptStore = {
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
    let balance = 0n;
    const funding = new ExactAmountFunding({
      pacts,
      policies,
      acceptedTerms: {
        get: () => ({
          pactId: pactFunding.pactId,
          digest: FIXTURE_TERMS_DIGEST,
          buyerAccepted: true,
          sellerAccepted: true,
        }),
      },
      receipts: fundingStore,
      escrow: {
        balance: async () => balance,
        deposit: async ({ amount }) => {
          balance = amount;
          pacts.put(makePact({ fundingState: 'funded' }));
          return PINNED_FUNDING_TX_HASH;
        },
      },
    });
    await funding.fund({
      pactId: pactFunding.pactId,
      actor: FIXTURE_BUYER,
      idempotencyKey: 'fund-1',
    });

    const h = makeHarness({ pact: pacts.get(pactFunding.pactId)! });
    const res = await h.executor.execute({
      pactId: h.pact.pactId,
      actor: FIXTURE_BUYER,
      authorizationId: h.auth.authorizationId,
      expectedAuthorizationDigest: h.auth.authorizationDigest,
      idempotencyKey: 'exec-happy-1',
      protocolFeeAmount: 500_000n,
      feeCollector: FIXTURE_ARBITRATOR,
      maxNetworkFeeStroops: 100_000n,
    });

    expect(res.status).toBe('paid');
    expect(res.duplicate).toBe(false);
    expect(res.recovered).toBe(false);
    expect(res.execution.paymentStatus).toBe('paid');
    expect(res.attempt).toMatchObject({
      attemptNumber: 1,
      status: 'confirmed',
      canonicalStatus: 'confirmed',
      canonicalLedger: TESTNET_PINNED_LEDGER,
      transactionHash: PINNED_TX_HASH_1,
    });
    expect(res.receipt?.feeAccounting).toEqual({
      grossEscrowAmount: 25_000_000n,
      protocolFeeAmount: 500_000n,
      netPayeeAmount: 24_500_000n,
      feeCollector: FIXTURE_ARBITRATOR,
      maxNetworkFeeStroops: 100_000n,
      chargedNetworkFeeStroops: 12_500n,
      feeSourceAccount: FIXTURE_BUYER,
      escrowBalanceBefore: 25_000_000n,
      escrowBalanceAfter: 0n,
    });
    expect(res.receipt?.transferProof.amount).toBe(24_500_000n);
    expect(res.receipt?.transferProof.protocolFeeTransfer?.amount).toBe(500_000n);
    expect(h.events.map((e) => e.type)).toEqual(['execution.attempt_persisted', 'execution.paid']);
  });

  it('supports issued Stellar USDC asset when allow-listed by pinned policy', async () => {
    const asset = { code: 'USDC', issuer: TESTNET_USDC_ISSUER };
    const pact = makePact({ asset, amount: 40_000_000n });
    const h = makeHarness({
      pact,
      policies: [makePolicy({ supportedAssets: Object.freeze([`USDC:${TESTNET_USDC_ISSUER}`]) })],
    });
    const res = await h.executor.execute({
      pactId: pact.pactId,
      actor: FIXTURE_BUYER,
      authorizationId: h.auth.authorizationId,
      idempotencyKey: 'exec-usdc-1',
    });
    expect(res.status).toBe('paid');
    expect(res.receipt?.asset).toEqual(asset);
    expect(res.receipt?.ledger).toBe(TESTNET_PINNED_LEDGER);
  });
});

describe('never mark paid before confirmed transfer and fee accounting', () => {
  it('stays awaiting_confirmation when canonical transaction is still pending after submission', async () => {
    const h = makeHarness();
    h.onSubmit(async () => {
      h.setInspection({
        status: 'pending',
        transactionHash: PINNED_TX_HASH_1,
        currentLedgerCloseTime: FIXTURE_NOW + 5,
        escrowBalance: h.pact.amount,
        escrowStatus: 'funded',
      });
      return { transactionHash: PINNED_TX_HASH_1, status: 'pending' };
    });

    const res = await h.executor.execute({
      pactId: h.pact.pactId,
      actor: FIXTURE_BUYER,
      authorizationId: h.auth.authorizationId,
      idempotencyKey: 'exec-pending',
    });

    expect(res.status).toBe('awaiting_confirmation');
    expect(res.receipt).toBeNull();
    expect(h.executor.getExecution(h.pact.pactId, 'exec-pending')?.paymentStatus).toBe(
      'awaiting_confirmation',
    );
    expect(h.executor.getAttempts(h.pact.pactId)).toHaveLength(1);

    // Retrying while still pending inspects canonical status and refuses a second submission
    await expectCode(
      () =>
        h.executor.execute({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: h.auth.authorizationId,
          idempotencyKey: 'exec-pending',
        }),
      'ATTEMPT_IN_FLIGHT',
    );
    expect(h.counts.submitCalls).toBe(1);
  });

  it('refuses to mark paid when confirmed transaction lacks transfer proof or valid fee accounting', async () => {
    // Case A: Confirmed tx with empty transfers
    const hNoTransfer = makeHarness();
    hNoTransfer.onSubmit(async () => {
      hNoTransfer.setInspection({
        status: 'confirmed',
        transactionHash: PINNED_TX_HASH_1,
        ledger: TESTNET_PINNED_LEDGER,
        ledgerCloseTime: TESTNET_PINNED_LEDGER_CLOSE_TIME,
        currentLedgerCloseTime: TESTNET_PINNED_LEDGER_CLOSE_TIME,
        chargedNetworkFeeStroops: 10_000n,
        transfers: [],
        escrowBalance: 0n,
        escrowStatus: 'released',
      });
      return { transactionHash: PINNED_TX_HASH_1, status: 'confirmed' };
    });
    await expectCode(
      () =>
        hNoTransfer.executor.execute({
          pactId: hNoTransfer.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: hNoTransfer.auth.authorizationId,
          idempotencyKey: 'exec-no-transfer',
        }),
      'TRANSFER_NOT_CONFIRMED',
    );
    expect(
      hNoTransfer.executor.getExecution(hNoTransfer.pact.pactId, 'exec-no-transfer')?.paymentStatus,
    ).not.toBe('paid');

    // Case B: Confirmed transfer without chargedNetworkFeeStroops fee accounting
    const hNoFee = makeHarness();
    hNoFee.onSubmit(async (tx) => {
      hNoFee.setInspection({
        status: 'confirmed',
        transactionHash: PINNED_TX_HASH_1,
        ledger: TESTNET_PINNED_LEDGER,
        ledgerCloseTime: TESTNET_PINNED_LEDGER_CLOSE_TIME,
        currentLedgerCloseTime: TESTNET_PINNED_LEDGER_CLOSE_TIME,
        chargedNetworkFeeStroops: undefined,
        transfers: [
          {
            type: 'payout',
            fromAddress: tx.contractAddress,
            toAddress: tx.payeeAddress,
            asset: tx.asset,
            amount: tx.netPayeeAmount,
            transactionHash: PINNED_TX_HASH_1,
          },
        ],
        escrowBalance: 0n,
        escrowStatus: 'released',
      });
      return { transactionHash: PINNED_TX_HASH_1, status: 'confirmed' };
    });
    await expectCode(
      () =>
        hNoFee.executor.execute({
          pactId: hNoFee.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: hNoFee.auth.authorizationId,
          idempotencyKey: 'exec-no-fee',
        }),
      'FEE_ACCOUNTING_FAILED',
    );
    expect(hNoFee.executor.getExecution(hNoFee.pact.pactId, 'exec-no-fee')?.paymentStatus).not.toBe(
      'paid',
    );

    // Case C: Charged network fee exceeded maxNetworkFeeStroops cap
    const hFeeCap = makeHarness();
    hFeeCap.onSubmit(async (tx) => {
      hFeeCap.setInspection({
        status: 'confirmed',
        transactionHash: PINNED_TX_HASH_1,
        ledger: TESTNET_PINNED_LEDGER,
        ledgerCloseTime: TESTNET_PINNED_LEDGER_CLOSE_TIME,
        currentLedgerCloseTime: TESTNET_PINNED_LEDGER_CLOSE_TIME,
        chargedNetworkFeeStroops: 200_000n,
        feeSourceAccount: tx.sourceAccount,
        transfers: [
          {
            type: 'payout',
            fromAddress: tx.contractAddress,
            toAddress: tx.payeeAddress,
            asset: tx.asset,
            amount: tx.netPayeeAmount,
            transactionHash: PINNED_TX_HASH_1,
          },
        ],
        escrowBalance: 0n,
        escrowStatus: 'released',
      });
      return { transactionHash: PINNED_TX_HASH_1, status: 'confirmed' };
    });
    await expectCode(
      () =>
        hFeeCap.executor.execute({
          pactId: hFeeCap.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: hFeeCap.auth.authorizationId,
          idempotencyKey: 'exec-fee-cap',
          maxNetworkFeeStroops: 100_000n,
        }),
      'FEE_ACCOUNTING_FAILED',
    );
    expect(hFeeCap.executor.getExecution(hFeeCap.pact.pactId, 'exec-fee-cap')?.paymentStatus).toBe(
      'quarantined',
    );
  });
});

describe('timeout, canonical inspection before retry, recovery, and provider outage', () => {
  it('recovers a timed-out submission via canonical inspection without submitting a second transaction', async () => {
    const h = makeHarness();
    h.onSubmit(async (tx) => {
      // Simulates RPC timeout AFTER the tx actually reached the Stellar network and succeeded
      h.setEscrow({ balance: 0n, status: 'released' });
      h.setInspection({
        status: 'confirmed',
        transactionHash: PINNED_TX_HASH_1,
        ledger: TESTNET_PINNED_LEDGER,
        ledgerCloseTime: FIXTURE_NOW + 5,
        currentLedgerCloseTime: FIXTURE_NOW + 5,
        chargedNetworkFeeStroops: 15_000n,
        feeSourceAccount: tx.sourceAccount,
        transfers: [
          {
            type: 'payout',
            fromAddress: tx.contractAddress,
            toAddress: tx.payeeAddress,
            asset: tx.asset,
            amount: tx.netPayeeAmount,
            transactionHash: PINNED_TX_HASH_1,
          },
        ],
        escrowBalance: 0n,
        escrowStatus: 'released',
      });
      throw new Error('Soroban RPC submission timed out after 30000ms');
    });

    await expectCode(
      () =>
        h.executor.execute({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: h.auth.authorizationId,
          idempotencyKey: 'exec-timeout-recover',
        }),
      'PROVIDER_OUTAGE',
    );

    const attemptsAfterTimeout = h.executor.getAttempts(h.pact.pactId);
    expect(attemptsAfterTimeout).toHaveLength(1);
    expect(attemptsAfterTimeout[0]!.status).toBe('timed_out');
    expect(h.executor.getExecution(h.pact.pactId, 'exec-timeout-recover')?.paymentStatus).toBe(
      'awaiting_confirmation',
    );

    // Retrying with the same key inspects canonical status FIRST and recovers Attempt #1
    const recovered = await h.executor.execute({
      pactId: h.pact.pactId,
      actor: FIXTURE_BUYER,
      authorizationId: h.auth.authorizationId,
      idempotencyKey: 'exec-timeout-recover',
    });

    expect(recovered.status).toBe('paid');
    expect(recovered.recovered).toBe(true);
    expect(recovered.duplicate).toBe(false);
    expect(recovered.receipt?.attemptNumber).toBe(1);
    expect(recovered.receipt?.transactionHash).toBe(PINNED_TX_HASH_1);
    expect(h.counts.submitCalls).toBe(1);
    expect(h.executor.getAttempts(h.pact.pactId)).toHaveLength(1);
    expect(h.events.map((e) => e.type)).toContain('execution.recovered');
  });

  it('blocks retry while not_found within timebounds, then appends attempt #2 after canonical expiry', async () => {
    const h = makeHarness();
    h.onSubmit(async () => {
      h.setInspection({
        status: 'not_found',
        currentLedgerCloseTime: FIXTURE_NOW + 10,
        escrowBalance: h.pact.amount,
        escrowStatus: 'funded',
      });
      throw new Error('RPC connection reset');
    });

    await expectCode(
      () =>
        h.executor.execute({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: h.auth.authorizationId,
          idempotencyKey: 'exec-retry-flow',
          timeoutSeconds: 30,
        }),
      'PROVIDER_OUTAGE',
    );

    // Before maxTime (FIXTURE_NOW + 30), canonical not_found refuses retry
    await expectCode(
      () =>
        h.executor.execute({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: h.auth.authorizationId,
          idempotencyKey: 'exec-retry-flow',
        }),
      'ATTEMPT_IN_FLIGHT',
    );
    expect(h.counts.submitCalls).toBe(1);

    // Cross-key attempt while attempt #1 is unresolved is also blocked
    await expectCode(
      () =>
        h.executor.execute({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: h.auth.authorizationId,
          idempotencyKey: 'exec-other-key',
        }),
      'ATTEMPT_IN_FLIGHT',
    );

    // Once ledger close time passes maxTime, canonical inspection marks attempt #1 failed_retryable
    // and safely creates + submits attempt #2 with a fresh sequence
    h.clock.advance(31);
    h.setInspection({
      status: 'not_found',
      currentLedgerCloseTime: FIXTURE_NOW + 31,
      escrowBalance: h.pact.amount,
      escrowStatus: 'funded',
    });
    h.onSubmit(null);

    const retried = await h.executor.execute({
      pactId: h.pact.pactId,
      actor: FIXTURE_BUYER,
      authorizationId: h.auth.authorizationId,
      idempotencyKey: 'exec-retry-flow',
    });

    expect(retried.status).toBe('paid');
    expect(retried.attempt?.attemptNumber).toBe(2);
    expect(retried.receipt?.transactionHash).toBe(PINNED_TX_HASH_2);
    expect(h.counts.submitCalls).toBe(2);

    const attempts = h.executor.getAttempts(h.pact.pactId);
    expect(attempts.map((a) => [a.attemptNumber, a.status])).toEqual([
      [1, 'failed_retryable'],
      [2, 'confirmed'],
    ]);
  });

  it('handles provider outages during prepare and canonical inspection safely without corrupting state', async () => {
    const h = makeHarness();

    h.onPrepare(() => {
      throw new Error('RPC prepare outage');
    });
    await expectCode(
      () =>
        h.executor.execute({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: h.auth.authorizationId,
          idempotencyKey: 'exec-outage',
        }),
      'PROVIDER_OUTAGE',
    );
    expect(h.executor.getAttempts(h.pact.pactId)).toHaveLength(0);

    // Now prepare succeeds, submit times out, canonical inspection also suffers outage
    h.onPrepare(null);
    h.onSubmit(() => {
      throw new Error('Submit timeout');
    });
    await expectCode(
      () =>
        h.executor.execute({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: h.auth.authorizationId,
          idempotencyKey: 'exec-outage',
        }),
      'PROVIDER_OUTAGE',
    );

    h.onInspect(() => {
      throw new Error('Horizon unavailable');
    });
    await expectCode(
      () => h.executor.reconcile({ pactId: h.pact.pactId, idempotencyKey: 'exec-outage' }),
      'PROVIDER_OUTAGE',
    );
    expect(h.executor.getExecution(h.pact.pactId, 'exec-outage')?.paymentStatus).toBe(
      'awaiting_confirmation',
    );
  });
});

describe('malformed/tampered transactions, partial funding, contradictory events, duplicates, and PACT-035 boundary', () => {
  it('rejects tampered transaction parameters, bad XDR, bad sequence, bad signer, and secret seeds before broadcast', async () => {
    const h = makeHarness();
    const cases: Array<{ patch: Partial<PreparedSettlementTx>; code: SettlementError['code'] }> = [
      {
        patch: { networkPassphrase: EXECUTION_NETWORK_PASSPHRASES.mainnet },
        code: 'NETWORK_MISMATCH',
      },
      { patch: { contractAddress: TESTNET_REGISTRY_CONTRACT }, code: 'CONTRACT_MISMATCH' },
      { patch: { asset: { code: 'USDC', issuer: TESTNET_USDC_ISSUER } }, code: 'ASSET_MISMATCH' },
      { patch: { grossAmount: 10_000_000n, netPayeeAmount: 10_000_000n }, code: 'AMOUNT_MISMATCH' },
      { patch: { protocolFeeAmount: 100n }, code: 'FEE_ACCOUNTING_FAILED' },
      { patch: { maxNetworkFeeStroops: 2_000_000n }, code: 'FEE_ACCOUNTING_FAILED' },
      { patch: { payeeAddress: FIXTURE_OUTSIDER }, code: 'CONTRADICTORY_CANONICAL_STATE' },
      {
        patch: { requiredSigners: [FIXTURE_BUYER, FIXTURE_SELLER] },
        code: 'SIGNER_AUTHORITY_INVALID',
      },
      { patch: { method: 'refund' }, code: 'MALFORMED_TRANSACTION' },
      { patch: { envelopeDigest: sha256Hex(toBytes('tampered')) }, code: 'MALFORMED_TRANSACTION' },
      { patch: { envelopeXdr: 'invalid*xdr' }, code: 'MALFORMED_TRANSACTION' },
      { patch: { sequence: 0n }, code: 'SEQUENCE_MISMATCH' },
      { patch: { maxTime: 0 }, code: 'TRANSACTION_TIMEOUT' },
      {
        patch: { minTime: FIXTURE_NOW + 100, maxTime: FIXTURE_NOW + 120 },
        code: 'TRANSACTION_TIMEOUT',
      },
    ];

    for (const [i, testCase] of cases.entries()) {
      h.onPrepare(() => makePreparedTx(h.pact, testCase.patch));
      await expectCode(
        () =>
          h.executor.execute({
            pactId: h.pact.pactId,
            actor: FIXTURE_BUYER,
            authorizationId: h.auth.authorizationId,
            idempotencyKey: `tamper-${i}`,
          }),
        testCase.code,
      );
    }
    expect(h.counts.signCalls).toBe(0);
    expect(h.counts.submitCalls).toBe(0);

    // Custom XDR verifier rejection
    const hXdr = makeHarness({
      envelopeVerifier: {
        verify() {
          throw new Error('XDR operation mismatch');
        },
      },
    });
    await expectCode(
      () =>
        hXdr.executor.execute({
          pactId: hXdr.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: hXdr.auth.authorizationId,
          idempotencyKey: 'xdr-check',
        }),
      'MALFORMED_TRANSACTION',
    );

    // Consumed sequence replay rejection
    h.onPrepare(null);
    h.store.markSequenceConsumed(FIXTURE_BUYER, 5001n);
    await expectCode(
      () =>
        h.executor.execute({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: h.auth.authorizationId,
          idempotencyKey: 'replay-seq',
          expectedSequence: 5001n,
        }),
      'REPLAY_DETECTED',
    );

    // Secret seed never leaks
    const seed = makeSyntheticTestSeed();
    await expectCode(
      () =>
        h.executor.execute({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: h.auth.authorizationId,
          idempotencyKey: `leak-${seed}`,
        }),
      'SECRET_MATERIAL_REJECTED',
      [seed],
    );
  });

  it('rejects partial funding and partial transfer without marking paid', async () => {
    const hPartialEscrow = makeHarness({
      escrowOverrides: { balance: 15_000_000n },
    });
    await expectCode(
      () =>
        hPartialEscrow.executor.execute({
          pactId: hPartialEscrow.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: hPartialEscrow.auth.authorizationId,
          idempotencyKey: 'partial-escrow',
        }),
      'PARTIAL_FUNDING',
    );

    const hPartialTransfer = makeHarness();
    hPartialTransfer.onSubmit(async (tx) => {
      hPartialTransfer.setInspection({
        status: 'confirmed',
        transactionHash: PINNED_TX_HASH_1,
        ledger: TESTNET_PINNED_LEDGER,
        ledgerCloseTime: TESTNET_PINNED_LEDGER_CLOSE_TIME,
        currentLedgerCloseTime: TESTNET_PINNED_LEDGER_CLOSE_TIME,
        chargedNetworkFeeStroops: 10_000n,
        transfers: [
          {
            type: 'payout',
            fromAddress: tx.contractAddress,
            toAddress: tx.payeeAddress,
            asset: tx.asset,
            amount: 20_000_000n,
            transactionHash: PINNED_TX_HASH_1,
          },
        ],
        escrowBalance: 5_000_000n,
        escrowStatus: 'funded',
      });
      return { transactionHash: PINNED_TX_HASH_1, status: 'confirmed' };
    });
    await expectCode(
      () =>
        hPartialTransfer.executor.execute({
          pactId: hPartialTransfer.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: hPartialTransfer.auth.authorizationId,
          idempotencyKey: 'partial-transfer',
        }),
      'TRANSFER_NOT_CONFIRMED',
    );
    expect(
      hPartialTransfer.executor.getExecution(hPartialTransfer.pact.pactId, 'partial-transfer')
        ?.paymentStatus,
    ).not.toBe('paid');
  });

  it('quarantines contradictory canonical events and fund conservation violations', async () => {
    const h = makeHarness();
    h.onSubmit(async (tx) => {
      h.setInspection({
        status: 'confirmed',
        transactionHash: PINNED_TX_HASH_1,
        ledger: TESTNET_PINNED_LEDGER,
        ledgerCloseTime: TESTNET_PINNED_LEDGER_CLOSE_TIME,
        currentLedgerCloseTime: TESTNET_PINNED_LEDGER_CLOSE_TIME,
        chargedNetworkFeeStroops: 10_000n,
        transfers: [
          {
            type: 'payout',
            fromAddress: tx.contractAddress,
            toAddress: tx.payeeAddress,
            asset: tx.asset,
            amount: tx.netPayeeAmount,
            transactionHash: PINNED_TX_HASH_1,
          },
          {
            type: 'refund',
            fromAddress: tx.contractAddress,
            toAddress: FIXTURE_BUYER,
            asset: tx.asset,
            amount: tx.netPayeeAmount,
            transactionHash: PINNED_TX_HASH_1,
          },
        ],
        escrowBalance: 0n,
        escrowStatus: 'released',
      });
      return { transactionHash: PINNED_TX_HASH_1, status: 'confirmed' };
    });

    await expectCode(
      () =>
        h.executor.execute({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: h.auth.authorizationId,
          idempotencyKey: 'contra-exec',
        }),
      'CONTRADICTORY_CANONICAL_STATE',
    );
    expect(h.executor.getExecution(h.pact.pactId, 'contra-exec')?.paymentStatus).toBe(
      'quarantined',
    );
    await expectCode(
      () => h.executor.reconcile({ pactId: h.pact.pactId, idempotencyKey: 'contra-exec' }),
      'EXECUTION_QUARANTINED',
    );
  });

  it('replays duplicate submissions cleanly, blocks concurrent double execution, and enforces PACT-035 boundary', async () => {
    const h = makeHarness();

    const [r1, r2] = await Promise.allSettled([
      h.executor.execute({
        pactId: h.pact.pactId,
        actor: FIXTURE_BUYER,
        authorizationId: h.auth.authorizationId,
        idempotencyKey: 'concurrent-1',
      }),
      h.executor.execute({
        pactId: h.pact.pactId,
        actor: FIXTURE_BUYER,
        authorizationId: h.auth.authorizationId,
        idempotencyKey: 'concurrent-2',
      }),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0]!.reason as SettlementError).code).toBe('ATTEMPT_IN_FLIGHT');
    expect(h.counts.submitCalls).toBe(1);

    // Same key replay returns paid receipt with zero new submissions
    const replay = await h.executor.execute({
      pactId: h.pact.pactId,
      actor: FIXTURE_BUYER,
      authorizationId: h.auth.authorizationId,
      idempotencyKey: 'concurrent-1',
    });
    expect(replay.duplicate).toBe(true);
    expect(replay.status).toBe('paid');
    expect(h.counts.submitCalls).toBe(1);

    // Reusing key with different fee parameters fails
    await expectCode(
      () =>
        h.executor.execute({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: h.auth.authorizationId,
          idempotencyKey: 'concurrent-1',
          protocolFeeAmount: 100n,
          feeCollector: FIXTURE_ARBITRATOR,
        }),
      'IDEMPOTENCY_KEY_REUSED',
    );

    // Second key after paid fails closed
    await expectCode(
      () =>
        h.executor.execute({
          pactId: h.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: h.auth.authorizationId,
          idempotencyKey: 'second-key-after-paid',
        }),
      'PACT_ALREADY_SETTLED',
    );

    // Stale revision after PACT-035 authorization blocks execution
    const hStale = makeHarness();
    hStale.delivery.submitDelivery({
      pactId: hStale.pact.pactId,
      actor: FIXTURE_SELLER,
      expectedRevision: 2,
      content: DELIVERY_V2,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'deliver-v2',
    });
    await expectCode(
      () =>
        hStale.executor.execute({
          pactId: hStale.pact.pactId,
          actor: FIXTURE_BUYER,
          authorizationId: hStale.auth.authorizationId,
          idempotencyKey: 'exec-stale',
        }),
      'STALE_REVISION',
    );
  });
});
