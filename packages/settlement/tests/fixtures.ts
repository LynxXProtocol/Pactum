/**
 * Deterministic settlement fixtures.
 *
 * Nothing here touches the network. The addresses are real StrKey encodings
 * derived from fixed seeds, the contract id is the deployed testnet registry the
 * SDK points at, and every digest is a sha256 of a literal byte string quoted
 * below, so a failing test can be re-derived by hand.
 *
 * Dependency boundary: PACT-031 (#481) owns the escrow binding that produces
 * `fundingState`, PACT-008 (#405) owns the accepted policy document, and
 * PACT-038 (#486) owns the dispute freeze that produces `lifecycle: 'frozen'`.
 * The fixtures supply those states directly instead of re-implementing them.
 */
import { sha256Hex, toBytes } from '../src/canonical.js';
import type { PactSnapshot, PolicyReader, PactReader, SettlementPolicy } from '../src/types.js';

/** Deployed testnet registry used by the JS SDK (`DEFAULT_CONTRACT_ID`). */
export const TESTNET_REGISTRY_CONTRACT = 'CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E';

/** Pinned public Stellar testnet ledger snapshot (https://soroban-testnet.stellar.org). */
export const TESTNET_PINNED_LEDGER = 6_292_302;
export const TESTNET_PINNED_LEDGER_CLOSE_TIME = 1_797_485_164;
export const TESTNET_USDC_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

/** Fixture escrow address (PACT-031 binds the real one). */
export const FIXTURE_ESCROW = 'CCLVGFF5QV2GSBGS77YBK7XZFDNMUWYKPRJCX7RXFW3PTHVKU477DKLT';

export const FIXTURE_BUYER = 'GBUSPACRAZBIXDMCLR6QH7JPWRFLYY3IS6ML3SGZGKUM3Y5HJ2WIUSTG';
export const FIXTURE_SELLER = 'GCIJTYRKCNRIP3ZIBLIBWIUS4BF3KP6YNEAO72KQY7TKEFQHCEQG7RKQ';
export const FIXTURE_ARBITRATOR = 'GBIK5TVK5VT3SR6QPV37RYVQWVP6HDALZXX3NHHR45V7HRTX7XUXJJAI';
export const FIXTURE_OUTSIDER = 'GAVPK5AYGCPM5CESQQUJJCNLUSGW3UZEYAZM4TRX6B6LTNA7CJY6BLGH';

/** Canonical due time used by every fixture: 2026-12-20T00:00:00Z. */
export const FIXTURE_DUE_AT = 1_797_446_400;
/** Deterministic "now" before the due time. */
export const FIXTURE_NOW = FIXTURE_DUE_AT - 86_400;

/** Pinned artifact bytes and their sha256, used as known-answer vectors. */
export const DELIVERY_V1 = 'pactum-delivery-fixture-v1';
export const DELIVERY_V1_DIGEST =
  'e1ddaeb5dd72dbbfd7af094745f58b7679ebc6fe87ff4bfdfd3b5cae2c81341c';
export const DELIVERY_V2 = 'pactum-delivery-fixture-v2';
export const DELIVERY_V2_DIGEST =
  '499d9746ac1c5948edf23cff2e6b5c4f144a8b147cd9e69885d0d673dfdbdd19';
export const EVIDENCE_V1 = 'pactum-delivery-evidence-v1';
export const EVIDENCE_V1_DIGEST =
  'f3f401a301f680588bd9b78d306c57d5c42b97ca260ccdbba4ffc0f5d27b2065';

/** Sanity check that the quoted digests really are the digests of the bytes. */
export const FIXTURE_DIGESTS = Object.freeze({
  deliveryV1: sha256Hex(toBytes(DELIVERY_V1)),
  deliveryV2: sha256Hex(toBytes(DELIVERY_V2)),
  evidenceV1: sha256Hex(toBytes(EVIDENCE_V1)),
});

export const FIXTURE_TERMS_DIGEST = sha256Hex(toBytes('pactum-accepted-terms-fixture'));

/**
 * Buyer-silence escalation fixtures (PACT-041 / #411).
 *
 * The review window is derived from the pact's canonical `dueAt` plus the
 * accepted policy's `deadlineGraceSeconds`, so the expiry instant is a pure
 * function of fixture data and can be re-derived by hand:
 *   reviewExpiresAt = FIXTURE_DUE_AT + DEFAULT_POLICY.deadlineGraceSeconds
 *                   = 1_797_446_400 + 259_200 = 1_797_705_600
 * (2026-12-23T00:00:00Z). The clock instants below sit one second either side
 * of that boundary so tests never depend on wall-clock time.
 */

/**
 * Agreed resolution action carried by the accepted policy. Silence never
 * resolves to a delivery-success outcome; the only permitted escalation is the
 * policy's agreed remedy.
 */
export const FIXTURE_RESOLUTION_ACTION = 'refund' as const;

export const DEFAULT_POLICY: SettlementPolicy = Object.freeze({
  policyId: 'policy.testnet.launch',
  version: 3,
  revisionLimit: 3,
  deadlineGraceSeconds: 259_200,
  supportedNetworks: Object.freeze(['testnet'] as const),
  supportedAssets: Object.freeze(['native']),
  remedies: Object.freeze(['refund', 'dispute'] as const),
});

export const FIXTURE_REVIEW_EXPIRES_AT =
  FIXTURE_DUE_AT + DEFAULT_POLICY.deadlineGraceSeconds;
/** Fixed clock one second before the review window closes. */
export const FIXTURE_NOW_PRE_EXPIRY = FIXTURE_REVIEW_EXPIRES_AT - 1;
/** Fixed clock one second after the review window closes. */
export const FIXTURE_NOW_POST_EXPIRY = FIXTURE_REVIEW_EXPIRES_AT + 1;

/** Policy variant that pins the agreed buyer-silence resolution action. */
export const REVIEW_EXPIRY_POLICY: SettlementPolicy = Object.freeze({
  ...DEFAULT_POLICY,
  policyId: 'policy.testnet.review-expiry',
  version: 4,
  resolutionAction: FIXTURE_RESOLUTION_ACTION,
});

/**
 * Policy variant that advertises an asset/network the fixture pact does not
 * use, for unsupported-asset / unsupported-network failure coverage.
 */
export const UNSUPPORTED_ASSET_POLICY: SettlementPolicy = Object.freeze({
  ...DEFAULT_POLICY,
  policyId: 'policy.testnet.unsupported-asset',
  version: 5,
  supportedAssets: Object.freeze(['USDC'] as const),
});

export const UNSUPPORTED_NETWORK_POLICY: SettlementPolicy = Object.freeze({
  ...DEFAULT_POLICY,
  policyId: 'policy.testnet.unsupported-network',
  version: 6,
  supportedNetworks: Object.freeze(['public'] as const),
});

/** Pact whose accepted policy pins the review-expiry resolution action. */
export function makeReviewExpiryPact(
  overrides: Partial<PactSnapshot> = {},
): PactSnapshot {
  return makePact({
    pactId: 'pact-fixture-review-expiry',
    acceptedPolicyId: REVIEW_EXPIRY_POLICY.policyId,
    acceptedPolicyVersion: REVIEW_EXPIRY_POLICY.version,
    ...overrides,
  });
}

/** Pact bound to a policy that does not support its asset. */
export function makeUnsupportedAssetPact(
  overrides: Partial<PactSnapshot> = {},
): PactSnapshot {
  return makePact({
    pactId: 'pact-fixture-unsupported-asset',
    acceptedPolicyId: UNSUPPORTED_ASSET_POLICY.policyId,
    acceptedPolicyVersion: UNSUPPORTED_ASSET_POLICY.version,
    ...overrides,
  });
}

/** Pact bound to a policy that does not support its network. */
export function makeUnsupportedNetworkPact(
  overrides: Partial<PactSnapshot> = {},
): PactSnapshot {
  return makePact({
    pactId: 'pact-fixture-unsupported-network',
    acceptedPolicyId: UNSUPPORTED_NETWORK_POLICY.policyId,
    acceptedPolicyVersion: UNSUPPORTED_NETWORK_POLICY.version,
    ...overrides,
  });
}

/**
 * Token-restriction / failed-recipient fixtures (PACT-042 / #412).
 *
 * Each entry is a deterministic, network-free simulation/settlement response
 * shape. `stage` records where the failure was observed (`simulation` or
 * `settlement`), `code` is the stable machine-readable classification, and
 * `retryable` records whether a revalidation-gated retry is permitted. Funds
 * must be preserved on every failure, so `fundsPreserved` is always true.
 */
export type TokenFailureKind =
  | 'trustline-missing'
  | 'unauthorized'
  | 'transfer-failed'
  | 'issuer-rejected'
  | 'invalid-destination';

export interface TokenFailureFixture {
  readonly kind: TokenFailureKind;
  readonly stage: 'simulation' | 'settlement';
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly fundsPreserved: true;
  readonly requiresRevalidation: true;
}

export const TOKEN_FAILURE_FIXTURES: Readonly<
  Record<TokenFailureKind, TokenFailureFixture>
> = Object.freeze({
  'trustline-missing': Object.freeze({
    kind: 'trustline-missing',
    stage: 'simulation',
    code: 'TOKEN_TRUSTLINE_MISSING',
    message: 'destination account has no trustline for the settlement asset',
    retryable: true,
    fundsPreserved: true,
    requiresRevalidation: true,
  }),
  unauthorized: Object.freeze({
    kind: 'unauthorized',
    stage: 'simulation',
    code: 'TOKEN_UNAUTHORIZED',
    message: 'issuer has not authorized the destination trustline',
    retryable: true,
    fundsPreserved: true,
    requiresRevalidation: true,
  }),
  'transfer-failed': Object.freeze({
    kind: 'transfer-failed',
    stage: 'settlement',
    code: 'TOKEN_TRANSFER_FAILED',
    message: 'asset transfer failed during settlement submission',
    retryable: true,
    fundsPreserved: true,
    requiresRevalidation: true,
  }),
  'issuer-rejected': Object.freeze({
    kind: 'issuer-rejected',
    stage: 'settlement',
    code: 'TOKEN_ISSUER_REJECTED',
    message: 'issuer rejected the transfer (asset frozen or clawed back)',
    retryable: false,
    fundsPreserved: true,
    requiresRevalidation: true,
  }),
  'invalid-destination': Object.freeze({
    kind: 'invalid-destination',
    stage: 'simulation',
    code: 'TOKEN_INVALID_DESTINATION',
    message: 'destination account does not exist or cannot receive the asset',
    retryable: false,
    fundsPreserved: true,
    requiresRevalidation: true,
  }),
});

export function makeTokenFailure(
  kind: TokenFailureKind,
  overrides: Partial<TokenFailureFixture> = {},
): TokenFailureFixture {
  return Object.freeze({ ...TOKEN_FAILURE_FIXTURES[kind], ...overrides });
}

/**
 * Deterministic revalidation-success fixture: the same destination after the
 * trustline/authorization issue is fixed. A retry is only allowed once this
 * revalidation succeeds, and the digest is a known-answer vector so tests can
 * assert the revalidated intent matches the canonical transaction.
 */
export const REVALIDATION_SUCCESS_BYTES = 'pactum-revalidation-success-v1';
export const REVALIDATION_SUCCESS_DIGEST = sha256Hex(
  toBytes(REVALIDATION_SUCCESS_BYTES),
);

export const REVALIDATION_SUCCESS_FIXTURE = Object.freeze({
  kind: 'revalidation-success' as const,
  destination: FIXTURE_SELLER,
  asset: Object.freeze({ code: 'XLM', issuer: null }),
  revalidated: true as const,
  digest: REVALIDATION_SUCCESS_DIGEST,
});

export function makePolicy(overrides: Partial<SettlementPolicy> = {}): SettlementPolicy {
  return Object.freeze({ ...DEFAULT_POLICY, ...overrides });
}

export function makePact(overrides: Partial<PactSnapshot> = {}): PactSnapshot {
  return Object.freeze({
    pactId: 'pact-fixture-0001',
    network: 'testnet',
    asset: Object.freeze({ code: 'XLM', issuer: null }),
    amount: 25_000_000n,
    escrowAddress: FIXTURE_ESCROW,
    buyer: FIXTURE_BUYER,
    seller: FIXTURE_SELLER,
    termsDigest: FIXTURE_TERMS_DIGEST,
    dueAt: FIXTURE_DUE_AT,
    fundingState: 'funded',
    lifecycle: 'active',
    acceptedPolicyId: DEFAULT_POLICY.policyId,
    acceptedPolicyVersion: DEFAULT_POLICY.version,
    ...overrides,
  });
}

/** In-memory pact reader matching the `PactReader` boundary. */
export class FixturePactReader implements PactReader {
  private readonly pacts = new Map<string, PactSnapshot>();

  constructor(pacts: readonly PactSnapshot[] = [makePact()]) {
    for (const pact of pacts) {
      this.pacts.set(pact.pactId, pact);
    }
  }

  get(pactId: string): PactSnapshot | undefined {
    return this.pacts.get(pactId);
  }

  put(pact: PactSnapshot): void {
    this.pacts.set(pact.pactId, pact);
  }
}

/** In-memory policy reader matching the `PolicyReader` boundary. */
export class FixturePolicyReader implements PolicyReader {
  private readonly policies = new Map<string, SettlementPolicy>();

  constructor(policies: readonly SettlementPolicy[] = [DEFAULT_POLICY]) {
    for (const policy of policies) {
      this.policies.set(policyKey(policy.policyId, policy.version), policy);
    }
  }

  get(policyId: string, version: number): SettlementPolicy | undefined {
    return this.policies.get(policyKey(policyId, version));
  }
}

export function policyKey(policyId: string, version: number): string {
  return `${policyId}@${version}`;
}

/** Readers preloaded with the review-expiry and unsupported-asset fixtures. */
export function makeReviewExpiryReaders(): {
  pacts: FixturePactReader;
  policies: FixturePolicyReader;
} {
  return {
    pacts: new FixturePactReader([makeReviewExpiryPact()]),
    policies: new FixturePolicyReader([
      DEFAULT_POLICY,
      REVIEW_EXPIRY_POLICY,
      UNSUPPORTED_ASSET_POLICY,
      UNSUPPORTED_NETWORK_POLICY,
    ]),
  };
}
