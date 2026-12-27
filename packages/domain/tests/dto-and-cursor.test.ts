import { describe, expect, it } from 'vitest';

import {
  CURSOR_EMPTY_PAGE_FIXTURE,
  CURSOR_FILTER_PAGE_FIXTURE,
  CURSOR_FIRST_PAGE_FIXTURE,
  CURSOR_LAST_PAGE_FIXTURE,
  CURSOR_RESPONSE_FIXTURES,
  LEGACY_COMMITMENT_FIXTURES,
  LIFECYCLE_FIXTURES,
  PACT_COMPATIBILITY_POLICY,
  PACT_CONTRACT_VERSION,
  PACT_LIFECYCLE_STATES,
  assertPactDtoV1,
  assertPactListResponseV1,
  decodePactCursor,
  encodePactCursor,
  isPactAmountMinor,
  isPactId,
  isSupportedContractVersion,
  legacyFixtureDto,
  lifecycleFixture,
  normalizePactAmountMinor,
  normalizePactId,
  toLegacyCommitment,
  toPactDtoV1,
  toPactListResponseV1,
  validateCursorPageV1,
  validatePactDtoV1,
  validatePactListResponseV1,
  ContractValidationError,
} from '../src/index.js';

describe('versioning policy', () => {
  it('pins one contract version and fails closed for unknown versions', () => {
    expect(PACT_CONTRACT_VERSION).toBe('pact-009.v1');
    expect(isSupportedContractVersion(PACT_CONTRACT_VERSION)).toBe(true);
    expect(isSupportedContractVersion('pact-009.v2')).toBe(false);
    expect(isSupportedContractVersion(undefined)).toBe(false);
    expect(PACT_COMPATIBILITY_POLICY.unknownVersions).toBe('fail-closed');
  });
});

describe('string-valued IDs and amounts', () => {
  it('accepts canonical decimal IDs and lower-case opaque fixture IDs', () => {
    expect(isPactId('0')).toBe(true);
    expect(isPactId('9007199254740993')).toBe(true);
    expect(isPactId('pact-fixture-0001')).toBe(true);
    expect(isPactId('01')).toBe(false);
    expect(isPactId('1.5')).toBe(false);
    expect(isPactId('-1')).toBe(false);
    expect(isPactId(' HAS SPACE')).toBe(false);
    expect(isPactId('A')).toBe(false);
  });

  it('normalizes safe legacy numbers and rejects unsafe or negative values', () => {
    expect(normalizePactId(42)).toBe('42');
    expect(normalizePactId(42n)).toBe('42');
    expect(() => normalizePactId(Number.MAX_SAFE_INTEGER + 1)).toThrow(ContractValidationError);
    expect(() => normalizePactId(-1)).toThrow(ContractValidationError);
    expect(() => normalizePactId(1.5)).toThrow(ContractValidationError);
  });

  it('keeps amounts as decimal integer strings within i128 range', () => {
    expect(normalizePactAmountMinor(25_000_000)).toBe('25000000');
    expect(normalizePactAmountMinor(25_000_000n)).toBe('25000000');
    expect(normalizePactAmountMinor('170141183460469231731687303715884105727')).toBe(
      '170141183460469231731687303715884105727',
    );
    expect(isPactAmountMinor('170141183460469231731687303715884105728')).toBe(false);
    expect(isPactAmountMinor('01')).toBe(false);
    expect(isPactAmountMinor('-1')).toBe(false);
    expect(isPactAmountMinor('1.5')).toBe(false);
    expect(() => normalizePactAmountMinor(Number.MAX_SAFE_INTEGER + 1)).toThrow(
      ContractValidationError,
    );
  });
});

describe('versioned pact DTO v1', () => {
  it('has deterministic fixtures for every lifecycle state and each validates', () => {
    expect(LIFECYCLE_FIXTURES.map((fixture) => fixture.state)).toEqual([
      'pending',
      'active',
      'fulfilled',
      'late',
      'breached',
      'disputed',
      'refunded',
      'cancelled',
    ]);
    expect(LIFECYCLE_FIXTURES.map((fixture) => fixture.state).sort()).toEqual(
      [...PACT_LIFECYCLE_STATES].sort(),
    );

    for (const fixture of LIFECYCLE_FIXTURES) {
      expect(fixture.dto.status).toBe(fixture.state);
      expect(fixture.dto.outcome).toBe(fixture.outcome);
      expect(fixture.dto.contract_version).toBe(PACT_CONTRACT_VERSION);
      expect(typeof fixture.dto.id).toBe('string');
      expect(typeof fixture.dto.due_at).toBe('string');
      expect(validatePactDtoV1(fixture.dto)).toEqual({ valid: true, issues: [] });
      expect(() => assertPactDtoV1(fixture.dto)).not.toThrow();
    }
  });

  it('converts legacy frontend and backend payloads without precision loss', () => {
    for (const fixture of LEGACY_COMMITMENT_FIXTURES) {
      const dto = legacyFixtureDto(fixture);
      expect(dto.id).toBe(fixture.expectedId);
      expect(dto.status).toBe(fixture.expectedStatus);
      expect(typeof dto.due_at).toBe('string');
      expect(validatePactDtoV1(dto).valid).toBe(true);
    }

    const row = LEGACY_COMMITMENT_FIXTURES[1];
    const dto = legacyFixtureDto(row);
    expect(dto.id).toBe('9007199254740993');
    expect(dto.amount_minor).toBe('25000000');
    // The legacy numeric path refuses this id instead of rounding it.
    expect(() => toLegacyCommitment(dto)).toThrow(ContractValidationError);
  });

  it('round-trips legacy-compatible states and rejects lossy legacy states', () => {
    const legacy = {
      id: 7,
      issuer: `G${'A'.repeat(55)}`,
      counterparty: `G${'B'.repeat(55)}`,
      terms_hash: 'hash',
      due_at: 1797446400,
      status: 'Late',
      outcome: 'Late',
      created_at: 1797000000,
      attested_at: 1797440000,
      encrypted: false,
    } as const;
    const dto = toPactDtoV1(legacy);
    expect(dto.status).toBe('late');
    expect(toLegacyCommitment(dto)).toMatchObject({
      id: 7,
      due_at: 1797446400,
      status: 'Late',
      outcome: 'Late',
    });

    for (const state of ['active', 'refunded', 'cancelled'] as const) {
      expect(() => toLegacyCommitment(lifecycleFixture(state))).toThrow(ContractValidationError);
    }
  });

  it('fails closed with field-level issues for malformed DTOs', () => {
    const base = lifecycleFixture('pending');
    const badId = { ...base, id: 101 };
    const badVersion = { ...base, contract_version: 'pact-009.v2' };
    const badAmount = { ...base, amount_minor: '1.5' };
    const badDue = { ...base, due_at: 1797446400 };
    const badOutcome = { ...base, outcome: 'fulfilled' };

    for (const candidate of [badId, badVersion, badAmount, badDue, badOutcome]) {
      const result = validatePactDtoV1(candidate);
      expect(result.valid).toBe(false);
      expect(result.issues.length).toBeGreaterThan(0);
      expect(() => assertPactDtoV1(candidate)).toThrow(ContractValidationError);
    }

    try {
      assertPactDtoV1(badId);
    } catch (error) {
      expect(error).toBeInstanceOf(ContractValidationError);
      expect((error as ContractValidationError).issues[0]?.field).toBe('id');
      expect((error as ContractValidationError).toEnvelope('req-1').error.code).toBe('INVALID_DTO');
    }
    expect(() => toPactDtoV1({ ...base, id: 1, status: 'unknown' } as never)).toThrow(
      ContractValidationError,
    );
  });
});

describe('cursor response fixtures', () => {
  it('provides valid examples for first, last, empty and filtered pages', () => {
    expect(CURSOR_FIRST_PAGE_FIXTURE.has_more).toBe(true);
    expect(CURSOR_FIRST_PAGE_FIXTURE.next_cursor).not.toBeNull();
    expect(CURSOR_LAST_PAGE_FIXTURE.has_more).toBe(false);
    expect(CURSOR_LAST_PAGE_FIXTURE.next_cursor).toBeNull();
    expect(CURSOR_EMPTY_PAGE_FIXTURE.items).toEqual([]);
    expect(CURSOR_EMPTY_PAGE_FIXTURE.filter).toEqual({ status: 'disputed' });
    expect(CURSOR_FILTER_PAGE_FIXTURE.filter.issuer).toMatch(/^G[A-Z2-7]{55}$/);

    for (const response of CURSOR_RESPONSE_FIXTURES) {
      expect(validatePactListResponseV1(response)).toEqual({ valid: true, issues: [] });
      expect(() => assertPactListResponseV1(response)).not.toThrow();
      expect(validateCursorPageV1(response)).toEqual({ valid: true, issues: [] });
    }
  });

  it('encodes versioned cursors and still decodes legacy cursors', () => {
    const token = encodePactCursor({ time: '2026-12-15T00:00:00.000Z', id: 42 });
    const decoded = decodePactCursor(token);
    expect(decoded).toEqual({
      ok: true,
      cursor: { time: '2026-12-15T00:00:00.000Z', id: '42' },
      legacy: false,
    });

    const legacyToken = Buffer.from(
      JSON.stringify({ time: '2026-12-15T00:00:00.000Z', id: 'comm_987654321' }),
    ).toString('base64url');
    const legacyDecoded = decodePactCursor(legacyToken);
    expect(legacyDecoded).toEqual({
      ok: true,
      cursor: { time: '2026-12-15T00:00:00.000Z', id: 'comm_987654321' },
      legacy: true,
    });
  });

  it('uses the same wire format without a Node Buffer global', () => {
    const cursor = { time: '2026-12-15T00:00:00.000Z', id: '42' };
    const expected = Buffer.from(JSON.stringify({ v: 1, ...cursor })).toString('base64url');
    const original = globalThis.Buffer;
    try {
      globalThis.Buffer = undefined as unknown as typeof Buffer;
      expect(encodePactCursor(cursor)).toBe(expected);
      expect(decodePactCursor(expected)).toEqual({ ok: true, cursor, legacy: false });
    } finally {
      globalThis.Buffer = original;
    }
  });

  it('reports diagnosable cursor failures without throwing', () => {
    expect(decodePactCursor('')).toMatchObject({ ok: false, error: 'malformed_token' });
    expect(decodePactCursor('not-json')).toMatchObject({ ok: false, error: 'malformed_token' });
    const wrongVersion = Buffer.from(
      JSON.stringify({ v: 2, time: '2026-12-15T00:00:00.000Z', id: '42' }),
    ).toString('base64url');
    expect(decodePactCursor(wrongVersion)).toMatchObject({
      ok: false,
      error: 'unsupported_cursor_version',
    });
    const badTime = Buffer.from(JSON.stringify({ v: 1, time: 'nope', id: '42' })).toString(
      'base64url',
    );
    expect(decodePactCursor(badTime)).toMatchObject({ ok: false, error: 'invalid_cursor_time' });
    const badId = Buffer.from(
      JSON.stringify({ v: 1, time: '2026-12-15T00:00:00.000Z', id: 'Bad Id' }),
    ).toString('base64url');
    expect(decodePactCursor(badId)).toMatchObject({ ok: false, error: 'invalid_cursor_id' });
  });

  it('rejects inconsistent page metadata', () => {
    expect(validateCursorPageV1({ limit: 2, has_more: true, next_cursor: null }).valid).toBe(false);
    expect(
      validateCursorPageV1({
        limit: 2,
        has_more: false,
        next_cursor: encodePactCursor({ time: '2026-12-15T00:00:00.000Z', id: '1' }),
      }).valid,
    ).toBe(false);
  });

  it('builds a versioned list response from legacy input', () => {
    const response = toPactListResponseV1({
      items: [
        {
          id: 1,
          issuer: `G${'A'.repeat(55)}`,
          counterparty: `G${'B'.repeat(55)}`,
          terms_hash: '',
          due_at: 1797446400,
          status: 'Pending',
        },
      ],
      next_cursor: encodePactCursor({ time: '2026-12-15T00:00:00.000Z', id: '1' }),
      limit: 1,
      filter: { status: 'pending' },
    });
    expect(response.contract_version).toBe(PACT_CONTRACT_VERSION);
    expect(response.api_version).toBe('v1');
    expect(response.has_more).toBe(true);
    expect(response.items[0]?.id).toBe('1');
    expect(validatePactListResponseV1(response).valid).toBe(true);
  });
});
