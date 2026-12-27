import { FIXTURE_SELLER } from './fixtures';
import {
  deriveSellerProfileUncertainty,
  isValidSellerAddress,
  normalizeSellerAddress,
  parseSellerProfileResponse,
  type SellerProfileTransport,
} from './sellerProfileApi';
import {
  SellerProfileError,
  SELLER_PROFILE_POLICY_VERSION,
  SELLER_PROFILE_PROJECTION_VERSION,
  type LegacyAttestationCounters,
  type SellerProfileSnapshot,
  type SellerProfileSummary,
} from './sellerProfileTypes';

/**
 * Deterministic seller-profile fixtures for tests, local walkthroughs and responsive
 * screenshot capture. Every address is synthetic and every counter is hand-written so
 * snapshots stay stable across runs.
 */

export const FIXTURE_SELLER_PROFILE_NOW = '2026-12-19T12:00:00.000Z';

function addressVariant(lastChar: string): string {
  return `${FIXTURE_SELLER.slice(0, -1)}${lastChar}`;
}

export const FIXTURE_SELLER_ELIGIBLE = FIXTURE_SELLER;
export const FIXTURE_SELLER_REPEATED = addressVariant('A');
export const FIXTURE_SELLER_INSUFFICIENT = addressVariant('B');
export const FIXTURE_SELLER_EMPTY = addressVariant('C');
export const FIXTURE_SELLER_LEGACY_ONLY = addressVariant('D');
export const FIXTURE_SELLER_REJECTED = addressVariant('E');

export type SellerProfileFixtureName =
  'eligible' | 'repeatedCap' | 'insufficient' | 'empty' | 'legacyOnly' | 'rejected';

const DEFAULT_REQUIREMENTS = {
  minimumQualifyingCompletedPacts: 3,
  minimumDistinctCounterparties: 2,
  maxCountedPactsPerCounterparty: 2,
} as const;

const EMPTY_CATEGORIES = {
  paid: 0,
  late: 0,
  splitResolved: 0,
  refunded: 0,
  disputed: 0,
  cancelled: 0,
  legacy: 0,
} as const;

const EMPTY_QUALIFYING = {
  total: 0,
  paidOnTime: 0,
  late: 0,
  splitResolved: 0,
  distinctCounterparties: 0,
  repeatedCounterpartyExcluded: 0,
} as const;

const INSUFFICIENT_REASONS = [
  'insufficient_qualifying_history',
  'insufficient_distinct_counterparties',
] as const;

function fixtureSummary(
  subject: string,
  overrides: Partial<SellerProfileSummary> = {},
): SellerProfileSummary {
  return {
    policyVersion: SELLER_PROFILE_POLICY_VERSION,
    subject,
    eligible: false,
    reasonCodes: [],
    requirements: { ...DEFAULT_REQUIREMENTS },
    categories: { ...EMPTY_CATEGORIES },
    qualifying: { ...EMPTY_QUALIFYING },
    diagnostics: {
      inputRecords: 0,
      acceptedRecords: 0,
      rejectedRecords: 0,
      duplicateRecordsIgnored: 0,
      rejectionReasons: {},
    },
    ...overrides,
  };
}

const FIXTURE_SUMMARIES: Record<SellerProfileFixtureName, SellerProfileSummary> = {
  eligible: fixtureSummary(FIXTURE_SELLER_ELIGIBLE, {
    eligible: true,
    reasonCodes: [],
    categories: { ...EMPTY_CATEGORIES, paid: 4 },
    qualifying: {
      total: 4,
      paidOnTime: 4,
      late: 0,
      splitResolved: 0,
      distinctCounterparties: 3,
      repeatedCounterpartyExcluded: 0,
    },
    diagnostics: {
      inputRecords: 4,
      acceptedRecords: 4,
      rejectedRecords: 0,
      duplicateRecordsIgnored: 0,
      rejectionReasons: {},
    },
  }),
  repeatedCap: fixtureSummary(FIXTURE_SELLER_REPEATED, {
    eligible: true,
    reasonCodes: [],
    categories: { ...EMPTY_CATEGORIES, paid: 6 },
    qualifying: {
      total: 3,
      paidOnTime: 3,
      late: 0,
      splitResolved: 0,
      distinctCounterparties: 2,
      repeatedCounterpartyExcluded: 3,
    },
    diagnostics: {
      inputRecords: 6,
      acceptedRecords: 6,
      rejectedRecords: 0,
      duplicateRecordsIgnored: 0,
      rejectionReasons: {},
    },
  }),
  insufficient: fixtureSummary(FIXTURE_SELLER_INSUFFICIENT, {
    reasonCodes: [...INSUFFICIENT_REASONS],
    categories: { ...EMPTY_CATEGORIES, paid: 1 },
    qualifying: {
      total: 1,
      paidOnTime: 1,
      late: 0,
      splitResolved: 0,
      distinctCounterparties: 1,
      repeatedCounterpartyExcluded: 0,
    },
    diagnostics: {
      inputRecords: 1,
      acceptedRecords: 1,
      rejectedRecords: 0,
      duplicateRecordsIgnored: 0,
      rejectionReasons: {},
    },
  }),
  empty: fixtureSummary(FIXTURE_SELLER_EMPTY, {
    reasonCodes: [...INSUFFICIENT_REASONS],
  }),
  legacyOnly: fixtureSummary(FIXTURE_SELLER_LEGACY_ONLY, {
    reasonCodes: [...INSUFFICIENT_REASONS],
    categories: { ...EMPTY_CATEGORIES, legacy: 3 },
    diagnostics: {
      inputRecords: 3,
      acceptedRecords: 3,
      rejectedRecords: 0,
      duplicateRecordsIgnored: 0,
      rejectionReasons: {},
    },
  }),
  rejected: fixtureSummary(FIXTURE_SELLER_REJECTED, {
    reasonCodes: ['insufficient_qualifying_history', 'insufficient_distinct_counterparties'],
    categories: { ...EMPTY_CATEGORIES, paid: 2 },
    qualifying: {
      total: 2,
      paidOnTime: 2,
      late: 0,
      splitResolved: 0,
      distinctCounterparties: 2,
      repeatedCounterpartyExcluded: 0,
    },
    diagnostics: {
      inputRecords: 6,
      acceptedRecords: 2,
      rejectedRecords: 4,
      duplicateRecordsIgnored: 0,
      rejectionReasons: { self_dealing: 4 },
    },
  }),
};

const FIXTURE_LEGACY: Record<SellerProfileFixtureName, LegacyAttestationCounters | null> = {
  eligible: {
    source: 'legacy_reputation_endpoint',
    address: FIXTURE_SELLER_ELIGIBLE,
    fulfilled: 5,
    late: 2,
    breached: 1,
    total: 8,
  },
  repeatedCap: {
    source: 'legacy_reputation_endpoint',
    address: FIXTURE_SELLER_REPEATED,
    fulfilled: 7,
    late: 1,
    breached: 0,
    total: 8,
  },
  insufficient: {
    source: 'legacy_reputation_endpoint',
    address: FIXTURE_SELLER_INSUFFICIENT,
    fulfilled: 2,
    late: 0,
    breached: 0,
    total: 2,
  },
  empty: null,
  legacyOnly: {
    source: 'legacy_reputation_endpoint',
    address: FIXTURE_SELLER_LEGACY_ONLY,
    fulfilled: 3,
    late: 0,
    breached: 0,
    total: 3,
  },
  rejected: {
    source: 'legacy_reputation_endpoint',
    address: FIXTURE_SELLER_REJECTED,
    fulfilled: 1,
    late: 1,
    breached: 1,
    total: 3,
  },
};

export const SELLER_PROFILE_FIXTURE_ADDRESSES: Record<SellerProfileFixtureName, string> = {
  eligible: FIXTURE_SELLER_ELIGIBLE,
  repeatedCap: FIXTURE_SELLER_REPEATED,
  insufficient: FIXTURE_SELLER_INSUFFICIENT,
  empty: FIXTURE_SELLER_EMPTY,
  legacyOnly: FIXTURE_SELLER_LEGACY_ONLY,
  rejected: FIXTURE_SELLER_REJECTED,
};

export function getSellerProfileFixtureSummary(
  name: SellerProfileFixtureName = 'eligible',
): SellerProfileSummary {
  return structuredClone(FIXTURE_SUMMARIES[name]);
}

export function getSellerProfileFixtureLegacy(
  name: SellerProfileFixtureName = 'eligible',
): LegacyAttestationCounters | null {
  const legacy = FIXTURE_LEGACY[name];
  return legacy ? structuredClone(legacy) : null;
}

export function createSellerProfileFixtureSummaryForAddress(
  address: string,
): SellerProfileSummary | null {
  const normalized = normalizeSellerAddress(address);
  const match = (Object.keys(FIXTURE_SUMMARIES) as SellerProfileFixtureName[]).find(
    (name) => normalizeSellerAddress(FIXTURE_SUMMARIES[name].subject) === normalized,
  );
  return match ? getSellerProfileFixtureSummary(match) : null;
}

function fixtureDigest(seed: string): string {
  const hex = Array.from(seed)
    .map((char) => char.charCodeAt(0).toString(16).padStart(2, '0'))
    .join('');
  return `${hex}${'0'.repeat(64)}`.slice(0, 64);
}

export interface SellerProfileFixturePayloadOptions {
  /** Wrap the summary in a full PACT-119 projection envelope. */
  projection?: boolean;
  /** Add a server-side stale marker. Implies `projection`. */
  stale?: boolean;
  projectedAt?: string;
}

/**
 * Builds the raw JSON body the backend would return. By default this is a bare
 * `pact-005.v1` summary, matching the current `GET /reputation/:address/paid-history`
 * route; pass `projection: true` to exercise the additive PACT-119 envelope.
 */
export function createSellerProfileFixturePayload(
  summary: SellerProfileSummary,
  options: SellerProfileFixturePayloadOptions = {},
): Record<string, unknown> {
  if (!options.projection && options.stale === undefined) {
    return structuredClone(summary) as unknown as Record<string, unknown>;
  }
  return {
    ...structuredClone(summary),
    projectionVersion: SELLER_PROFILE_PROJECTION_VERSION,
    uncertainty: deriveSellerProfileUncertainty(summary),
    digest: fixtureDigest(summary.subject),
    projectedAt: options.projectedAt ?? FIXTURE_SELLER_PROFILE_NOW,
    ...(options.stale !== undefined ? { stale: options.stale } : {}),
  };
}

export interface CreateSellerProfileSnapshotOptions extends SellerProfileFixturePayloadOptions {
  fetchedAt?: string;
}

export function createSellerProfileFixtureSnapshot(
  summary: SellerProfileSummary,
  options: CreateSellerProfileSnapshotOptions = {},
): SellerProfileSnapshot {
  const fetchedAt = options.fetchedAt ?? FIXTURE_SELLER_PROFILE_NOW;
  const payload = createSellerProfileFixturePayload(summary, options);
  return parseSellerProfileResponse(payload, summary.subject, fetchedAt);
}

export interface SellerProfileFixtureTransportOptions {
  summary?: SellerProfileSummary | null;
  legacy?: LegacyAttestationCounters | null;
  now?: () => Date;
  projection?: boolean;
  stale?: boolean;
  projectedAt?: string;
  failNextLoad?: boolean;
  staleNextLoad?: boolean;
  legacyError?: string | null;
}

export interface SellerProfileFixtureTransport extends SellerProfileTransport {
  setSummary(next: SellerProfileSummary | null): void;
  setLegacyCounters(next: LegacyAttestationCounters | null): void;
  setLegacyError(message: string | null): void;
  failNextLoad(): void;
  staleNextLoad(): void;
  getCalls(): { address: string; aborted: boolean }[];
}

/**
 * In-memory transport that follows the same parser/privacy contract as the HTTP
 * transport. Used by tests and by the local walkthrough fixture switch.
 */
export function createSellerProfileFixtureTransport(
  options: SellerProfileFixtureTransportOptions = {},
): SellerProfileFixtureTransport {
  let summary =
    options.summary === undefined
      ? getSellerProfileFixtureSummary('eligible')
      : options.summary
        ? structuredClone(options.summary)
        : null;
  let legacy =
    options.legacy === undefined
      ? getSellerProfileFixtureLegacy('eligible')
      : options.legacy
        ? structuredClone(options.legacy)
        : null;
  let legacyError = options.legacyError ?? null;
  let failNext = options.failNextLoad ?? false;
  let staleNext = options.staleNextLoad ?? false;
  const now = options.now ?? (() => new Date(FIXTURE_SELLER_PROFILE_NOW));
  const calls: { address: string; aborted: boolean }[] = [];

  return {
    setSummary(next) {
      summary = next ? structuredClone(next) : null;
    },
    setLegacyCounters(next) {
      legacy = next ? structuredClone(next) : null;
    },
    setLegacyError(message) {
      legacyError = message;
    },
    failNextLoad() {
      failNext = true;
    },
    staleNextLoad() {
      staleNext = true;
    },
    getCalls() {
      return calls.map((call) => ({ ...call }));
    },
    async fetchProfile(address, signal) {
      const normalized = normalizeSellerAddress(address);
      const call = { address: normalized, aborted: false };
      calls.push(call);
      if (signal?.aborted) {
        call.aborted = true;
        throw new SellerProfileError('ABORTED', 'Seller profile request was cancelled.', {
          retryable: false,
        });
      }
      if (!isValidSellerAddress(normalized)) {
        throw new SellerProfileError('INVALID_ADDRESS', 'Enter a valid Stellar seller address.', {
          retryable: false,
        });
      }
      if (failNext) {
        failNext = false;
        throw new SellerProfileError(
          'NETWORK',
          'Could not reach the seller profile service. Check your connection and retry.',
          { retryable: true },
        );
      }
      if (!summary || normalizeSellerAddress(summary.subject) !== normalized) {
        throw new SellerProfileError('NOT_FOUND', 'No seller profile was found for this address.', {
          status: 404,
          retryable: false,
        });
      }
      const staleThisLoad = staleNext;
      staleNext = false;
      const payload = createSellerProfileFixturePayload(summary, {
        projection: options.projection || staleThisLoad,
        stale: staleThisLoad ? true : options.stale,
        projectedAt: options.projectedAt ?? now().toISOString(),
      });
      const profile = parseSellerProfileResponse(payload, normalized, now().toISOString());
      return {
        profile,
        legacy: legacyError ? null : legacy ? structuredClone(legacy) : null,
        legacyError,
      };
    },
  };
}

/** Convenience guard used by walkthrough tooling to verify fixture addresses. */
export function isFixtureSellerAddress(address: string): boolean {
  return Object.values(SELLER_PROFILE_FIXTURE_ADDRESSES).includes(normalizeSellerAddress(address));
}
