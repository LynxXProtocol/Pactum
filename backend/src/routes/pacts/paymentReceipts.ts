/**
 * Versioned payment receipt responses (Pactum #433 / PACT-082).
 *
 * A receipt is the durable, machine-readable statement of what a pact actually
 * settled to. It is versioned because partners pin it: every response names its
 * schema version (`pact-payment-receipt.v1`), carries a stable `receiptId` that
 * is the digest of its own canonical body, and lists the fields the version
 * deliberately does not disclose.
 *
 * Boundaries kept here:
 * - Only participants (seller, buyer, resolver) may read a receipt. Everyone
 *   else gets 404, not 403, so the endpoint is not an existence oracle.
 * - The builder is pure and fail-closed: malformed hashes, non-integer amounts,
 *   unknown networks, mismatched escrow totals and unknown transaction kinds are
 *   rejected instead of being coerced.
 * - Private material (terms description, terms metadata, dispute rationale,
 *   evidence references, transaction diagnostics) never enters the payload; the
 *   disclosure block names what was withheld so clients can explain the gap.
 * - Legacy records without a `termsHashVersion` still render, labelled with the
 *   documented legacy algorithm, so old pacts do not disappear from the API.
 */

import { createHash } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { requireAuth, type AuthService } from '../../auth';
import { assertPactAccess } from '../../auth/middleware';
import type { PactRecord } from './types';
import type { PactStore } from './store';

export const PAYMENT_RECEIPT_V1 = 'pact-payment-receipt.v1' as const;
export type PaymentReceiptVersion = typeof PAYMENT_RECEIPT_V1;
export const SUPPORTED_PAYMENT_RECEIPT_VERSIONS: readonly PaymentReceiptVersion[] = [
  PAYMENT_RECEIPT_V1,
];
export const DEFAULT_PAYMENT_RECEIPT_VERSION: PaymentReceiptVersion = PAYMENT_RECEIPT_V1;

/** Algorithm label used for pact rows created before PACT-078 added versioning. */
export const LEGACY_TERMS_HASH_VERSION = 'pact-terms.v1.legacy';

export const PAYMENT_RECEIPT_MEDIA_TYPE = 'application/vnd.pactum.payment-receipt.v1+json';
export const PAYMENT_RECEIPT_VERSION_HEADER = 'Pactum-Receipt-Version';

export type SettlementNetwork = 'testnet' | 'mainnet' | 'futurenet';
const SETTLEMENT_NETWORKS: readonly SettlementNetwork[] = ['testnet', 'mainnet', 'futurenet'];

export type SettlementTransactionKind = 'fund' | 'release' | 'refund';
const SETTLEMENT_TRANSACTION_KINDS: readonly SettlementTransactionKind[] = ['fund', 'release', 'refund'];

export type PaymentReceiptOutcome =
  | 'paid'
  | 'refunded'
  | 'partially_resolved'
  | 'cancelled';

export interface SettlementTransaction {
  kind: SettlementTransactionKind;
  txHash: string;
  ledgerSequence: number;
  occurredAt: string;
}

/** Settlement facts a receipt is built from. Supplied by the settlement layer. */
export interface SettlementSnapshot {
  network: SettlementNetwork;
  contractId: string;
  transactions: readonly SettlementTransaction[];
  /** Escrow actually funded, in minor units. */
  fundedMinor: number;
  /** Released to the seller, in minor units. */
  releasedMinor: number;
  /** Refunded to the buyer, in minor units. */
  refundedMinor: number;
  /** Protocol fee charged on release, in minor units. Never negative. */
  protocolFeeMinor: number;
  /** Resolver fee charged on release, in minor units. Never negative. */
  resolverFeeMinor: number;
}

export class PaymentReceiptError extends Error {
  constructor(
    public readonly code: string,
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'PaymentReceiptError';
  }
}

export interface PaymentReceiptV1 {
  schemaVersion: PaymentReceiptVersion;
  receiptId: string;
  issuedAt: string;
  pact: {
    id: string;
    version: number;
    status: PactRecord['status'];
    versionDigest: string;
    versionDigestAlgorithm: string;
  };
  terms: {
    title: string;
    amountMinor: number;
    currency: string;
    dueAt: string;
  };
  parties: {
    seller: string;
    buyer: string | null;
    resolver: string | null;
  };
  amounts: {
    currency: string;
    agreedMinor: number;
    fundedMinor: number;
    releasedMinor: number;
    refundedMinor: number;
    protocolFeeMinor: number;
    resolverFeeMinor: number;
    netToSellerMinor: number;
  };
  outcome: PaymentReceiptOutcome;
  settlement: {
    network: SettlementNetwork;
    contractId: string;
    transactions: Array<{
      kind: SettlementTransactionKind;
      txHash: string;
      ledgerSequence: number;
      occurredAt: string;
    }>;
    confirmedAt: string;
  };
  disclosure: {
    policy: 'pact-payment-receipt/disclosure.v1';
    withheldFields: string[];
  };
}

/** Fields every v1 receipt deliberately withholds. Stable; clients may display it. */
export const PAYMENT_RECEIPT_WITHHELD_FIELDS: readonly string[] = [
  'terms.description',
  'terms.metadata',
  'dispute.rationale',
  'payment.evidence',
  'payment.diagnostic',
  'parties.email',
];

const TX_HASH = /^[a-fA-F0-9]{64}$/;
const CONTRACT_ID = /^C[A-Z2-7]{55}$/;
const PACT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const CURRENCY = /^[A-Z]{3,10}$/;

function fail(code: string, message: string, statusCode = 400): never {
  throw new PaymentReceiptError(code, statusCode, message);
}

function assertMinor(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    fail('RECEIPT_SOURCE_INVALID', `${field} must be a non-negative safe integer of minor units`);
  }
  return value;
}

function assertIso(value: unknown, field: string): string {
  if (typeof value !== 'string') fail('RECEIPT_SOURCE_INVALID', `${field} must be an ISO timestamp`);
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) fail('RECEIPT_SOURCE_INVALID', `${field} must be an ISO timestamp`);
  return new Date(parsed).toISOString();
}

function assertTxHash(value: unknown, field: string): string {
  if (typeof value !== 'string' || !TX_HASH.test(value)) {
    fail('RECEIPT_SOURCE_INVALID', `${field} must be a 64 character transaction hash`);
  }
  return value.toLowerCase();
}

/** Deterministic JSON: sorted keys, no whitespace, so digests are reproducible. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
}

function digest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

/** Map the raw escrow totals onto the public outcome vocabulary. */
export function resolvePaymentReceiptOutcome(input: {
  pactStatus: PactRecord['status'];
  agreedMinor: number;
  fundedMinor: number;
  releasedMinor: number;
  refundedMinor: number;
}): PaymentReceiptOutcome | null {
  const { pactStatus, agreedMinor, fundedMinor, releasedMinor, refundedMinor } = input;
  if (fundedMinor === 0) return null;
  // A cancelled pact only reports as cancelled while nothing was released; a
  // release that landed before the cancel is still a payment and is reported as such.
  if (pactStatus === 'cancelled' && releasedMinor === 0) return 'cancelled';
  if (releasedMinor + refundedMinor !== agreedMinor) return null;
  if (releasedMinor === 0) return 'refunded';
  if (refundedMinor === 0) return 'paid';
  return 'partially_resolved';
}

/**
 * Build a v1 payment receipt. Pure: same record + snapshot + clock => same
 * bytes and the same `receiptId`.
 *
 * Throws `PaymentReceiptError` with `RECEIPT_SOURCE_INVALID` (400) for malformed
 * inputs, `RECEIPT_NOT_FINAL` (409) when the pact has not reached a reportable
 * outcome, and `UNSUPPORTED_RECEIPT_VERSION` (400) for an unknown version.
 */
export function buildPaymentReceiptV1(input: {
  pact: PactRecord;
  settlement: SettlementSnapshot;
  version?: string;
  now?: Date;
}): PaymentReceiptV1 {
  const requested = input.version ?? PAYMENT_RECEIPT_V1;
  if (requested !== PAYMENT_RECEIPT_V1) {
    fail(
      'UNSUPPORTED_RECEIPT_VERSION',
      `unsupported receipt version '${requested}'; supported: ${SUPPORTED_PAYMENT_RECEIPT_VERSIONS.join(', ')}`,
    );
  }

  const { pact, settlement } = input;
  if (!pact || typeof pact !== 'object') fail('RECEIPT_SOURCE_INVALID', 'pact record is required');
  if (!PACT_ID.test(pact.id)) fail('RECEIPT_SOURCE_INVALID', 'pact id is malformed');
  if (!Number.isSafeInteger(pact.currentVersion) || pact.currentVersion < 1) {
    fail('RECEIPT_SOURCE_INVALID', 'pact currentVersion must be a positive integer');
  }
  if (typeof pact.seller !== 'string' || pact.seller.length === 0) {
    fail('RECEIPT_SOURCE_INVALID', 'pact seller is required');
  }
  if (typeof pact.termsHash !== 'string' || !/^[a-fA-F0-9]{64}$/.test(pact.termsHash)) {
    fail('RECEIPT_SOURCE_INVALID', 'pact termsHash must be a 64 character hex digest');
  }
  if (pact.termsHashVersion !== undefined && typeof pact.termsHashVersion !== 'string') {
    fail('RECEIPT_SOURCE_INVALID', 'termsHashVersion must be a string when present');
  }

  const terms = pact.terms;
  if (!terms || typeof terms !== 'object') fail('RECEIPT_SOURCE_INVALID', 'pact terms are required');
  const agreedMinor = assertMinor(terms.amountMinor, 'terms.amountMinor');
  if (typeof terms.currency !== 'string' || !CURRENCY.test(terms.currency)) {
    fail('RECEIPT_SOURCE_INVALID', 'terms.currency must be an uppercase currency code');
  }
  if (typeof terms.title !== 'string' || terms.title.trim().length === 0) {
    fail('RECEIPT_SOURCE_INVALID', 'terms.title is required');
  }
  const dueAt = assertIso(terms.dueAt, 'terms.dueAt');

  if (!settlement || typeof settlement !== 'object') {
    fail('RECEIPT_SOURCE_INVALID', 'settlement snapshot is required');
  }
  if (!SETTLEMENT_NETWORKS.includes(settlement.network)) {
    fail('RECEIPT_SOURCE_INVALID', 'settlement.network is not a supported network');
  }
  if (typeof settlement.contractId !== 'string' || !CONTRACT_ID.test(settlement.contractId)) {
    fail('RECEIPT_SOURCE_INVALID', 'settlement.contractId must be a Stellar contract id');
  }
  if (!Array.isArray(settlement.transactions)) {
    fail('RECEIPT_SOURCE_INVALID', 'settlement.transactions must be an array');
  }
  const protocolFeeMinor = assertMinor(settlement.protocolFeeMinor, 'settlement.protocolFeeMinor');
  const resolverFeeMinor = assertMinor(settlement.resolverFeeMinor, 'settlement.resolverFeeMinor');

  const seen = new Set<string>();
  const transactions = settlement.transactions.map((tx, index) => {
    if (!tx || typeof tx !== 'object') {
      fail('RECEIPT_SOURCE_INVALID', `settlement.transactions[${index}] must be an object`);
    }
    if (!SETTLEMENT_TRANSACTION_KINDS.includes(tx.kind)) {
      fail('RECEIPT_SOURCE_INVALID', `settlement.transactions[${index}].kind is not supported`);
    }
    const txHash = assertTxHash(tx.txHash, `settlement.transactions[${index}].txHash`);
    if (seen.has(txHash)) {
      fail('RECEIPT_SOURCE_INVALID', `duplicate settlement transaction ${txHash}`);
    }
    seen.add(txHash);
    if (!Number.isSafeInteger(tx.ledgerSequence) || tx.ledgerSequence < 1) {
      fail('RECEIPT_SOURCE_INVALID', `settlement.transactions[${index}].ledgerSequence is invalid`);
    }
    return {
      kind: tx.kind,
      txHash,
      ledgerSequence: tx.ledgerSequence,
      occurredAt: assertIso(tx.occurredAt, `settlement.transactions[${index}].occurredAt`),
    };
  });

  const fundedMinor = assertMinor(settlement.fundedMinor, 'settlement.fundedMinor');
  const releasedMinor = assertMinor(settlement.releasedMinor, 'settlement.releasedMinor');
  const refundedMinor = assertMinor(settlement.refundedMinor, 'settlement.refundedMinor');

  if (fundedMinor > agreedMinor) {
    fail('RECEIPT_SOURCE_INVALID', 'escrow funding exceeds the agreed amount');
  }
  if (releasedMinor + refundedMinor > fundedMinor) {
    fail('RECEIPT_SOURCE_INVALID', 'released and refunded amounts exceed the funded escrow');
  }
  if (releasedMinor > 0 && refundedMinor > 0 && releasedMinor + refundedMinor !== agreedMinor) {
    fail(
      'RECEIPT_SOURCE_INVALID',
      'a split resolution must account for the full agreed amount',
    );
  }
  if (protocolFeeMinor + resolverFeeMinor > releasedMinor) {
    fail('RECEIPT_SOURCE_INVALID', 'fees exceed the released amount');
  }

  // Transaction kinds must back the reported totals: money cannot move without a
  // hash the reader can look up, and a hash cannot exist for money that did not move.
  const hasKind = (kind: SettlementTransactionKind): boolean =>
    transactions.some((tx) => tx.kind === kind);
  if (fundedMinor > 0 && !hasKind('fund')) {
    fail('RECEIPT_SOURCE_INVALID', 'funded escrow has no funding transaction');
  }
  if (fundedMinor === 0 && hasKind('fund')) {
    fail('RECEIPT_SOURCE_INVALID', 'funding transaction exists but no escrow was funded');
  }
  if (releasedMinor > 0 && !hasKind('release')) {
    fail('RECEIPT_SOURCE_INVALID', 'released amount has no release transaction');
  }
  if (releasedMinor === 0 && hasKind('release')) {
    fail('RECEIPT_SOURCE_INVALID', 'release transaction exists but nothing was released');
  }
  if (refundedMinor > 0 && !hasKind('refund')) {
    fail('RECEIPT_SOURCE_INVALID', 'refunded amount has no refund transaction');
  }
  if (refundedMinor === 0 && hasKind('refund')) {
    fail('RECEIPT_SOURCE_INVALID', 'refund transaction exists but nothing was refunded');
  }

  const outcome = resolvePaymentReceiptOutcome({
    pactStatus: pact.status,
    agreedMinor,
    fundedMinor,
    releasedMinor,
    refundedMinor,
  });
  if (!outcome) {
    fail(
      'RECEIPT_NOT_FINAL',
      'pact has no final settlement to report; retry once the settlement is confirmed',
      409,
    );
  }

  const latest = transactions.reduce<(typeof transactions)[number] | null>(
    (acc, tx) => (!acc || Date.parse(tx.occurredAt) > Date.parse(acc.occurredAt) ? tx : acc),
    null,
  );

  const body: Omit<PaymentReceiptV1, 'receiptId'> = {
    schemaVersion: PAYMENT_RECEIPT_V1,
    issuedAt: (input.now ?? new Date()).toISOString(),
    pact: {
      id: pact.id,
      version: pact.currentVersion,
      status: pact.status,
      versionDigest: pact.termsHash.toLowerCase(),
      versionDigestAlgorithm: pact.termsHashVersion ?? LEGACY_TERMS_HASH_VERSION,
    },
    terms: {
      title: terms.title,
      amountMinor: agreedMinor,
      currency: terms.currency,
      dueAt,
    },
    parties: {
      seller: pact.seller,
      buyer: pact.buyer ?? null,
      resolver: pact.resolver ?? null,
    },
    amounts: {
      currency: terms.currency,
      agreedMinor,
      fundedMinor,
      releasedMinor,
      refundedMinor,
      protocolFeeMinor,
      resolverFeeMinor,
      netToSellerMinor: releasedMinor - protocolFeeMinor - resolverFeeMinor,
    },
    outcome,
    settlement: {
      network: settlement.network,
      contractId: settlement.contractId,
      transactions,
      confirmedAt: latest ? latest.occurredAt : dueAt,
    },
    disclosure: {
      policy: 'pact-payment-receipt/disclosure.v1',
      withheldFields: [...PAYMENT_RECEIPT_WITHHELD_FIELDS],
    },
  };

  return { ...body, receiptId: digest(body) };
}

/**
 * Resolve the receipt version a caller asked for. Both the query parameter
 * (`v1` or the full schema id) and the `Accept` media type are honoured;
 * an unknown value is a hard 400, never a silent downgrade.
 */
export function resolvePaymentReceiptVersion(
  explicit?: string | null,
  accept?: string | null,
): PaymentReceiptVersion {
  const candidates: string[] = [];
  if (typeof explicit === 'string' && explicit.trim().length > 0) candidates.push(explicit.trim());
  if (typeof accept === 'string' && accept.trim().length > 0) {
    for (const part of accept.split(',')) {
      const mediaType = part.split(';')[0]?.trim() ?? '';
      const match = /^application\/vnd\.pactum\.payment-receipt\.(v\d+)\+json$/i.exec(mediaType);
      if (match) candidates.push(match[1]);
      else if (mediaType === PAYMENT_RECEIPT_MEDIA_TYPE) candidates.push(PAYMENT_RECEIPT_V1);
    }
  }
  for (const candidate of candidates) {
    if (candidate === PAYMENT_RECEIPT_V1 || candidate === 'v1') return PAYMENT_RECEIPT_V1;
    fail(
      'UNSUPPORTED_RECEIPT_VERSION',
      `unsupported receipt version '${candidate}'; supported: ${SUPPORTED_PAYMENT_RECEIPT_VERSIONS.join(', ')}`,
    );
  }
  return DEFAULT_PAYMENT_RECEIPT_VERSION;
}

/** Settlement lookup the receipts router depends on. Returns null when unknown. */
export interface PaymentReceiptSettlementSource {
  loadSettlement(pactId: string): Promise<SettlementSnapshot | null>;
}

export interface PaymentReceiptsRouterOptions {
  now?: () => Date;
}

export function createPaymentReceiptsRouter(
  auth: AuthService,
  store: Pick<PactStore, 'getPact'>,
  settlements: PaymentReceiptSettlementSource,
  options: PaymentReceiptsRouterOptions = {},
): Router {
  const router = Router();
  const now = options.now ?? (() => new Date());

  router.use((_req: Request, res: Response, next: () => void) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  router.get('/:pactId/receipt/versions', (_req: Request, res: Response) => {
    res.json({
      default: DEFAULT_PAYMENT_RECEIPT_VERSION,
      supported: [...SUPPORTED_PAYMENT_RECEIPT_VERSIONS],
      mediaType: PAYMENT_RECEIPT_MEDIA_TYPE,
      withheldFields: [...PAYMENT_RECEIPT_WITHHELD_FIELDS],
    });
  });

  router.get('/:pactId/receipt', requireAuth(auth), async (req: Request, res: Response) => {
    const pactId = String(req.params.pactId);
    let version: PaymentReceiptVersion;
    try {
      version = resolvePaymentReceiptVersion(
        typeof req.query.version === 'string' ? req.query.version : null,
        req.headers.accept ?? null,
      );
    } catch (error) {
      if (error instanceof PaymentReceiptError) {
        res.status(error.statusCode).json({ error: error.code, message: error.message });
        return;
      }
      throw error;
    }

    let pact: PactRecord | null;
    try {
      pact = await store.getPact(pactId);
    } catch {
      res.status(503).json({ error: 'RECEIPT_UNAVAILABLE' });
      return;
    }
    if (!pact) {
      res.status(404).json({ error: 'NOT_FOUND' });
      return;
    }

    try {
      assertPactAccess(req.auth, { seller: pact.seller, buyer: pact.buyer, resolver: pact.resolver });
    } catch {
      // Non-participants get 404 so the endpoint cannot confirm a pact exists.
      res.status(404).json({ error: 'NOT_FOUND' });
      return;
    }

    let receipt: PaymentReceiptV1;
    try {
      const settlement = await settlements.loadSettlement(pactId);
      if (!settlement) {
        res.status(409).json({ error: 'RECEIPT_NOT_AVAILABLE', message: 'no settlement recorded for this pact' });
        return;
      }
      receipt = buildPaymentReceiptV1({ pact, settlement, version, now: now() });
    } catch (error) {
      if (error instanceof PaymentReceiptError) {
        res.status(error.statusCode).json({ error: error.code, message: error.message });
        return;
      }
      res.status(503).json({ error: 'RECEIPT_UNAVAILABLE' });
      return;
    }

    res.setHeader(PAYMENT_RECEIPT_VERSION_HEADER, receipt.schemaVersion);
    res.setHeader('ETag', `"${receipt.receiptId}"`);
    res.setHeader('Content-Type', PAYMENT_RECEIPT_MEDIA_TYPE);
    res.status(200).json(receipt);
  });

  return router;
}
