import { publicEnv } from '../../lib/publicEnv';
import {
  SellerProfileError,
  SELLER_PROFILE_CONTRACT_VERSION,
  SELLER_PROFILE_POLICY_VERSION,
  SELLER_PROFILE_PROJECTION_VERSION,
  type LegacyAttestationCounters,
  type SellerProfileCategoryCounts,
  type SellerProfileDiagnostics,
  type SellerProfileLoadResult,
  type SellerProfileQualifyingCounts,
  type SellerProfileReasonCode,
  type SellerProfileRejectionReason,
  type SellerProfileRequirements,
  type SellerProfileSnapshot,
  type SellerProfileSummary,
  type SellerProfileUncertainty,
  type SellerProfileUncertaintyFactor,
  type SellerProfileUncertaintyLevel,
} from './sellerProfileTypes';

/**
 * Seller profile API client and privacy-safe response parser (PACT-123 / #455).
 *
 * Contract assumptions (documented because PACT-118/PACT-122 are incomplete in this
 * tree):
 *
 *   GET /reputation/:address/paid-history
 *     Existing backend route returning the allowlisted PACT-005 public summary.
 *     Additive PACT-119 projection fields (`projectionVersion`, `uncertainty`,
 *     `projectedAt`, `digest`, `stale`) are accepted when present.
 *
 *   GET /reputation/:address
 *     Existing legacy reputation endpoint. Read separately and shown in a visually
 *     distinct legacy/self-attested section; a failure here never blocks verified
 *     counts.
 */

const STELLAR_ADDRESS = /^G[A-Z2-7]{55}$/;
const FEEDBACK_REASON_CODES: readonly SellerProfileReasonCode[] = [
  'insufficient_qualifying_history',
  'insufficient_distinct_counterparties',
];
const REJECTION_REASONS: readonly SellerProfileRejectionReason[] = [
  'invalid_record',
  'subject_mismatch',
  'unverified_evidence',
  'evidence_kind_mismatch',
  'self_dealing',
  'category_terms_mismatch',
  'duplicate_conflict',
];
const UNCERTAINTY_FACTOR_ORDER: readonly SellerProfileUncertaintyFactor[] = [
  'no_verified_history',
  'ineligible',
  'at_completion_threshold',
  'at_counterparty_threshold',
  'counterparty_cap_applied',
  'rejected_records_present',
  'duplicate_conflicts_present',
  'identity_diversity_unverified',
];
const UNCERTAINTY_LEVELS: readonly SellerProfileUncertaintyLevel[] = ['high', 'moderate', 'low'];

/**
 * Private data that must never cross the seller-profile presentation boundary.
 * Field names are rejected without echoing their values so diagnostics stay safe.
 */
const FORBIDDEN_PRIVATE_KEYS = new Set([
  'pactId',
  'pactIds',
  'pact',
  'pacts',
  'counterparty',
  'counterparties',
  'counterpartyAddress',
  'counterpartyAddresses',
  'paidAmountMinor',
  'refundAmountMinor',
  'amount',
  'amountMinor',
  'amounts',
  'evidence',
  'evidenceReference',
  'reference',
  'txHash',
  'transactionHash',
  'terms',
  'termsHash',
  'issuer',
  'buyer',
  'buyerAddress',
  'sellerAddress',
  'records',
  'recordId',
  'facts',
  'ratings',
  'rating',
  'reviews',
  'review',
  'qualityClaims',
  'legacyOutcome',
  'dueAt',
  'finalizedAt',
  'signature',
  'signedXdr',
  'xdr',
  'authEntry',
  'privateKey',
  'seed',
  'mnemonic',
  'secret',
  'credential',
  'credentials',
  'apiKey',
  'accessToken',
  'refreshToken',
  'password',
  'plaintext',
  'decryptedTerms',
]);

export interface SellerProfileTransport {
  fetchProfile(address: string, signal?: AbortSignal): Promise<SellerProfileLoadResult>;
}

export function normalizeSellerAddress(address: string): string {
  return address.trim().toUpperCase();
}

export function isValidSellerAddress(address: string): boolean {
  return STELLAR_ADDRESS.test(normalizeSellerAddress(address));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function assertNoPrivateFields(value: unknown, path = '$'): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoPrivateFields(item, `${path}[${index}]`));
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, nested] of Object.entries(value)) {
    if (FORBIDDEN_PRIVATE_KEYS.has(key)) {
      throw new SellerProfileError(
        'PRIVACY_VIOLATION',
        `Seller profile response included private field "${key}" at ${path}.`,
      );
    }
    assertNoPrivateFields(nested, `${path}.${key}`);
  }
}

function validation(message: string): never {
  throw new SellerProfileError('VALIDATION', message);
}

function parseReasonCodes(raw: unknown): SellerProfileReasonCode[] {
  if (!Array.isArray(raw)) validation('reasonCodes must be an array.');
  const result: SellerProfileReasonCode[] = [];
  for (const item of raw) {
    if (
      typeof item !== 'string' ||
      !FEEDBACK_REASON_CODES.includes(item as SellerProfileReasonCode)
    ) {
      validation('reasonCodes contains an unknown eligibility reason.');
    }
    if (!result.includes(item as SellerProfileReasonCode)) {
      result.push(item as SellerProfileReasonCode);
    }
  }
  return result;
}

function parseRequirements(raw: unknown): SellerProfileRequirements {
  if (!isRecord(raw)) validation('requirements must be an object.');
  const minimumQualifyingCompletedPacts = raw.minimumQualifyingCompletedPacts;
  const minimumDistinctCounterparties = raw.minimumDistinctCounterparties;
  const maxCountedPactsPerCounterparty = raw.maxCountedPactsPerCounterparty;
  if (
    !isNonNegativeInt(minimumQualifyingCompletedPacts) ||
    !isNonNegativeInt(minimumDistinctCounterparties) ||
    !isNonNegativeInt(maxCountedPactsPerCounterparty)
  ) {
    validation('requirements contain invalid thresholds.');
  }
  return {
    minimumQualifyingCompletedPacts,
    minimumDistinctCounterparties,
    maxCountedPactsPerCounterparty,
  };
}

function parseCategories(raw: unknown): SellerProfileCategoryCounts {
  if (!isRecord(raw)) validation('categories must be an object.');
  const keys: (keyof SellerProfileCategoryCounts)[] = [
    'paid',
    'late',
    'splitResolved',
    'refunded',
    'disputed',
    'cancelled',
    'legacy',
  ];
  const result = {} as SellerProfileCategoryCounts;
  for (const key of keys) {
    const value = raw[key];
    if (!isNonNegativeInt(value)) validation(`categories.${key} must be a non-negative integer.`);
    result[key] = value;
  }
  return result;
}

function parseQualifying(raw: unknown): SellerProfileQualifyingCounts {
  if (!isRecord(raw)) validation('qualifying must be an object.');
  const keys: (keyof SellerProfileQualifyingCounts)[] = [
    'total',
    'paidOnTime',
    'late',
    'splitResolved',
    'distinctCounterparties',
    'repeatedCounterpartyExcluded',
  ];
  const result = {} as SellerProfileQualifyingCounts;
  for (const key of keys) {
    const value = raw[key];
    if (!isNonNegativeInt(value)) validation(`qualifying.${key} must be a non-negative integer.`);
    result[key] = value;
  }
  return result;
}

function parseDiagnostics(raw: unknown): SellerProfileDiagnostics {
  if (!isRecord(raw)) validation('diagnostics must be an object.');
  const fields = [
    'inputRecords',
    'acceptedRecords',
    'rejectedRecords',
    'duplicateRecordsIgnored',
  ] as const;
  const counts: Record<string, number> = {};
  for (const field of fields) {
    const value = raw[field];
    if (!isNonNegativeInt(value))
      validation(`diagnostics.${field} must be a non-negative integer.`);
    counts[field] = value;
  }
  const rawReasons = raw.rejectionReasons;
  if (!isRecord(rawReasons)) validation('diagnostics.rejectionReasons must be an object.');
  const rejectionReasons: Partial<Record<SellerProfileRejectionReason, number>> = {};
  for (const [key, value] of Object.entries(rawReasons)) {
    if (!REJECTION_REASONS.includes(key as SellerProfileRejectionReason)) {
      validation('diagnostics.rejectionReasons contains an unknown reason.');
    }
    if (!isNonNegativeInt(value)) {
      validation(`diagnostics.rejectionReasons.${key} must be a non-negative integer.`);
    }
    if (value > 0) rejectionReasons[key as SellerProfileRejectionReason] = value;
  }
  return {
    inputRecords: counts.inputRecords,
    acceptedRecords: counts.acceptedRecords,
    rejectedRecords: counts.rejectedRecords,
    duplicateRecordsIgnored: counts.duplicateRecordsIgnored,
    rejectionReasons,
  };
}

function parseSummary(raw: unknown, requestedAddress: string): SellerProfileSummary {
  if (!isRecord(raw)) validation('Seller profile response must be a JSON object.');
  if (raw.policyVersion !== SELLER_PROFILE_POLICY_VERSION) {
    validation('Unsupported or missing paid-history policy version.');
  }
  if (typeof raw.subject !== 'string') validation('subject must be a string.');
  const subject = normalizeSellerAddress(raw.subject);
  if (subject !== normalizeSellerAddress(requestedAddress)) {
    validation('Seller profile subject does not match the requested address.');
  }
  if (typeof raw.eligible !== 'boolean') validation('eligible must be a boolean.');
  return {
    policyVersion: SELLER_PROFILE_POLICY_VERSION,
    subject,
    eligible: raw.eligible,
    reasonCodes: parseReasonCodes(raw.reasonCodes),
    requirements: parseRequirements(raw.requirements),
    categories: parseCategories(raw.categories),
    qualifying: parseQualifying(raw.qualifying),
    diagnostics: parseDiagnostics(raw.diagnostics),
  };
}

function parseUncertainty(raw: unknown): SellerProfileUncertainty {
  if (!isRecord(raw)) validation('uncertainty must be an object.');
  if (
    typeof raw.level !== 'string' ||
    !UNCERTAINTY_LEVELS.includes(raw.level as SellerProfileUncertaintyLevel)
  ) {
    validation('uncertainty.level is invalid.');
  }
  if (!Array.isArray(raw.factors)) validation('uncertainty.factors must be an array.');
  const presentFactors = new Set<SellerProfileUncertaintyFactor>();
  for (const factor of raw.factors) {
    if (
      typeof factor !== 'string' ||
      !UNCERTAINTY_FACTOR_ORDER.includes(factor as SellerProfileUncertaintyFactor)
    ) {
      validation('uncertainty.factors contains an unknown factor.');
    }
    presentFactors.add(factor as SellerProfileUncertaintyFactor);
  }
  const factors = UNCERTAINTY_FACTOR_ORDER.filter((factor) => presentFactors.has(factor));
  const qualifyingCompletionsNeeded = raw.qualifyingCompletionsNeeded;
  const distinctCounterpartiesNeeded = raw.distinctCounterpartiesNeeded;
  const countedExcludedByCap = raw.countedExcludedByCap;
  if (
    !isNonNegativeInt(qualifyingCompletionsNeeded) ||
    !isNonNegativeInt(distinctCounterpartiesNeeded) ||
    !isNonNegativeInt(countedExcludedByCap)
  ) {
    validation('uncertainty counts must be non-negative integers.');
  }
  return {
    level: raw.level as SellerProfileUncertaintyLevel,
    factors,
    qualifyingCompletionsNeeded,
    distinctCounterpartiesNeeded,
    countedExcludedByCap,
  };
}

function sameUncertainty(left: SellerProfileUncertainty, right: SellerProfileUncertainty): boolean {
  return (
    left.level === right.level &&
    left.qualifyingCompletionsNeeded === right.qualifyingCompletionsNeeded &&
    left.distinctCounterpartiesNeeded === right.distinctCounterpartiesNeeded &&
    left.countedExcludedByCap === right.countedExcludedByCap &&
    left.factors.length === right.factors.length &&
    left.factors.every((factor, index) => factor === right.factors[index])
  );
}

/**
 * Derives the documented PACT-119 uncertainty envelope when a backend only returns
 * the PACT-005 summary. Kept byte-for-byte aligned with
 * `backend/src/reputation/paid-history/uncertainty.ts` so the presentation does not
 * invent a different interpretation of the same public summary.
 */
export function deriveSellerProfileUncertainty(
  summary: SellerProfileSummary,
): SellerProfileUncertainty {
  const { eligible, qualifying, diagnostics, requirements } = summary;
  const qualifyingCompletionsNeeded = Math.max(
    0,
    requirements.minimumQualifyingCompletedPacts - qualifying.total,
  );
  const distinctCounterpartiesNeeded = Math.max(
    0,
    requirements.minimumDistinctCounterparties - qualifying.distinctCounterparties,
  );
  const countedExcludedByCap = qualifying.repeatedCounterpartyExcluded;

  const present = new Set<SellerProfileUncertaintyFactor>();
  if (diagnostics.acceptedRecords === 0) present.add('no_verified_history');
  if (!eligible) present.add('ineligible');
  if (eligible && qualifying.total === requirements.minimumQualifyingCompletedPacts) {
    present.add('at_completion_threshold');
  }
  if (
    eligible &&
    qualifying.distinctCounterparties === requirements.minimumDistinctCounterparties
  ) {
    present.add('at_counterparty_threshold');
  }
  if (countedExcludedByCap > 0) present.add('counterparty_cap_applied');
  if (diagnostics.rejectedRecords > 0) present.add('rejected_records_present');
  if ((diagnostics.rejectionReasons.duplicate_conflict ?? 0) > 0) {
    present.add('duplicate_conflicts_present');
  }
  present.add('identity_diversity_unverified');

  const factors = UNCERTAINTY_FACTOR_ORDER.filter((factor) => present.has(factor));
  const boundary =
    present.has('at_completion_threshold') ||
    present.has('at_counterparty_threshold') ||
    present.has('counterparty_cap_applied') ||
    present.has('rejected_records_present') ||
    present.has('duplicate_conflicts_present');

  let level: SellerProfileUncertaintyLevel;
  if (diagnostics.acceptedRecords === 0) {
    level = 'high';
  } else if (!eligible || boundary) {
    level = 'moderate';
  } else {
    level = 'low';
  }

  return {
    level,
    factors,
    qualifyingCompletionsNeeded,
    distinctCounterpartiesNeeded,
    countedExcludedByCap,
  };
}

function parseIsoTimestamp(raw: unknown, field: string): string {
  if (typeof raw !== 'string' || raw.trim().length === 0)
    validation(`${field} must be an ISO timestamp.`);
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) validation(`${field} must be an ISO timestamp.`);
  return new Date(parsed).toISOString();
}

/**
 * Parses a paid-history response into a privacy-safe seller profile snapshot.
 * Accepts both a bare PACT-005 summary and the additive PACT-119 projection.
 */
export function parseSellerProfileResponse(
  raw: unknown,
  requestedAddress: string,
  fetchedAt: string,
): SellerProfileSnapshot {
  assertNoPrivateFields(raw);
  const summary = parseSummary(raw, requestedAddress);
  const record = raw as Record<string, unknown>;

  const fetchedIso = parseIsoTimestamp(fetchedAt, 'fetchedAt');
  const derivedUncertainty = deriveSellerProfileUncertainty(summary);
  let uncertainty: SellerProfileUncertainty;
  let uncertaintySource: 'server' | 'derived';
  if (record.uncertainty !== undefined) {
    uncertainty = parseUncertainty(record.uncertainty);
    uncertaintySource = 'server';
    if (!sameUncertainty(uncertainty, derivedUncertainty)) {
      validation('uncertainty does not match the paid-history summary.');
    }
  } else {
    uncertainty = derivedUncertainty;
    uncertaintySource = 'derived';
  }

  let projectionVersion: string | undefined;
  if (record.projectionVersion !== undefined) {
    if (record.projectionVersion !== SELLER_PROFILE_PROJECTION_VERSION) {
      validation('Unsupported seller profile projection version.');
    }
    projectionVersion = SELLER_PROFILE_PROJECTION_VERSION;
  }

  let digest: string | undefined;
  if (record.digest !== undefined) {
    if (typeof record.digest !== 'string' || !/^[a-f0-9]{64}$/.test(record.digest)) {
      validation('digest must be a lowercase SHA-256 hex string.');
    }
    digest = record.digest;
  }

  const projectedAt =
    record.projectedAt === undefined || record.projectedAt === null
      ? null
      : parseIsoTimestamp(record.projectedAt, 'projectedAt');
  if (record.stale !== undefined && typeof record.stale !== 'boolean') {
    validation('stale must be a boolean.');
  }

  // A PACT-119 projection is only complete when it carries its uncertainty
  // envelope, audit timestamp and content digest alongside the base summary.
  if (projectionVersion) {
    if (record.uncertainty === undefined) {
      validation('A pact-119.v1 projection must include uncertainty.');
    }
    if (!projectedAt) validation('A pact-119.v1 projection must include projectedAt.');
    if (!digest) validation('A pact-119.v1 projection must include digest.');
  }

  return {
    ...summary,
    contractVersion: SELLER_PROFILE_CONTRACT_VERSION,
    uncertainty,
    uncertaintySource,
    freshness: {
      source: projectedAt ? 'server_projection' : 'paid_history_summary',
      fetchedAt: fetchedIso,
      projectedAt,
      serverMarkedStale: record.stale === true,
    },
    ...(projectionVersion ? { projectionVersion } : {}),
    ...(digest ? { digest } : {}),
  };
}

function hasOwn(raw: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(raw, key);
}

/**
 * Parses legacy reputation counters. Two existing backend shapes are accepted:
 *
 *   - the flat UI fixture/projection shape `{ address, fulfilled, late, breached, total? }`;
 *   - the repository/cache shape `{ address, trustScore, totalCommitments,
 *     fulfilledCommitments, lateCommitments, breachedCommitments, fulfillmentRate,
 *     updatedAt }` returned by `GET /reputation/:address`.
 *
 * Totals must agree with the component counters. The legacy score fields are ignored
 * on purpose: the seller profile never presents a legacy score as verified history.
 */
export function parseLegacyCountersResponse(
  raw: unknown,
  requestedAddress: string,
): LegacyAttestationCounters {
  assertNoPrivateFields(raw);
  if (!isRecord(raw)) validation('Legacy reputation response must be an object.');
  if (typeof raw.address !== 'string') validation('Legacy reputation address is missing.');
  const address = normalizeSellerAddress(raw.address);
  if (address !== normalizeSellerAddress(requestedAddress)) {
    validation('Legacy reputation address does not match the requested address.');
  }

  const flatShape = hasOwn(raw, 'fulfilled') || hasOwn(raw, 'late') || hasOwn(raw, 'breached');
  const camelShape =
    hasOwn(raw, 'fulfilledCommitments') ||
    hasOwn(raw, 'lateCommitments') ||
    hasOwn(raw, 'breachedCommitments');
  if (!flatShape && !camelShape) {
    validation('Legacy reputation counters are missing.');
  }

  const fulfilled = flatShape ? raw.fulfilled : raw.fulfilledCommitments;
  const late = flatShape ? raw.late : raw.lateCommitments;
  const breached = flatShape ? raw.breached : raw.breachedCommitments;
  if (!isNonNegativeInt(fulfilled) || !isNonNegativeInt(late) || !isNonNegativeInt(breached)) {
    validation('Legacy reputation counters must be non-negative integers.');
  }
  const total = fulfilled + late + breached;
  const declaredTotal = flatShape ? raw.total : raw.totalCommitments;
  if (
    declaredTotal !== undefined &&
    (!isNonNegativeInt(declaredTotal) || declaredTotal !== total)
  ) {
    validation('Legacy reputation total does not match its counters.');
  }
  return {
    source: 'legacy_reputation_endpoint',
    address,
    fulfilled,
    late,
    breached,
    total,
  };
}

function defaultBaseUrl(): string {
  const env = publicEnv as Record<string, string | undefined> | undefined;
  return env?.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000';
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError') ||
    (isRecord(error) && error.name === 'AbortError')
  );
}

function errorForStatus(status: number): SellerProfileError {
  if (status === 400) {
    return new SellerProfileError('INVALID_ADDRESS', 'Enter a valid Stellar seller address.', {
      status,
      retryable: false,
    });
  }
  if (status === 404) {
    return new SellerProfileError('NOT_FOUND', 'No seller profile was found for this address.', {
      status,
      retryable: false,
    });
  }
  if (status === 401 || status === 403) {
    return new SellerProfileError(
      'NOT_FOUND',
      'This seller profile is not available for public lookup.',
      { status, retryable: false },
    );
  }
  if (status === 429 || status >= 500) {
    return new SellerProfileError(
      'SERVER',
      'The seller profile service is temporarily unavailable. Try again.',
      { status, retryable: true },
    );
  }
  return new SellerProfileError(
    'VALIDATION',
    'The seller profile request could not be completed.',
    { status, retryable: status === 408 },
  );
}

export interface HttpSellerProfileTransportOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

export function createHttpSellerProfileTransport(
  options: HttpSellerProfileTransportOptions = {},
): SellerProfileTransport {
  const baseUrl = (options.baseUrl ?? defaultBaseUrl()).replace(/\/$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => new Date());

  async function getJson(path: string, signal?: AbortSignal): Promise<unknown | null> {
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal,
      });
    } catch (error) {
      if (isAbortError(error)) {
        throw new SellerProfileError('ABORTED', 'Seller profile request was cancelled.', {
          retryable: false,
        });
      }
      throw new SellerProfileError(
        'NETWORK',
        'Could not reach the seller profile service. Check your connection and retry.',
        { retryable: true },
      );
    }

    if (response.status === 404) return null;
    if (!response.ok) throw errorForStatus(response.status);
    try {
      return (await response.json()) as unknown;
    } catch {
      throw new SellerProfileError(
        'VALIDATION',
        'The seller profile service returned a malformed response.',
      );
    }
  }

  async function fetchLegacy(
    normalizedAddress: string,
    signal?: AbortSignal,
  ): Promise<LegacyAttestationCounters | null> {
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}/reputation/${encodeURIComponent(normalizedAddress)}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal,
      });
    } catch (error) {
      if (isAbortError(error)) {
        throw new SellerProfileError('ABORTED', 'Seller profile request was cancelled.', {
          retryable: false,
        });
      }
      throw new Error('Legacy attestation service is unreachable.');
    }
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Legacy attestation request failed (${response.status}).`);
    let body: unknown;
    try {
      body = (await response.json()) as unknown;
    } catch {
      throw new Error('Legacy attestation response was malformed.');
    }
    return parseLegacyCountersResponse(body, normalizedAddress);
  }

  return {
    async fetchProfile(address, signal) {
      const normalized = normalizeSellerAddress(address);
      if (!isValidSellerAddress(normalized)) {
        throw new SellerProfileError('INVALID_ADDRESS', 'Enter a valid Stellar seller address.', {
          retryable: false,
        });
      }

      const paidHistoryPromise = getJson(
        `/reputation/${encodeURIComponent(normalized)}/paid-history`,
        signal,
      ).then((body) => {
        if (body === null) {
          throw new SellerProfileError(
            'NOT_FOUND',
            'No seller profile was found for this address.',
            {
              status: 404,
              retryable: false,
            },
          );
        }
        return parseSellerProfileResponse(body, normalized, now().toISOString());
      });

      const legacyPromise = fetchLegacy(normalized, signal).then(
        (legacy) => ({ legacy, legacyError: null as string | null }),
        (error: unknown) => {
          if (error instanceof SellerProfileError && error.code === 'ABORTED') throw error;
          if (signal?.aborted) {
            throw new SellerProfileError('ABORTED', 'Seller profile request was cancelled.', {
              retryable: false,
            });
          }
          return {
            legacy: null,
            legacyError:
              error instanceof Error
                ? error.message
                : 'Legacy attestation data could not be loaded.',
          };
        },
      );

      const [profile, legacyResult] = await Promise.all([paidHistoryPromise, legacyPromise]);
      return { profile, legacy: legacyResult.legacy, legacyError: legacyResult.legacyError };
    },
  };
}
