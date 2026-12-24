import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { encodeCursor, decodeCursor, commitmentQuerySchema, toApiCommitment } from './commitments';
import {
  PACT_CONTRACT_VERSION,
  pactCursorPageV1Schema,
  pactDtoV1Schema,
} from '../schemas/commitment';

describe('Cursor-Based Keyset Pagination & Filtering (Pactum #124)', () => {
  it('should encode and decode keyset cursor tokens correctly', () => {
    const cursor = {
      time: '2026-08-17T20:00:00.000Z',
      id: 'comm_987654321',
    };

    const token = encodeCursor(cursor);
    assert.ok(typeof token === 'string');
    assert.ok(token.length > 10);

    const decoded = decodeCursor(token);
    assert.deepEqual(decoded, cursor);
  });

  it('should return null for malformed cursor tokens', () => {
    assert.equal(decodeCursor('invalid-token-123'), null);
    assert.equal(decodeCursor(''), null);
    assert.equal(decodeCursor('e30='), null); // empty object "{}"
  });

  it('should validate query parameters with zod schema', () => {
    const validQuery = {
      limit: '15',
      issuer: 'GBZXN7PIRZGNMHGA7289876543210ABCDEF1234567890ABCDEF1234',
      status: 'active',
      template: 'Freeform',
    };

    const parsed = commitmentQuerySchema.safeParse(validQuery);
    assert.ok(parsed.success);
    if (parsed.success) {
      assert.equal(parsed.data.limit, 15);
      assert.equal(parsed.data.status, 'active');
      assert.equal(parsed.data.template, 'Freeform');
    }

    const invalidLimit = {
      limit: '500', // exceeds max 100
    };
    const invalidParsed = commitmentQuerySchema.safeParse(invalidLimit);
    assert.ok(!invalidParsed.success);
  });

  it('maps a commitment_outcomes row onto the shape lib/api.ts consumers expect', () => {
    // CommitmentItem (frontend/src/App.tsx) does `commitment.issuer.charAt(0)`
    // unconditionally -- partyA/partyB, not issuer/counterparty, meant every real row this
    // route returned crashed rendering and the Commitments list silently showed nothing.
    const pending = toApiCommitment({
      time: '2026-08-23T12:57:57.607Z',
      id: '1',
      partyA: 'GISSUERISSUERISSUERISSUERISSUERISSUERISSUERISSUERISSU',
      partyB: 'GCOUNTERPARTYCOUNTERPARTYCOUNTERPARTYCOUNTERPARTYCOUN',
      status: 'pending',
      outcome: 'pending',
      dueDate: '2026-08-23T12:57:55.000Z',
      completedAt: null,
      createdAt: '2026-08-23T12:57:57.608Z',
    });
    assert.equal(pending.id, '1');
    assert.equal(pending.issuer, 'GISSUERISSUERISSUERISSUERISSUERISSUERISSUERISSUERISSU');
    assert.equal(pending.counterparty, 'GCOUNTERPARTYCOUNTERPARTYCOUNTERPARTYCOUNTERPARTYCOUN');
    assert.equal(pending.status, 'Pending');
    assert.equal(pending.outcome, null);
    assert.equal(pending.attested_at, null);
    assert.deepEqual(pending.payment_lifecycle, { version: 'pact-015.v1', state: null });
    assert.equal(pending.due_at, Math.floor(Date.parse('2026-08-23T12:57:55.000Z') / 1000));

    const fulfilled = toApiCommitment({
      time: '2026-08-23T12:57:57.607Z',
      id: '2',
      partyA: 'GISSUERISSUERISSUERISSUERISSUERISSUERISSUERISSUERISSU',
      partyB: 'GCOUNTERPARTYCOUNTERPARTYCOUNTERPARTYCOUNTERPARTYCOUN',
      status: 'completed',
      outcome: 'fulfilled',
      dueDate: '2026-08-23T12:57:55.000Z',
      completedAt: '2026-08-24T00:00:00.000Z',
      createdAt: '2026-08-23T12:57:57.608Z',
    });
    assert.equal(fulfilled.status, 'Fulfilled');
    assert.equal(fulfilled.outcome, 'Fulfilled');
    assert.equal(fulfilled.attested_at, Math.floor(Date.parse('2026-08-24T00:00:00.000Z') / 1000));
    assert.deepEqual(fulfilled.payment_lifecycle, { version: 'pact-015.v1', state: null });

    const disputed = toApiCommitment({
      time: '2026-08-23T12:57:57.607Z',
      id: '3',
      partyA: 'GISSUERISSUERISSUERISSUERISSUERISSUERISSUERISSUERISSU',
      partyB: 'GCOUNTERPARTYCOUNTERPARTYCOUNTERPARTYCOUNTERPARTYCOUN',
      status: 'disputed',
      outcome: 'disputed',
      dueDate: '2026-08-23T12:57:55.000Z',
      completedAt: null,
      createdAt: '2026-08-23T12:57:57.608Z',
    });
    assert.equal(disputed.status, 'Disputed');
  });

  it('accepts versioned v1 cursors and still decodes legacy cursor tokens', () => {
    const cursor = { time: '2026-12-15T00:00:00.000Z', id: '42' };
    const token = encodeCursor(cursor);
    const payload = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
    assert.equal(payload.v, 1);
    assert.deepEqual(decodeCursor(token), cursor);

    const legacy = Buffer.from(
      JSON.stringify({ time: '2026-12-15T00:00:00.000Z', id: 'comm_987654321' }),
    ).toString('base64url');
    assert.deepEqual(decodeCursor(legacy), {
      time: '2026-12-15T00:00:00.000Z',
      id: 'comm_987654321',
    });

    const future = Buffer.from(
      JSON.stringify({ v: 2, time: '2026-12-15T00:00:00.000Z', id: '42' }),
    ).toString('base64url');
    assert.equal(decodeCursor(future), null);
  });

  it('preserves full u64 precision for on-chain IDs above Number.MAX_SAFE_INTEGER', () => {
    const row = toApiCommitment({
      time: '2026-08-23T12:57:57.607Z',
      id: '18446744073709551615',
      partyA: 'GISSUERISSUERISSUERISSUERISSUERISSUERISSUERISSUERISSU',
      partyB: 'GCOUNTERPARTYCOUNTERPARTYCOUNTERPARTYCOUNTERPARTYCOUN',
      status: 'pending',
      outcome: 'pending',
      dueDate: '2026-08-23T12:57:55.000Z',
      completedAt: null,
      createdAt: '2026-08-23T12:57:57.608Z',
    });
    assert.equal(row.id, '18446744073709551615');
  });
});

describe('Versioned pact DTO contract (PACT-009 / issue #393)', () => {
  const issuer = `G${'A'.repeat(55)}`;
  const counterparty = `G${'B'.repeat(55)}`;

  const dto = {
    contract_version: PACT_CONTRACT_VERSION,
    id: '9007199254740993',
    issuer,
    counterparty,
    terms_hash: 'sha256:fixture',
    due_at: '1797446400',
    status: 'fulfilled',
    outcome: 'fulfilled',
    created_at: '1797000000',
    attested_at: '1797440000',
    encrypted: false,
    amount_minor: '25000000',
    asset: 'XLM',
  };

  it('validates string-valued IDs, timestamps and amounts', () => {
    assert.equal(pactDtoV1Schema.safeParse(dto).success, true);
    assert.equal(
      pactDtoV1Schema.safeParse({
        ...dto,
        payment_lifecycle: { version: 'pact-015.v1', state: null },
      }).success,
      true,
    );
    assert.equal(
      pactDtoV1Schema.safeParse({
        ...dto,
        payment_lifecycle: { version: 'pact-015.v1', state: 'fulfilled' },
      }).success,
      false,
    );

    const unsafeNumberId = { ...dto, id: Number.MAX_SAFE_INTEGER + 1 };
    const floatAmount = { ...dto, amount_minor: '1.5' };
    const leadingZeroAmount = { ...dto, amount_minor: '025000000' };
    const overflowAmount = { ...dto, amount_minor: '170141183460469231731687303715884105728' };
    const legacyStatus = { ...dto, status: 'Fulfilled' };

    for (const candidate of [
      unsafeNumberId,
      floatAmount,
      leadingZeroAmount,
      overflowAmount,
      legacyStatus,
    ]) {
      assert.equal(pactDtoV1Schema.safeParse(candidate).success, false);
    }
  });

  it('validates the versioned cursor response envelope', () => {
    const page = {
      contract_version: PACT_CONTRACT_VERSION,
      api_version: 'v1',
      items: [dto],
      next_cursor: encodeCursor({ time: '2026-12-15T00:00:00.000Z', id: '9007199254740993' }),
      limit: 1,
      has_more: true,
      filter: { status: 'fulfilled' },
    };
    assert.equal(pactCursorPageV1Schema.safeParse(page).success, true);
    assert.equal(
      pactCursorPageV1Schema.safeParse({ ...page, has_more: true, next_cursor: null }).success,
      false,
    );
    assert.equal(pactCursorPageV1Schema.safeParse({ ...page, has_more: false }).success, false);
  });
});
