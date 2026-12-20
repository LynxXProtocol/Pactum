import { describe, expect, it, vi } from 'vitest';
import {
  createHttpSellerProfileTransport,
  deriveSellerProfileUncertainty,
  isValidSellerAddress,
  normalizeSellerAddress,
  parseLegacyCountersResponse,
  parseSellerProfileResponse,
} from './sellerProfileApi';
import {
  createSellerProfileFixturePayload,
  FIXTURE_SELLER_ELIGIBLE,
  FIXTURE_SELLER_EMPTY,
  FIXTURE_SELLER_PROFILE_NOW,
  FIXTURE_SELLER_REPEATED,
  getSellerProfileFixtureLegacy,
  getSellerProfileFixtureSummary,
  type SellerProfileFixtureName,
} from './sellerProfileFixtures';
import {
  SellerProfileError,
  SELLER_PROFILE_POLICY_VERSION,
  SELLER_PROFILE_PROJECTION_VERSION,
  type SellerProfileSummary,
} from './sellerProfileTypes';

const NOW = FIXTURE_SELLER_PROFILE_NOW;

function catchError(fn: () => unknown): SellerProfileError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(SellerProfileError);
    return error as SellerProfileError;
  }
  throw new Error('Expected function to throw a SellerProfileError');
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('seller profile address helpers', () => {
  it('normalizes addresses by trimming and upper-casing', () => {
    expect(normalizeSellerAddress(`  ${FIXTURE_SELLER_ELIGIBLE.toLowerCase()}  `)).toBe(
      FIXTURE_SELLER_ELIGIBLE,
    );
    expect(isValidSellerAddress(` ${FIXTURE_SELLER_ELIGIBLE.toLowerCase()} `)).toBe(true);
    expect(isValidSellerAddress('not-an-address')).toBe(false);
    expect(isValidSellerAddress('')).toBe(false);
  });
});

describe('PACT-119 uncertainty derivation', () => {
  it.each<[SellerProfileFixtureName, string, string[], number, number, number]>([
    ['eligible', 'low', ['identity_diversity_unverified'], 0, 0, 0],
    [
      'repeatedCap',
      'moderate',
      [
        'at_completion_threshold',
        'at_counterparty_threshold',
        'counterparty_cap_applied',
        'identity_diversity_unverified',
      ],
      0,
      0,
      3,
    ],
    ['insufficient', 'moderate', ['ineligible', 'identity_diversity_unverified'], 2, 1, 0],
    [
      'empty',
      'high',
      ['no_verified_history', 'ineligible', 'identity_diversity_unverified'],
      3,
      2,
      0,
    ],
    ['legacyOnly', 'moderate', ['ineligible', 'identity_diversity_unverified'], 3, 2, 0],
    [
      'rejected',
      'moderate',
      ['ineligible', 'rejected_records_present', 'identity_diversity_unverified'],
      1,
      0,
      0,
    ],
  ])(
    'derives the documented envelope for the %s fixture',
    (name, level, factors, completionsNeeded, distinctNeeded, excluded) => {
      const uncertainty = deriveSellerProfileUncertainty(getSellerProfileFixtureSummary(name));
      expect(uncertainty).toEqual({
        level,
        factors,
        qualifyingCompletionsNeeded: completionsNeeded,
        distinctCounterpartiesNeeded: distinctNeeded,
        countedExcludedByCap: excluded,
      });
    },
  );

  it('marks duplicate conflicts and rejected records as boundary uncertainty', () => {
    const summary: SellerProfileSummary = {
      ...getSellerProfileFixtureSummary('eligible'),
      diagnostics: {
        inputRecords: 6,
        acceptedRecords: 4,
        rejectedRecords: 2,
        duplicateRecordsIgnored: 0,
        rejectionReasons: { duplicate_conflict: 2 },
      },
    };
    const uncertainty = deriveSellerProfileUncertainty(summary);
    expect(uncertainty.level).toBe('moderate');
    expect(uncertainty.factors).toEqual([
      'rejected_records_present',
      'duplicate_conflicts_present',
      'identity_diversity_unverified',
    ]);
  });
});

describe('parseSellerProfileResponse', () => {
  it('accepts a bare PACT-005 summary and derives the PACT-119 envelope', () => {
    const summary = getSellerProfileFixtureSummary('eligible');
    const snapshot = parseSellerProfileResponse(summary, summary.subject.toLowerCase(), NOW);

    expect(snapshot.policyVersion).toBe(SELLER_PROFILE_POLICY_VERSION);
    expect(snapshot.contractVersion).toBe('pact-123.v1');
    expect(snapshot.subject).toBe(FIXTURE_SELLER_ELIGIBLE);
    expect(snapshot.eligible).toBe(true);
    expect(snapshot.uncertaintySource).toBe('derived');
    expect(snapshot.uncertainty).toEqual(deriveSellerProfileUncertainty(summary));
    expect(snapshot.freshness).toEqual({
      source: 'paid_history_summary',
      fetchedAt: NOW,
      projectedAt: null,
      serverMarkedStale: false,
    });
    expect(snapshot.projectionVersion).toBeUndefined();
    expect(snapshot.digest).toBeUndefined();
  });

  it('accepts the additive PACT-119 projection fields and server stale marker', () => {
    const summary = getSellerProfileFixtureSummary('eligible');
    const payload = createSellerProfileFixturePayload(summary, {
      projection: true,
      projectedAt: '2026-12-19T11:00:00.000Z',
      stale: true,
    });
    const snapshot = parseSellerProfileResponse(payload, summary.subject, NOW);

    expect(snapshot.uncertaintySource).toBe('server');
    expect(snapshot.uncertainty).toEqual(deriveSellerProfileUncertainty(summary));
    expect(snapshot.projectionVersion).toBe(SELLER_PROFILE_PROJECTION_VERSION);
    expect(snapshot.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(snapshot.freshness).toEqual({
      source: 'server_projection',
      fetchedAt: NOW,
      projectedAt: '2026-12-19T11:00:00.000Z',
      serverMarkedStale: true,
    });
  });

  it('rejects private fields recursively without echoing their values', () => {
    const summary = getSellerProfileFixtureSummary('eligible');
    const privateKeys = [
      'pactId',
      'pactIds',
      'counterparty',
      'counterpartyAddress',
      'paidAmountMinor',
      'refundAmountMinor',
      'amountMinor',
      'evidence',
      'evidenceReference',
      'txHash',
      'terms',
      'termsHash',
      'records',
      'facts',
      'ratings',
      'reviews',
      'qualityClaims',
      'legacyOutcome',
      'dueAt',
      'finalizedAt',
      'signature',
      'privateKey',
      'secret',
      'credential',
      'apiKey',
      'password',
    ];
    for (const key of privateKeys) {
      const raw = { ...summary, [key]: 'private-secret-value' };
      const error = catchError(() => parseSellerProfileResponse(raw, summary.subject, NOW));
      expect(error.code, key).toBe('PRIVACY_VIOLATION');
      expect(error.message, key).toContain(`"${key}"`);
      expect(error.message, key).not.toContain('private-secret-value');
    }

    const nested = {
      ...summary,
      diagnostics: {
        ...summary.diagnostics,
        records: [{ pactId: 'pact-secret-123', amount: 99 }],
      },
    };
    const error = catchError(() => parseSellerProfileResponse(nested, summary.subject, NOW));
    expect(error.code).toBe('PRIVACY_VIOLATION');
    expect(error.message).toContain('diagnostics');
    expect(error.message).not.toContain('pact-secret-123');
    expect(error.message).not.toContain('99');
  });

  it('rejects malformed summaries and envelopes with VALIDATION', () => {
    const summary = getSellerProfileFixtureSummary('eligible');
    const validProjection = () =>
      createSellerProfileFixturePayload(summary, {
        projection: true,
        projectedAt: NOW,
      });

    const cases: [string, () => unknown][] = [
      ['non-object response', () => null],
      ['wrong policy version', () => ({ ...summary, policyVersion: 'pact-999.v1' })],
      [
        'subject mismatch',
        () => ({ ...summary, subject: getSellerProfileFixtureSummary('empty').subject }),
      ],
      ['non-boolean eligible', () => ({ ...summary, eligible: 'yes' })],
      ['unknown reason code', () => ({ ...summary, reasonCodes: ['made_up_reason'] })],
      [
        'negative requirement',
        () => ({
          ...summary,
          requirements: { ...summary.requirements, minimumQualifyingCompletedPacts: -1 },
        }),
      ],
      [
        'fractional cap',
        () => ({
          ...summary,
          requirements: { ...summary.requirements, maxCountedPactsPerCounterparty: 2.5 },
        }),
      ],
      [
        'negative category',
        () => ({ ...summary, categories: { ...summary.categories, refunded: -1 } }),
      ],
      ['missing category', () => ({ ...summary, categories: { paid: 4 } })],
      [
        'negative qualifying',
        () => ({ ...summary, qualifying: { ...summary.qualifying, total: -1 } }),
      ],
      [
        'unknown rejection reason',
        () => ({
          ...summary,
          diagnostics: { ...summary.diagnostics, rejectionReasons: { invented: 1 } },
        }),
      ],
      [
        'fractional rejection count',
        () => ({
          ...summary,
          diagnostics: { ...summary.diagnostics, rejectionReasons: { invalid_record: 1.2 } },
        }),
      ],
      [
        'projection version mismatch',
        () => ({ ...validProjection(), projectionVersion: 'pact-119.v2' }),
      ],
      ['digest not sha256', () => ({ ...validProjection(), digest: 'abc123' })],
      [
        'projection missing uncertainty',
        () => {
          const p = validProjection();
          delete p.uncertainty;
          return p;
        },
      ],
      [
        'projection missing projectedAt',
        () => {
          const p = validProjection();
          delete p.projectedAt;
          return p;
        },
      ],
      [
        'projection missing digest',
        () => {
          const p = validProjection();
          delete p.digest;
          return p;
        },
      ],
      ['invalid projectedAt', () => ({ ...validProjection(), projectedAt: 'not-a-date' })],
      ['non-boolean stale', () => ({ ...validProjection(), stale: 'yes' })],
      [
        'unknown uncertainty level',
        () => {
          const p = validProjection();
          const uncertainty = p.uncertainty as Record<string, unknown>;
          return { ...p, uncertainty: { ...uncertainty, level: 'certain' } };
        },
      ],
      [
        'unknown uncertainty factor',
        () => {
          const p = validProjection();
          const uncertainty = p.uncertainty as Record<string, unknown>;
          return { ...p, uncertainty: { ...uncertainty, factors: ['not_a_factor'] } };
        },
      ],
      [
        'server uncertainty inconsistent with summary',
        () => {
          const p = validProjection();
          const uncertainty = p.uncertainty as Record<string, unknown>;
          return { ...p, uncertainty: { ...uncertainty, level: 'moderate' } };
        },
      ],
    ];

    for (const [name, build] of cases) {
      const error = catchError(() => parseSellerProfileResponse(build(), summary.subject, NOW));
      expect(error.code, name).toBe('VALIDATION');
    }

    const emptySummary = getSellerProfileFixtureSummary('empty');
    const emptyProjection = createSellerProfileFixturePayload(emptySummary, {
      projection: true,
      projectedAt: NOW,
    });
    const emptyUncertainty = emptyProjection.uncertainty as Record<string, unknown>;
    const mismatch = catchError(() =>
      parseSellerProfileResponse(
        { ...emptyProjection, uncertainty: { ...emptyUncertainty, level: 'low' } },
        emptySummary.subject,
        NOW,
      ),
    );
    expect(mismatch.code).toBe('VALIDATION');
    expect(mismatch.message).toContain('uncertainty');

    const badFetchedAt = catchError(() =>
      parseSellerProfileResponse(summary, summary.subject, 'not-a-timestamp'),
    );
    expect(badFetchedAt.code).toBe('VALIDATION');
  });
});

describe('parseLegacyCountersResponse', () => {
  it('accepts the flat legacy shape and computes a missing total', () => {
    const flat = parseLegacyCountersResponse(
      { address: FIXTURE_SELLER_ELIGIBLE, fulfilled: 5, late: 2, breached: 1, total: 8 },
      FIXTURE_SELLER_ELIGIBLE.toLowerCase(),
    );
    expect(flat).toEqual({
      source: 'legacy_reputation_endpoint',
      address: FIXTURE_SELLER_ELIGIBLE,
      fulfilled: 5,
      late: 2,
      breached: 1,
      total: 8,
    });

    const noTotal = parseLegacyCountersResponse(
      { address: FIXTURE_SELLER_ELIGIBLE, fulfilled: 2, late: 0, breached: 1 },
      FIXTURE_SELLER_ELIGIBLE,
    );
    expect(noTotal.total).toBe(3);
  });

  it('accepts the camelCase repository/cache shape returned by the backend route', () => {
    const counters = parseLegacyCountersResponse(
      {
        address: FIXTURE_SELLER_ELIGIBLE,
        trustScore: 72,
        totalCommitments: 8,
        fulfilledCommitments: 5,
        lateCommitments: 2,
        breachedCommitments: 1,
        fulfillmentRate: 62.5,
        updatedAt: NOW,
      },
      FIXTURE_SELLER_ELIGIBLE,
    );
    expect(counters).toEqual({
      source: 'legacy_reputation_endpoint',
      address: FIXTURE_SELLER_ELIGIBLE,
      fulfilled: 5,
      late: 2,
      breached: 1,
      total: 8,
    });
  });

  it('rejects mismatched totals, subjects, missing counters and private fields', () => {
    const cases: [string, unknown, string][] = [
      [
        'flat total mismatch',
        { address: FIXTURE_SELLER_ELIGIBLE, fulfilled: 5, late: 2, breached: 1, total: 9 },
        'VALIDATION',
      ],
      [
        'camel total mismatch',
        {
          address: FIXTURE_SELLER_ELIGIBLE,
          fulfilledCommitments: 5,
          lateCommitments: 2,
          breachedCommitments: 1,
          totalCommitments: 9,
        },
        'VALIDATION',
      ],
      [
        'subject mismatch',
        { address: FIXTURE_SELLER_EMPTY, fulfilled: 1, late: 0, breached: 0 },
        'VALIDATION',
      ],
      ['missing counters', { address: FIXTURE_SELLER_ELIGIBLE }, 'VALIDATION'],
      [
        'negative counter',
        { address: FIXTURE_SELLER_ELIGIBLE, fulfilled: -1, late: 0, breached: 0 },
        'VALIDATION',
      ],
      [
        'private field',
        {
          address: FIXTURE_SELLER_ELIGIBLE,
          fulfilled: 1,
          late: 0,
          breached: 0,
          counterparty: 'G-PRIVATE',
        },
        'PRIVACY_VIOLATION',
      ],
    ];
    for (const [name, raw, code] of cases) {
      const error = catchError(() => parseLegacyCountersResponse(raw, FIXTURE_SELLER_ELIGIBLE));
      expect(error.code, name).toBe(code);
      expect(error.message, name).not.toContain('G-PRIVATE');
    }
  });
});

describe('createHttpSellerProfileTransport', () => {
  it('fetches the paid-history summary and legacy counters separately and parses both', async () => {
    const summary = getSellerProfileFixtureSummary('eligible');
    const legacy = getSellerProfileFixtureLegacy('eligible')!;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(`/reputation/${FIXTURE_SELLER_ELIGIBLE}/paid-history`)) {
        return jsonResponse(createSellerProfileFixturePayload(summary));
      }
      if (url.endsWith(`/reputation/${FIXTURE_SELLER_ELIGIBLE}`)) {
        return jsonResponse(legacy);
      }
      return jsonResponse({}, 404);
    });
    const transport = createHttpSellerProfileTransport({
      baseUrl: 'https://api.example.test/',
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => new Date(NOW),
    });

    const result = await transport.fetchProfile(` ${FIXTURE_SELLER_ELIGIBLE.toLowerCase()} `);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const calls = fetchMock.mock.calls as unknown as [string, RequestInit][];
    expect(calls.map(([url]) => url).sort()).toEqual(
      [
        `https://api.example.test/reputation/${FIXTURE_SELLER_ELIGIBLE}`,
        `https://api.example.test/reputation/${FIXTURE_SELLER_ELIGIBLE}/paid-history`,
      ].sort(),
    );
    for (const [, init] of calls) {
      expect(init.method).toBe('GET');
      expect(init.headers).toEqual({ Accept: 'application/json' });
    }
    expect(result.profile.subject).toBe(FIXTURE_SELLER_ELIGIBLE);
    expect(result.profile.freshness.fetchedAt).toBe(NOW);
    expect(result.legacy).toEqual(legacy);
    expect(result.legacyError).toBeNull();
  });

  it('returns legacy failures as a non-blocking legacyError', async () => {
    const summary = getSellerProfileFixtureSummary('eligible');
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/paid-history')) {
        return jsonResponse(createSellerProfileFixturePayload(summary));
      }
      return jsonResponse({ error: 'unavailable' }, 503);
    });
    const transport = createHttpSellerProfileTransport({
      baseUrl: 'https://api.example.test',
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => new Date(NOW),
    });

    const result = await transport.fetchProfile(FIXTURE_SELLER_ELIGIBLE);
    expect(result.profile.eligible).toBe(true);
    expect(result.legacy).toBeNull();
    expect(result.legacyError).toContain('503');
  });

  it('treats a missing legacy record as empty without an error', async () => {
    const summary = getSellerProfileFixtureSummary('eligible');
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/paid-history')) {
        return jsonResponse(createSellerProfileFixturePayload(summary));
      }
      return jsonResponse({ error: 'not found' }, 404);
    });
    const transport = createHttpSellerProfileTransport({
      baseUrl: 'https://api.example.test',
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => new Date(NOW),
    });

    const result = await transport.fetchProfile(FIXTURE_SELLER_ELIGIBLE);
    expect(result.legacy).toBeNull();
    expect(result.legacyError).toBeNull();
  });

  it('maps missing and invalid profiles to typed errors', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: 'not found' }, 404));
    const transport = createHttpSellerProfileTransport({
      baseUrl: 'https://api.example.test',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await expect(transport.fetchProfile(FIXTURE_SELLER_ELIGIBLE)).rejects.toMatchObject({
      name: 'SellerProfileError',
      code: 'NOT_FOUND',
      retryable: false,
    });

    const malformed = createHttpSellerProfileTransport({
      baseUrl: 'https://api.example.test',
      fetchImpl: vi.fn(
        async () => new Response('not json', { status: 200 }),
      ) as unknown as typeof fetch,
    });
    await expect(malformed.fetchProfile(FIXTURE_SELLER_ELIGIBLE)).rejects.toMatchObject({
      code: 'VALIDATION',
    });
  });

  it.each<[number, string, boolean]>([
    [400, 'INVALID_ADDRESS', false],
    [401, 'NOT_FOUND', false],
    [403, 'NOT_FOUND', false],
    [408, 'VALIDATION', true],
    [422, 'VALIDATION', false],
    [429, 'SERVER', true],
    [500, 'SERVER', true],
    [503, 'SERVER', true],
  ])('maps paid-history HTTP %i to %s', async (status, code, retryable) => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/paid-history')) return jsonResponse({ error: 'failure' }, status);
      return jsonResponse({ error: 'not found' }, 404);
    });
    const transport = createHttpSellerProfileTransport({
      baseUrl: 'https://api.example.test',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await expect(transport.fetchProfile(FIXTURE_SELLER_ELIGIBLE)).rejects.toMatchObject({
      code,
      retryable,
      status,
    });
  });

  it('maps network failures and aborts to NETWORK and ABORTED', async () => {
    const networkTransport = createHttpSellerProfileTransport({
      baseUrl: 'https://api.example.test',
      fetchImpl: vi.fn(async () => {
        throw new TypeError('fetch failed');
      }) as unknown as typeof fetch,
    });
    await expect(networkTransport.fetchProfile(FIXTURE_SELLER_ELIGIBLE)).rejects.toMatchObject({
      code: 'NETWORK',
      retryable: true,
    });

    const abortTransport = createHttpSellerProfileTransport({
      baseUrl: 'https://api.example.test',
      fetchImpl: vi.fn(async () => {
        throw new DOMException('aborted', 'AbortError');
      }) as unknown as typeof fetch,
    });
    await expect(abortTransport.fetchProfile(FIXTURE_SELLER_ELIGIBLE)).rejects.toMatchObject({
      code: 'ABORTED',
      retryable: false,
    });
  });

  it('rejects an invalid address before any network call', async () => {
    const fetchMock = vi.fn();
    const transport = createHttpSellerProfileTransport({
      baseUrl: 'https://api.example.test',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await expect(transport.fetchProfile('  nope  ')).rejects.toMatchObject({
      code: 'INVALID_ADDRESS',
      retryable: false,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a response that smuggles a private field', async () => {
    const summary = getSellerProfileFixtureSummary('rejected');
    const payload = { ...createSellerProfileFixturePayload(summary), counterparty: 'G-PRIVATE' };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/paid-history')) return jsonResponse(payload);
      return jsonResponse({ error: 'not found' }, 404);
    });
    const transport = createHttpSellerProfileTransport({
      baseUrl: 'https://api.example.test',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await expect(transport.fetchProfile(summary.subject)).rejects.toMatchObject({
      code: 'PRIVACY_VIOLATION',
    });
  });

  it('uses a repeated-cap fixture snapshot consistently through fixtures', () => {
    const summary = getSellerProfileFixtureSummary('repeatedCap');
    const snapshot = parseSellerProfileResponse(summary, FIXTURE_SELLER_REPEATED, NOW);
    expect(snapshot.qualifying.repeatedCounterpartyExcluded).toBe(3);
    expect(snapshot.uncertainty.level).toBe('moderate');
    expect(summary.subject).toBe(FIXTURE_SELLER_REPEATED);
  });
});
