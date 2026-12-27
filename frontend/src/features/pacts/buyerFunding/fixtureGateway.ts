/**
 * Deterministic in-memory `BuyerFundingGateway` (PACT-093).
 *
 * The pact HTTP commands and the PACT-031 escrow adapter are not on HTTP yet
 * (docs/payment-pacts/endpoints.md §3), so this fixture stands in for them. It is
 * not a mock that always succeeds: it enforces the same server rules as
 * `ExactAmountFunding` in `@pactum/settlement` —
 *
 *  - only the buyer, on the pact's network, may accept or fund;
 *  - the submitted intent must describe the current terms exactly;
 *  - both parties must have accepted and the escrow must await funding;
 *  - a receipt is keyed by `(pactId, idempotencyKey)`; replays return it unchanged;
 *  - a second key while one is reserved fails with `FUNDING_IN_PROGRESS`;
 *  - an ambiguous submission keeps its reservation (money may have moved).
 *
 * `depositCount` lets tests prove that no path deposits twice. All data is
 * synthetic: no real accounts, keys or agreement terms.
 */
import { sha256Hex } from '../canonicalIntent';
import { buildBuyerIntent, canonicalJson } from './intent';
import { serializeOffer } from './offer';
import type {
  AcceptResult,
  BuyerFundingGateway,
  FundResult,
  FundingReceipt,
  FundingStatus,
  SharedPactOffer,
  SubmitRequest,
} from './types';

function fixtureAccount(prefix: 'G' | 'C', tag: string): string {
  return `${prefix}${tag}${'A'.repeat(55)}`.slice(0, 56);
}

export const FIXTURE_BUYER = fixtureAccount('G', 'BUYERFIXTURE');
export const FIXTURE_OTHER_ACCOUNT = fixtureAccount('G', 'OTHERFIXTURE');
export const FIXTURE_SELLER = fixtureAccount('G', 'SELLERFIXTURE');
export const FIXTURE_RESOLVER = fixtureAccount('G', 'RESOLVERFIXTURE');
export const FIXTURE_ESCROW = fixtureAccount('C', 'ESCROWFIXTURE');
export const FIXTURE_PACT_ID = 'pact-093-demo';
/** sha256("pactum fixture private terms v1") — the private terms themselves are never in the fixture. */
export const FIXTURE_TERMS_DIGEST =
  '7c61be553d517f192139fe9d133720a4dc92318c158aa1f25540da3c40e1a0ea';
/** sha256("pactum fixture private terms v2") — used when the seller changes the terms. */
export const FIXTURE_TERMS_DIGEST_V2 =
  'ba3f763e88145486c1b8ec46305cd41312512aa96dd23643e15a6f74425d9c47';
/** Fixed clock for tests and screenshots: 2026-12-18T12:00:00Z. */
export const FIXTURE_NOW_MS = Date.UTC(2026, 11, 18, 12, 0, 0);

const HOUR = 3600;
const DAY = 24 * HOUR;

export type FixtureScenario =
  | 'happy'
  | 'seller_pending'
  | 'escrow_unbound'
  | 'wallet_rejects'
  | 'insufficient_funds'
  | 'ambiguous_submission'
  | 'slow_confirmation'
  | 'terms_change'
  | 'load_fails_once'
  | 'not_found'
  | 'expired'
  | 'private_leak'
  | 'already_funded';

export const FIXTURE_SCENARIOS: readonly {
  id: FixtureScenario;
  label: string;
  description: string;
}[] = [
  {
    id: 'happy',
    label: 'Ready',
    description: 'Seller accepted. Accept the terms, then fund the escrow.',
  },
  {
    id: 'seller_pending',
    label: 'Seller pending',
    description: 'You accept first; funding waits for the seller.',
  },
  {
    id: 'escrow_unbound',
    label: 'Escrow not bound',
    description: 'Both accepted, escrow binding still pending.',
  },
  {
    id: 'wallet_rejects',
    label: 'Wallet rejection',
    description: 'The first signature request is declined.',
  },
  {
    id: 'insufficient_funds',
    label: 'Insufficient funds',
    description: 'The first funding attempt bounces before funds move.',
  },
  {
    id: 'ambiguous_submission',
    label: 'Lost response',
    description: 'Funding is sent but the response is lost: recovery path.',
  },
  {
    id: 'slow_confirmation',
    label: 'Slow confirmation',
    description: 'Funding is submitted and takes several checks to confirm.',
  },
  {
    id: 'terms_change',
    label: 'Terms changed',
    description: 'The seller changes the amount after you open the review.',
  },
  {
    id: 'load_fails_once',
    label: 'Load error',
    description: 'The first load fails and can be retried.',
  },
  {
    id: 'not_found',
    label: 'Not found',
    description: 'The link points at a pact that does not exist.',
  },
  { id: 'expired', label: 'Expired', description: 'The acceptance deadline has passed.' },
  {
    id: 'private_leak',
    label: 'Private data',
    description: 'The server leaks a private field; the offer is refused.',
  },
  { id: 'already_funded', label: 'Already funded', description: 'Opened after funding completed.' },
];

export function createFixtureOffer(
  nowMs: number,
  overrides: Partial<SharedPactOffer> = {},
): SharedPactOffer {
  const now = Math.floor(nowMs / 1000);
  return {
    schemaVersion: 'pact-093.offer.v1',
    pactId: FIXTURE_PACT_ID,
    offerRevision: 3,
    network: 'testnet',
    asset: { code: 'XLM', issuer: null, decimals: 7 },
    amountMinor: 2_500_000_000n, // 250 XLM
    fees: {
      protocolFeeMinor: 12_500_000n,
      protocolFeePayer: 'buyer',
      networkFeeMaxStroops: 100_000n,
    },
    buyer: FIXTURE_BUYER,
    seller: FIXTURE_SELLER,
    resolver: FIXTURE_RESOLVER,
    escrowAddress: FIXTURE_ESCROW,
    termsDigest: FIXTURE_TERMS_DIGEST,
    title: 'Brand identity package',
    publicSummary:
      'Logo, colour palette and typography guide delivered as source files. Two revision rounds included.',
    policy: {
      policyId: 'policy-standard-services',
      version: 2,
      revisionLimit: 2,
      deadlineGraceSeconds: 2 * DAY,
      reviewWindowSeconds: 5 * DAY,
      remedies: ['refund', 'dispute'],
      silenceResolutionAction: 'dispute',
    },
    acceptBy: now + 2 * DAY,
    fundBy: now + 3 * DAY,
    dueAt: now + 14 * DAY,
    agreementState: 'draft',
    buyerAccepted: false,
    sellerAccepted: true,
    fundingState: 'draft',
    lifecycle: 'active',
    fundingReceipt: null,
    fetchedAtMs: nowMs,
    ...overrides,
  };
}

export interface FixtureGatewayOptions {
  readonly scenario?: FixtureScenario;
  readonly now?: () => number;
  /** Polls of `getFundingStatus` that report `pending` before confirming. */
  readonly confirmationPolls?: number;
}

export interface FixtureBuyerFundingGateway extends BuyerFundingGateway {
  /** Number of deposits that actually reached the escrow. Must never exceed 1. */
  readonly depositCount: () => number;
  readonly fetchCount: () => number;
  readonly current: () => SharedPactOffer;
  /** Seller-side actions for walkthroughs. */
  readonly sellerAccept: () => void;
  readonly bindEscrow: () => void;
}

export function createFixtureBuyerFundingGateway(
  options: FixtureGatewayOptions = {},
): FixtureBuyerFundingGateway {
  const scenario = options.scenario ?? 'happy';
  const now = options.now ?? (() => FIXTURE_NOW_MS);
  const confirmationPolls = options.confirmationPolls ?? (scenario === 'slow_confirmation' ? 3 : 1);

  let offer = createFixtureOffer(now(), {
    ...(scenario === 'seller_pending' ? { sellerAccepted: false } : {}),
    ...(scenario === 'escrow_unbound'
      ? { agreementState: 'accepted' as const, buyerAccepted: true, escrowAddress: '' }
      : {}),
    ...(scenario === 'terms_change'
      ? { agreementState: 'accepted' as const, buyerAccepted: true }
      : {}),
    ...(scenario === 'expired' ? { acceptBy: Math.floor(now() / 1000) - HOUR } : {}),
  });
  if (scenario === 'already_funded') {
    offer = {
      ...offer,
      agreementState: 'accepted',
      buyerAccepted: true,
      fundingState: 'funded',
      fundingReceipt: {
        pactId: offer.pactId,
        idempotencyKey: 'fund_previous_session',
        amountMinor: offer.amountMinor,
        transactionHash: 'f'.repeat(64),
      },
    };
  }

  let fetches = 0;
  let deposits = 0;
  let acceptRejectionsLeft = scenario === 'wallet_rejects' ? 1 : 0;
  let fundRejectionsLeft = scenario === 'wallet_rejects' ? 1 : 0;
  let insufficientLeft = scenario === 'insufficient_funds' ? 1 : 0;
  let ambiguousLeft = scenario === 'ambiguous_submission' ? 1 : 0;
  let termsChangeArmed = scenario === 'terms_change';
  const receipts = new Map<string, FundingReceipt>();
  const pending = new Map<string, { transactionHash: string; pollsLeft: number }>();
  let reservedKey: string | null = null;

  function bindIfReady() {
    if (offer.buyerAccepted && offer.sellerAccepted && offer.agreementState === 'draft') {
      offer = { ...offer, agreementState: 'accepted' };
    }
    if (
      offer.agreementState === 'accepted' &&
      offer.escrowAddress !== '' &&
      offer.fundingState === 'draft'
    ) {
      offer = { ...offer, fundingState: 'awaiting_funding' };
    }
  }
  bindIfReady();

  async function checkRequest(request: SubmitRequest): Promise<{
    code: 'BUYER_ROLE_REQUIRED' | 'NETWORK_MISMATCH' | 'TERMS_CHANGED';
    message: string;
  } | null> {
    if (request.signerAddress !== offer.buyer || request.intent.buyer !== offer.buyer) {
      return { code: 'BUYER_ROLE_REQUIRED', message: 'Only the pact buyer may do this.' };
    }
    if (request.network !== offer.network || request.intent.network !== offer.network) {
      return { code: 'NETWORK_MISMATCH', message: `This pact settles on ${offer.network}.` };
    }
    // Compare the whole intent, not just its digest field: a tampered intent can
    // carry the original digest unchanged. A production server must do the same.
    const expected = await buildBuyerIntent(request.intent.action, offer).catch(() => null);
    if (!expected || canonicalJson(expected) !== canonicalJson(request.intent)) {
      return {
        code: 'TERMS_CHANGED',
        message: 'The signed intent does not match the current terms.',
      };
    }
    return null;
  }

  async function settle(key: string): Promise<FundingReceipt> {
    const receipt: FundingReceipt = {
      pactId: offer.pactId,
      idempotencyKey: key,
      amountMinor: offer.amountMinor,
      transactionHash: await sha256Hex(`fixture-tx:${key}`),
    };
    receipts.set(key, receipt);
    pending.delete(key);
    reservedKey = null;
    offer = { ...offer, fundingState: 'funded', fundingReceipt: receipt };
    return receipt;
  }

  return {
    async fetchOffer(pactId) {
      fetches += 1;
      if (scenario === 'load_fails_once' && fetches === 1)
        throw new Error('fixture: service unavailable');
      if (scenario === 'not_found' || pactId !== offer.pactId) return null;
      // The first load shows the original terms; the buyer's pre-sign refetch sees new ones.
      if (termsChangeArmed && fetches >= 2) {
        termsChangeArmed = false;
        offer = {
          ...offer,
          offerRevision: offer.offerRevision + 1,
          amountMinor: offer.amountMinor + 500_000_000n,
          termsDigest: FIXTURE_TERMS_DIGEST_V2,
        };
      }
      const wire = serializeOffer(offer);
      return scenario === 'private_leak'
        ? { ...wire, privateTerms: 'synthetic leaked plaintext' }
        : wire;
    },

    async acceptTerms(request): Promise<AcceptResult> {
      const problem = await checkRequest(request);
      if (problem) return { ok: false, ...problem };
      if (request.intent.action !== 'ACCEPT_TERMS') {
        return { ok: false, code: 'AGREEMENT_NOT_DRAFT', message: 'Wrong intent action.' };
      }
      if (offer.buyerAccepted) return { ok: true }; // idempotent replay
      if (offer.agreementState !== 'draft' || offer.fundingState !== 'draft') {
        return {
          ok: false,
          code: 'AGREEMENT_NOT_DRAFT',
          message: 'These terms can no longer be accepted.',
        };
      }
      if (Math.floor(now() / 1000) > offer.acceptBy) {
        return {
          ok: false,
          code: 'DEADLINE_PASSED',
          message: 'The acceptance deadline has passed.',
        };
      }
      if (acceptRejectionsLeft > 0) {
        acceptRejectionsLeft -= 1;
        return {
          ok: false,
          code: 'WALLET_REJECTED',
          message: 'User declined the signature request.',
        };
      }
      offer = { ...offer, buyerAccepted: true };
      bindIfReady();
      return { ok: true };
    },

    async fundEscrow(request): Promise<FundResult> {
      const key = request.intent.idempotencyKey;
      const existing = receipts.get(key);
      if (existing) return { kind: 'confirmed', receipt: existing };
      const inFlight = pending.get(key);
      if (inFlight) return { kind: 'submitted', transactionHash: inFlight.transactionHash };
      // Reserve synchronously, before any await, like `FundingReceiptStore.reserve`:
      // a concurrent duplicate (same or different key) sees the reservation.
      if (reservedKey !== null) {
        return {
          kind: 'rejected',
          code: 'FUNDING_IN_PROGRESS',
          message: 'A funding attempt is already in progress.',
        };
      }
      reservedKey = key;
      const reject = (
        code: Extract<FundResult, { kind: 'rejected' }>['code'],
        message: string,
      ): FundResult => {
        reservedKey = null; // definitive rejection before any funds moved
        return { kind: 'rejected', code, message };
      };
      const problem = await checkRequest(request);
      if (problem) return reject(problem.code, problem.message);
      if (request.intent.action !== 'FUND_ESCROW')
        return reject('FUNDING_STATE_CONFLICT', 'Wrong intent action.');
      if (offer.agreementState !== 'accepted' || !offer.buyerAccepted || !offer.sellerAccepted) {
        return reject('TERMS_NOT_ACCEPTED', 'Both parties must accept the current terms first.');
      }
      if (offer.fundingState !== 'awaiting_funding')
        return reject('FUNDING_STATE_CONFLICT', 'This pact is not awaiting funding.');
      if (fundRejectionsLeft > 0) {
        fundRejectionsLeft -= 1;
        return reject('WALLET_REJECTED', 'User declined the signature request.');
      }
      if (insufficientLeft > 0) {
        insufficientLeft -= 1;
        return reject('INSUFFICIENT_FUNDS', 'Buyer has insufficient available balance.');
      }
      deposits += 1;
      const transactionHash = await sha256Hex(`fixture-tx:${key}`);
      pending.set(key, { transactionHash, pollsLeft: confirmationPolls });
      offer = { ...offer, fundingState: 'funding_pending' };
      if (ambiguousLeft > 0) {
        ambiguousLeft -= 1;
        // The deposit happened; the response is lost. The reservation is kept.
        throw new Error('fixture: connection reset after submission');
      }
      return { kind: 'submitted', transactionHash };
    },

    async getFundingStatus({ pactId, idempotencyKey }): Promise<FundingStatus> {
      if (pactId !== offer.pactId) return { kind: 'none' };
      const receipt = receipts.get(idempotencyKey);
      if (receipt) return { kind: 'confirmed', receipt };
      const inFlight = pending.get(idempotencyKey);
      if (!inFlight) return { kind: 'none' };
      inFlight.pollsLeft -= 1;
      if (inFlight.pollsLeft > 0)
        return { kind: 'pending', transactionHash: inFlight.transactionHash };
      return { kind: 'confirmed', receipt: await settle(idempotencyKey) };
    },

    depositCount: () => deposits,
    fetchCount: () => fetches,
    current: () => offer,
    sellerAccept: () => {
      offer = { ...offer, sellerAccepted: true };
      bindIfReady();
    },
    bindEscrow: () => {
      offer = { ...offer, escrowAddress: FIXTURE_ESCROW };
      bindIfReady();
    },
  };
}
