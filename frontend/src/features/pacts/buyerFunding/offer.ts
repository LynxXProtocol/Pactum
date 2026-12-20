/**
 * Shared-offer parsing, share links, and the exact cost breakdown (PACT-093).
 *
 * `parseSharedOffer` is the trust boundary for everything the buyer reads before
 * consenting: it fails closed on any malformed field and on any field that looks
 * like private terms or signing material.
 */
import {
  BuyerFundingError,
  OFFER_SCHEMA_VERSION,
  type FundingNetwork,
  type FundingReceipt,
  type OfferAgreementState,
  type OfferAsset,
  type OfferFundingState,
  type OfferLifecycle,
  type OfferPolicy,
  type OfferRemedy,
  type ShareLink,
  type SharedPactOffer,
  type SilenceAction,
} from './types';

/** Same pattern as `PACT_STELLAR_ADDRESS` in `@pactum/domain`. */
export const ACCOUNT_ADDRESS = /^G[A-Z2-7]{55}$/;
export const CONTRACT_ADDRESS = /^C[A-Z2-7]{55}$/;
const HEX_DIGEST = /^[0-9a-f]{64}$/;
const UINT = /^(0|[1-9]\d*)$/;
const PACT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Keys that must never appear in a shared offer. Their presence means the server
 * (or whoever produced the payload) is leaking private terms or key material, so
 * the whole offer is refused rather than rendered with the field dropped.
 */
const FORBIDDEN_KEYS = new Set(
  [
    'privateTerms',
    'terms',
    'termsPlaintext',
    'plaintext',
    'decryptedTerms',
    'encryptionKey',
    'decryptionKey',
    'termsKey',
    'secret',
    'secretKey',
    'privateKey',
    'seed',
    'seedPhrase',
    'mnemonic',
    'signingKey',
  ].map((key) => key.toLowerCase()),
);

const NETWORKS: readonly FundingNetwork[] = ['testnet', 'futurenet', 'mainnet', 'custom'];
const FUNDING_STATES: readonly OfferFundingState[] = [
  'draft',
  'awaiting_funding',
  'funding_pending',
  'funded',
  'released',
  'refunded',
  'cancelled',
];
const AGREEMENT_STATES: readonly OfferAgreementState[] = ['draft', 'accepted', 'cancelled'];
const LIFECYCLES: readonly OfferLifecycle[] = ['active', 'frozen', 'closed'];
const REMEDIES: readonly OfferRemedy[] = ['refund', 'dispute'];
const SILENCE_ACTIONS: readonly SilenceAction[] = ['refund', 'cancel', 'dispute'];

function invalid(message: string): never {
  throw new BuyerFundingError('INVALID_OFFER', message);
}

function findForbiddenKey(value: unknown, depth = 0): string | null {
  if (depth > 8 || value === null || typeof value !== 'object') return null;
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(key.toLowerCase())) return key;
    const nested = findForbiddenKey(entry, depth + 1);
    if (nested) return nested;
  }
  return null;
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    invalid(`${name} must be an object`);
  return value as Record<string, unknown>;
}

function str(raw: Record<string, unknown>, key: string, max = 512): string {
  const value = raw[key];
  if (typeof value !== 'string' || value.length === 0 || value.length > max) {
    invalid(`${key} must be a non-empty string`);
  }
  return value;
}

function uintBig(raw: Record<string, unknown>, key: string): bigint {
  const value = raw[key];
  if (typeof value !== 'string' || !UINT.test(value) || value.length > 39) {
    invalid(`${key} must be a base-unit integer string`);
  }
  return BigInt(value);
}

function int(
  raw: Record<string, unknown>,
  key: string,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
): number {
  const value = raw[key];
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    invalid(`${key} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function bool(raw: Record<string, unknown>, key: string): boolean {
  const value = raw[key];
  if (typeof value !== 'boolean') invalid(`${key} must be a boolean`);
  return value;
}

function oneOf<T extends string>(
  raw: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
): T {
  const value = raw[key];
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    invalid(`${key} must be one of ${allowed.join(', ')}`);
  }
  return value as T;
}

function account(raw: Record<string, unknown>, key: string): string {
  const value = str(raw, key, 56);
  if (!ACCOUNT_ADDRESS.test(value)) invalid(`${key} must be a Stellar account address`);
  return value;
}

function parseAsset(rawValue: unknown): OfferAsset {
  const raw = record(rawValue, 'asset');
  const code = str(raw, 'code', 12);
  if (!/^[A-Za-z0-9]{1,12}$/.test(code)) invalid('asset.code is not a Stellar asset code');
  const issuer = raw.issuer === null || raw.issuer === undefined ? null : account(raw, 'issuer');
  if (issuer === null && code !== 'XLM') invalid('asset.issuer is required for non-native assets');
  if (issuer !== null && code === 'XLM') invalid('native XLM must not carry an issuer');
  return { code, issuer, decimals: int(raw, 'decimals', 0, 18) };
}

function parsePolicy(rawValue: unknown): OfferPolicy {
  const raw = record(rawValue, 'policy');
  const remediesRaw = raw.remedies;
  if (
    !Array.isArray(remediesRaw) ||
    remediesRaw.some((r) => !REMEDIES.includes(r as OfferRemedy))
  ) {
    invalid('policy.remedies must list refund and/or dispute');
  }
  return {
    policyId: str(raw, 'policyId', 128),
    version: int(raw, 'version', 1),
    revisionLimit: int(raw, 'revisionLimit', 1, 1000),
    deadlineGraceSeconds: int(raw, 'deadlineGraceSeconds'),
    reviewWindowSeconds: int(raw, 'reviewWindowSeconds'),
    remedies: [...(remediesRaw as OfferRemedy[])],
    silenceResolutionAction: oneOf(raw, 'silenceResolutionAction', SILENCE_ACTIONS),
  };
}

function parseReceipt(rawValue: unknown, pactId: string): FundingReceipt | null {
  if (rawValue === null || rawValue === undefined) return null;
  const raw = record(rawValue, 'fundingReceipt');
  if (raw.pactId !== pactId) invalid('fundingReceipt belongs to a different pact');
  const transactionHash = str(raw, 'transactionHash', 64);
  if (!HEX_DIGEST.test(transactionHash))
    invalid('fundingReceipt.transactionHash must be 64 hex chars');
  return {
    pactId,
    idempotencyKey: str(raw, 'idempotencyKey', 128),
    amountMinor: uintBig(raw, 'amountMinor'),
    transactionHash,
  };
}

/** Validates a wire offer. Throws `BuyerFundingError` (`INVALID_OFFER` / `PRIVATE_DATA_REJECTED`). */
export function parseSharedOffer(rawValue: unknown, fetchedAtMs: number): SharedPactOffer {
  const leaked = findForbiddenKey(rawValue);
  if (leaked) {
    // Name the key, never its value.
    throw new BuyerFundingError(
      'PRIVATE_DATA_REJECTED',
      `The shared offer contained a private field ("${leaked}") and was not displayed.`,
    );
  }
  const raw = record(rawValue, 'offer');
  if (raw.schemaVersion !== OFFER_SCHEMA_VERSION) {
    invalid(
      `Unsupported offer schema ${String(raw.schemaVersion)} (expected ${OFFER_SCHEMA_VERSION})`,
    );
  }
  const pactId = str(raw, 'pactId', 64);
  if (!PACT_ID.test(pactId)) invalid('pactId has an unsupported format');

  const buyer = account(raw, 'buyer');
  const seller = account(raw, 'seller');
  const resolver =
    raw.resolver === null || raw.resolver === undefined ? null : account(raw, 'resolver');
  if (buyer === seller) invalid('buyer and seller must be different accounts');
  if (resolver !== null && (resolver === buyer || resolver === seller)) {
    invalid('resolver must be independent of buyer and seller');
  }

  const escrowAddress = typeof raw.escrowAddress === 'string' ? raw.escrowAddress : '';
  if (escrowAddress !== '' && !CONTRACT_ADDRESS.test(escrowAddress)) {
    invalid('escrowAddress must be a Soroban contract address');
  }

  const termsDigest = str(raw, 'termsDigest', 64);
  if (!HEX_DIGEST.test(termsDigest)) invalid('termsDigest must be a lowercase hex SHA-256');

  const amountMinor = uintBig(raw, 'amountMinor');
  if (amountMinor <= 0n) invalid('amountMinor must be greater than zero');

  const feesRaw = record(raw.fees, 'fees');
  const fees = {
    protocolFeeMinor: uintBig(feesRaw, 'protocolFeeMinor'),
    protocolFeePayer: oneOf(feesRaw, 'protocolFeePayer', ['buyer', 'seller'] as const),
    networkFeeMaxStroops: uintBig(feesRaw, 'networkFeeMaxStroops'),
  };
  if (fees.protocolFeePayer === 'seller' && fees.protocolFeeMinor >= amountMinor) {
    invalid('protocol fee must be smaller than the amount when the seller pays it');
  }

  const acceptBy = int(raw, 'acceptBy', 1);
  const fundBy = int(raw, 'fundBy', 1);
  const dueAt = int(raw, 'dueAt', 1);
  if (!(acceptBy <= fundBy && fundBy <= dueAt))
    invalid('deadlines must satisfy acceptBy ≤ fundBy ≤ dueAt');

  const fundingState = oneOf(raw, 'fundingState', FUNDING_STATES);
  const fundingReceipt = parseReceipt(raw.fundingReceipt, pactId);
  if ((fundingState === 'funded' || fundingState === 'released') && !fundingReceipt) {
    invalid(`fundingState ${fundingState} requires a funding receipt`);
  }

  return {
    schemaVersion: OFFER_SCHEMA_VERSION,
    pactId,
    offerRevision: int(raw, 'offerRevision', 1),
    network: oneOf(raw, 'network', NETWORKS),
    asset: parseAsset(raw.asset),
    amountMinor,
    fees,
    buyer,
    seller,
    resolver,
    escrowAddress,
    termsDigest,
    title: str(raw, 'title', 140),
    publicSummary: str(raw, 'publicSummary', 2000),
    policy: parsePolicy(raw.policy),
    acceptBy,
    fundBy,
    dueAt,
    agreementState: oneOf(raw, 'agreementState', AGREEMENT_STATES),
    buyerAccepted: bool(raw, 'buyerAccepted'),
    sellerAccepted: bool(raw, 'sellerAccepted'),
    fundingState,
    lifecycle: oneOf(raw, 'lifecycle', LIFECYCLES),
    fundingReceipt,
    fetchedAtMs,
  };
}

/** Wire form of an offer (inverse of `parseSharedOffer`), used by fixtures and tests. */
export function serializeOffer(offer: SharedPactOffer): Record<string, unknown> {
  const { fetchedAtMs: _ignored, ...rest } = offer;
  void _ignored;
  return {
    ...rest,
    amountMinor: offer.amountMinor.toString(),
    fees: {
      protocolFeeMinor: offer.fees.protocolFeeMinor.toString(),
      protocolFeePayer: offer.fees.protocolFeePayer,
      networkFeeMaxStroops: offer.fees.networkFeeMaxStroops.toString(),
    },
    policy: { ...offer.policy, remedies: [...offer.policy.remedies] },
    fundingReceipt: offer.fundingReceipt
      ? { ...offer.fundingReceipt, amountMinor: offer.fundingReceipt.amountMinor.toString() }
      : null,
  };
}

// ---------------------------------------------------------------------------
// Share links
// ---------------------------------------------------------------------------

export const SHARE_PATH_PREFIX = '/pay/';

/**
 * Builds the link a seller shares. The terms digest goes in the fragment: browsers
 * never send fragments to servers, and the buyer's page refuses an offer whose
 * terms no longer match what the link was created for.
 */
export function buildShareLink(origin: string, pactId: string, termsDigest: string): string {
  if (!PACT_ID.test(pactId)) throw new BuyerFundingError('LINK_INVALID', 'Unsupported pact id');
  if (!HEX_DIGEST.test(termsDigest))
    throw new BuyerFundingError('LINK_INVALID', 'Unsupported terms digest');
  return `${origin.replace(/\/+$/, '')}${SHARE_PATH_PREFIX}${pactId}#terms=${termsDigest}`;
}

/** Parses `/pay/<pactId>#terms=<digest>`; `pathPrefix` lets the demo mount it elsewhere. */
export function parseShareLink(
  location: { pathname: string; hash: string },
  pathPrefix: string = SHARE_PATH_PREFIX,
): ShareLink {
  const path = location.pathname.replace(/\/+$/, '');
  const prefix = pathPrefix.replace(/\/+$/, '') + '/';
  if (!path.startsWith(prefix))
    throw new BuyerFundingError('LINK_INVALID', 'This is not a payment link.');
  const pactId = decodeURIComponent(path.slice(prefix.length));
  if (!PACT_ID.test(pactId))
    throw new BuyerFundingError('LINK_INVALID', 'The payment link has an invalid pact id.');
  const params = new URLSearchParams(location.hash.replace(/^#/, ''));
  const pinnedTermsDigest = params.get('terms') ?? '';
  if (!HEX_DIGEST.test(pinnedTermsDigest)) {
    throw new BuyerFundingError(
      'LINK_INVALID',
      'The payment link is incomplete: it does not pin the agreed terms. Ask the sender for a new link.',
    );
  }
  return { pactId, pinnedTermsDigest };
}

// ---------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------

export interface CostBreakdown {
  /** Exactly what the escrow is credited with. */
  readonly escrowDepositMinor: bigint;
  readonly protocolFeeMinor: bigint;
  readonly protocolFeePayer: 'buyer' | 'seller';
  /** Total debited from the buyer in the pact asset (excludes the XLM network fee). */
  readonly buyerDebitMinor: bigint;
  /** What the seller receives if the escrow is released in full. */
  readonly sellerReceivesMinor: bigint;
  readonly networkFeeMaxStroops: bigint;
}

export function deriveCostBreakdown(offer: SharedPactOffer): CostBreakdown {
  const { amountMinor, fees } = offer;
  const buyerPays = fees.protocolFeePayer === 'buyer';
  return {
    escrowDepositMinor: amountMinor,
    protocolFeeMinor: fees.protocolFeeMinor,
    protocolFeePayer: fees.protocolFeePayer,
    buyerDebitMinor: buyerPays ? amountMinor + fees.protocolFeeMinor : amountMinor,
    sellerReceivesMinor: buyerPays ? amountMinor : amountMinor - fees.protocolFeeMinor,
    networkFeeMaxStroops: fees.networkFeeMaxStroops,
  };
}

/** `native` for XLM, otherwise `CODE:ISSUER` — matches `assetKey` in `@pactum/settlement`. */
export function offerAssetKey(asset: OfferAsset): string {
  return asset.issuer === null ? 'native' : `${asset.code}:${asset.issuer}`;
}
