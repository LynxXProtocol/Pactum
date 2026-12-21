/**
 * Canonical buyer intents (PACT-093).
 *
 * The buyer is shown exactly this object before the wallet prompt opens, and it is
 * what the gateway submits. Its digest is SHA-256 over canonical JSON (keys sorted
 * at every depth, no whitespace — the same encoding as `canonicalJson` in
 * `@pactum/settlement`), so the same logical intent always hashes identically.
 *
 * The idempotency key is derived from the action and the accepted terms, never
 * from time or randomness. A retry of the same action against the same terms
 * therefore reuses the same key, which is what lets the server's reservation
 * (`FundingReceiptStore.reserve`) turn a replay into a duplicate instead of a
 * second deposit.
 */
import { sha256Hex } from '../canonicalIntent';
import { deriveCostBreakdown, offerAssetKey } from './offer';
import {
  BUYER_INTENT_VERSION,
  BuyerFundingError,
  type BuyerIntent,
  type BuyerIntentAction,
  type SharedPactOffer,
} from './types';

export function canonicalJson(value: unknown): string {
  return JSON.stringify(normalize(value));
}

function normalize(value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString(10);
  if (Array.isArray(value)) return value.map(normalize);
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      if (source[key] !== undefined) out[key] = normalize(source[key]);
    }
    return out;
  }
  return value;
}

const KEY_PREFIX: Record<BuyerIntentAction, string> = {
  ACCEPT_TERMS: 'acc',
  FUND_ESCROW: 'fund',
};

export async function buildIdempotencyKey(
  action: BuyerIntentAction,
  offer: SharedPactOffer,
): Promise<string> {
  const material = [
    'pactum:buyer:v1',
    action,
    offer.network,
    offer.pactId,
    offer.termsDigest,
    String(offer.offerRevision),
    offer.buyer,
  ].join(':');
  return `${KEY_PREFIX[action]}_${(await sha256Hex(material)).slice(0, 32)}`;
}

export async function buildBuyerIntent(
  action: BuyerIntentAction,
  offer: SharedPactOffer,
): Promise<BuyerIntent> {
  if (action === 'FUND_ESCROW' && offer.escrowAddress === '') {
    throw new BuyerFundingError('ESCROW_NOT_BOUND', 'The escrow for this pact is not ready yet.');
  }
  const cost = deriveCostBreakdown(offer);
  const unsigned = {
    version: BUYER_INTENT_VERSION,
    action,
    pactId: offer.pactId,
    network: offer.network,
    offerRevision: offer.offerRevision,
    termsDigest: offer.termsDigest,
    buyer: offer.buyer,
    seller: offer.seller,
    resolver: offer.resolver,
    escrowAddress: offer.escrowAddress,
    assetKey: offerAssetKey(offer.asset),
    decimals: offer.asset.decimals,
    amountMinor: cost.escrowDepositMinor.toString(),
    protocolFeeMinor: cost.protocolFeeMinor.toString(),
    protocolFeePayer: cost.protocolFeePayer,
    buyerDebitMinor: cost.buyerDebitMinor.toString(),
    networkFeeMaxStroops: cost.networkFeeMaxStroops.toString(),
    policyId: offer.policy.policyId,
    policyVersion: offer.policy.version,
    acceptBy: offer.acceptBy,
    fundBy: offer.fundBy,
    dueAt: offer.dueAt,
    idempotencyKey: await buildIdempotencyKey(action, offer),
  } as const;
  return { ...unsigned, intentDigest: await sha256Hex(canonicalJson(unsigned)) };
}

/** Recomputes the digest; false if any field of the intent was altered. */
export async function verifyIntentDigest(intent: BuyerIntent): Promise<boolean> {
  const { intentDigest, ...unsigned } = intent;
  return (await sha256Hex(canonicalJson(unsigned))) === intentDigest;
}

/**
 * True when `intent` still describes `offer` exactly. Run against a freshly fetched
 * offer immediately before signing so a terms/amount/escrow change between review
 * and signature is caught.
 */
export async function intentMatchesOffer(
  intent: BuyerIntent,
  offer: SharedPactOffer,
): Promise<boolean> {
  if (!(await verifyIntentDigest(intent))) return false;
  try {
    const fresh = await buildBuyerIntent(intent.action, offer);
    return fresh.intentDigest === intent.intentDigest;
  } catch {
    return false;
  }
}
