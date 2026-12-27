/**
 * State model, preview disclosure builder, expiry checks, and privacy guard
 * for the Gated Private-Claim Presentation UI (PACT-150 / #469).
 *
 * Dependencies (interface assumptions):
 *  - PACT-148: Browser-local prover (`proveTrustThresholdLocally`) produces
 *    publicSignals `[aboveThreshold, root, threshold, contextId]` locally.
 *  - PACT-149: Verifier replay & expiry policy binds claims to `verifierContext`
 *    and `expiresAt` with anti-replay `claimNullifier`.
 *  - PACT-123: Seller profile / sample-size context explains threshold scope
 *    without exposing exact scores or private agreement terms.
 */

export const PRIVATE_CLAIM_STATEMENT_ID = 'pactum:reputation:min-fulfilled:v1' as const;

const STELLAR_SECRET_SEED_RE = /\bS[A-Z2-7]{55}\b/;
const FORBIDDEN_DISCLOSURE_KEYS = new Set([
  'secret',
  'holdersecret',
  'privatekey',
  'seed',
  'seedphrase',
  'mnemonic',
  'merklepath',
  'pathelements',
  'exactscore',
  'walletaddress',
  'privateterms',
  'agreementterms',
  'token',
]);

export interface PublicSignalField {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly purpose: string;
}

export interface PrivateClaimPreview {
  readonly claimId: string;
  readonly statementId: string;
  readonly statementSummary: string;
  readonly verifierLabel: string;
  readonly verifierContextId: string;
  readonly snapshotVersion: number;
  readonly snapshotRoot: string;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
  readonly stale: boolean;
  readonly publicSignals: readonly PublicSignalField[];
  readonly keptPrivate: readonly string[];
}

export interface PrivateClaimShareReceipt {
  readonly shareId: string;
  readonly claimId: string;
  readonly sharedAtMs: number;
  readonly expiresAtMs: number;
  readonly verifierContextId: string;
  readonly disclosedSignalKeys: readonly string[];
}

export type PrivateClaimErrorCode =
  | 'WALLET_DISCONNECTED'
  | 'FEATURE_DISABLED'
  | 'CLAIM_EXPIRED'
  | 'CLAIM_STALE'
  | 'PRIVACY_GUARD_VIOLATION'
  | 'NETWORK'
  | 'SERVER';

export interface PrivateClaimTransport {
  preparePreview(input: {
    actorAddress: string;
    nowMs: number;
  }): Promise<PrivateClaimPreview | null>;
  shareClaim(input: {
    actorAddress: string;
    claimId: string;
    verifierContextId: string;
    publicSignals: readonly PublicSignalField[];
    expiresAtMs: number;
    nowMs: number;
  }): Promise<PrivateClaimShareReceipt>;
}

export type PrivateClaimViewState =
  | { readonly phase: 'disabled'; readonly reasonMessage: string }
  | { readonly phase: 'wallet-disconnected' }
  | { readonly phase: 'loading'; readonly actorAddress: string }
  | { readonly phase: 'empty'; readonly actorAddress: string }
  | {
      readonly phase: 'error';
      readonly actorAddress: string;
      readonly code: PrivateClaimErrorCode;
      readonly message: string;
      readonly retryable: boolean;
    }
  | {
      readonly phase: 'ready';
      readonly actorAddress: string;
      readonly preview: PrivateClaimPreview;
      readonly confirmOpen: boolean;
      readonly sharing: boolean;
      readonly shareError: string | null;
      readonly receipt: PrivateClaimShareReceipt | null;
    };

export class PrivateClaimError extends Error {
  readonly code: PrivateClaimErrorCode;
  readonly retryable: boolean;

  constructor(code: PrivateClaimErrorCode, message: string, retryable = false) {
    super(message);
    this.name = 'PrivateClaimError';
    this.code = code;
    this.retryable = retryable;
  }
}

export function isClaimExpired(
  preview: Pick<PrivateClaimPreview, 'expiresAtMs'>,
  nowMs: number,
): boolean {
  return nowMs >= preview.expiresAtMs;
}

export function formatTtlRemaining(expiresAtMs: number, nowMs: number): string {
  const diffMs = expiresAtMs - nowMs;
  if (diffMs <= 0) return 'Expired';
  const totalSeconds = Math.ceil(diffMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    const remMinutes = minutes % 60;
    return `${hours}h ${remMinutes}m remaining`;
  }
  if (minutes > 0) return `${minutes}m ${seconds}s remaining`;
  return `${seconds}s remaining`;
}

/**
 * Verifies no secret keys, private witness values, or private agreement terms
 * are present in the disclosed public-signal payload before rendering or sharing.
 */
export function assertNoPrivateDisclosure(value: unknown, path = 'root'): void {
  if (value === null || value === undefined) return;
  if (typeof value === 'string') {
    if (STELLAR_SECRET_SEED_RE.test(value)) {
      throw new PrivateClaimError(
        'PRIVACY_GUARD_VIOLATION',
        `Blocked secret seed pattern in ${path}`,
        false,
      );
    }
    return;
  }
  if (typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoPrivateDisclosure(value[i], `${path}[${i}]`);
    }
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (FORBIDDEN_DISCLOSURE_KEYS.has(normalized)) {
      throw new PrivateClaimError(
        'PRIVACY_GUARD_VIOLATION',
        `Blocked private field "${key}" from claim disclosure`,
        false,
      );
    }
    assertNoPrivateDisclosure(item, `${path}.${key}`);
  }
}

export const FIXTURE_CLAIM_BASE_TIME_MS = 1_800_000_000_000;

export function createPrivateClaimFixture(
  overrides: Partial<PrivateClaimPreview> = {},
): PrivateClaimPreview {
  const issuedAtMs = overrides.issuedAtMs ?? FIXTURE_CLAIM_BASE_TIME_MS;
  const expiresAtMs = overrides.expiresAtMs ?? issuedAtMs + 15 * 60 * 1000;
  return {
    claimId: 'claim-fixture-0001',
    statementId: PRIVATE_CLAIM_STATEMENT_ID,
    statementSummary:
      'Proves at least 5 fulfilled pacts and 0 breaches within authenticated reputation snapshot v14 without revealing your address, exact score, or agreement terms.',
    verifierLabel: 'Pilot Counterparty Verifier (testnet)',
    verifierContextId: 'ctx-424242',
    snapshotVersion: 14,
    snapshotRoot: '14928374650192837465019283746501',
    issuedAtMs,
    expiresAtMs,
    stale: false,
    publicSignals: [
      {
        key: 'aboveThreshold',
        label: 'Threshold cleared',
        value: '1 (true)',
        purpose: 'Confirms minimum fulfilled reputation requirement is satisfied',
      },
      {
        key: 'snapshotRoot',
        label: 'Snapshot Merkle root',
        value: '14928374650192837465019283746501',
        purpose: 'Pins proof to public reputation snapshot v14',
      },
      {
        key: 'minThreshold',
        label: 'Minimum threshold',
        value: '800',
        purpose: 'Threshold requested by the verifying counterparty',
      },
      {
        key: 'contextId',
        label: 'Verifier challenge context',
        value: 'ctx-424242',
        purpose: 'Binds proof to this session to prevent cross-verifier replay',
      },
    ],
    keptPrivate: [
      'Connected Stellar address and key limbs',
      'Exact Trust Score and individual commitment IDs',
      'Merkle inclusion path and holder secret',
      'Private agreement terms, deliverables, and payment amounts',
    ],
    ...overrides,
  };
}

export function createFixturePrivateClaimTransport(
  options: {
    initialPreview?: PrivateClaimPreview | null;
    shouldFailPrepare?: boolean;
    shouldFailShare?: boolean;
  } = {},
): PrivateClaimTransport {
  const preview =
    options.initialPreview === undefined ? createPrivateClaimFixture() : options.initialPreview;

  return {
    async preparePreview() {
      if (options.shouldFailPrepare) {
        throw new PrivateClaimError(
          'NETWORK',
          'Could not fetch public reputation snapshot. Check your connection and retry.',
          true,
        );
      }
      if (preview) {
        assertNoPrivateDisclosure(preview, 'preview');
      }
      return preview;
    },
    async shareClaim(input) {
      if (options.shouldFailShare) {
        throw new PrivateClaimError(
          'SERVER',
          'Verifier rejected or timed out receiving the claim. You can retry safely.',
          true,
        );
      }
      if (input.nowMs >= input.expiresAtMs) {
        throw new PrivateClaimError(
          'CLAIM_EXPIRED',
          'This claim preview has expired. Refresh to generate a fresh claim before sharing.',
          false,
        );
      }
      assertNoPrivateDisclosure(input.publicSignals, 'shareClaim.publicSignals');
      return {
        shareId: 'share-fixture-0001',
        claimId: input.claimId,
        sharedAtMs: input.nowMs,
        expiresAtMs: input.expiresAtMs,
        verifierContextId: input.verifierContextId,
        disclosedSignalKeys: input.publicSignals.map((s) => s.key),
      };
    },
  };
}
