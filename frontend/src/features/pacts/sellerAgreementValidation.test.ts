import { describe, expect, it } from 'vitest';
import {
  buildSellerShareUrl,
  computeClientTermsHash,
  containsSecretSeed,
  createDefaultSellerFormValues,
  deriveInvitationStatus,
  parseDecimalToMinorUnits,
  toRedactedSellerDiagnostic,
  validateSellerAgreementForm,
} from './sellerAgreementValidation';
import type { SellerInvitationSummary, SellerPactRecord } from './sellerAgreementTypes';

const SELLER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const BUYER = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB43G';
const RESOLVER = 'GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC76D';
const SAMPLE_SECRET = 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const NOW_MS = Date.parse('2026-12-21T12:00:00.000Z');

describe('sellerAgreementValidation (#502 / PACT-094)', () => {
  it('parses decimal amounts into minor units without floating-point drift', () => {
    const res1 = parseDecimalToMinorUnits('250.5', 7);
    expect(res1).toEqual({
      ok: true,
      minorBigInt: 2_505_000_000n,
      minorSafeInt: 2_505_000_000,
    });

    const res2 = parseDecimalToMinorUnits('0.0000001', 7);
    expect(res2).toEqual({ ok: true, minorBigInt: 1n, minorSafeInt: 1 });

    expect(parseDecimalToMinorUnits('0', 7).ok).toBe(false);
    expect(parseDecimalToMinorUnits('-5', 7).ok).toBe(false);
    expect(parseDecimalToMinorUnits('1.12345678', 7).ok).toBe(false);
    expect(parseDecimalToMinorUnits('999999999999', 7).ok).toBe(false);
  });

  it('validates deliverable, dates, parties, and blocks secret keys without echoing them', () => {
    const defaults = createDefaultSellerFormValues(NOW_MS);
    const bad = validateSellerAgreementForm(
      {
        ...defaults,
        title: `Key ${SAMPLE_SECRET}`,
        description: '',
        amount: '0',
        intendedBuyer: SELLER,
        resolver: SAMPLE_SECRET,
      },
      SELLER,
      NOW_MS,
    );

    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors.title).toContain('Secret keys');
      expect(bad.errors.title).not.toContain(SAMPLE_SECRET);
      expect(bad.errors.description).toBeTruthy();
      expect(bad.errors.amount).toBeTruthy();
      expect(bad.errors.intendedBuyer).toContain('seller address');
      expect(bad.errors.resolver).not.toContain(SAMPLE_SECRET);
    }

    const reviewBeforeDue = validateSellerAgreementForm(
      {
        ...defaults,
        title: 'API audit deliverable',
        description: 'Deliver signed security report.',
        amount: '150.25',
        dueAtInput: '2026-12-29T12:00:00.000Z',
        reviewAtInput: '2026-12-28T12:00:00.000Z',
      },
      SELLER,
      NOW_MS,
    );
    expect(reviewBeforeDue.ok).toBe(false);
    if (!reviewBeforeDue.ok) {
      expect(reviewBeforeDue.errors.reviewAtInput).toContain('earlier than the delivery due date');
    }

    const good = validateSellerAgreementForm(
      {
        ...defaults,
        title: 'Design system package',
        description: 'Deliver documented tokens and responsive components.',
        amount: '150.25',
        currency: 'USDC',
        dueAtInput: '2026-12-28T12:00:00.000Z',
        reviewAtInput: '2026-12-31T12:00:00.000Z',
        intendedBuyer: BUYER,
        resolver: RESOLVER,
      },
      SELLER,
      NOW_MS,
    );

    expect(good.ok).toBe(true);
    if (good.ok) {
      expect(good.validated.terms.amountMinor).toBe(1_502_500_000);
      expect(good.validated.terms.currency).toBe('USDC');
      expect(good.validated.terms.metadata?.reviewAt).toBe('2026-12-31T12:00:00.000Z');
      expect(good.validated.resolver).toBe(RESOLVER);
      expect(good.validated.intendedBuyer).toBe(BUYER);
    }
  });

  it('computes deterministic pact-terms.v1 digest independent of metadata key ordering', async () => {
    const hashA = await computeClientTermsHash({
      title: 'Milestone 1',
      description: 'Scope summary',
      amountMinor: 1000,
      currency: 'XLM',
      dueAt: '2026-12-28T12:00:00.000Z',
      metadata: { b: 2, a: 'x' },
    });
    const hashB = await computeClientTermsHash({
      title: 'Milestone 1',
      description: 'Scope summary',
      amountMinor: 1000,
      currency: 'XLM',
      dueAt: '2026-12-28T12:00:00+00:00',
      metadata: { a: 'x', b: 2 },
    });
    expect(hashA).toMatch(/^[0-9a-f]{64}$/);
    expect(hashA).toBe(hashB);
  });

  it('places secret invite tokens only in URL fragments and detects invitation status transitions', () => {
    const url = buildSellerShareUrl(
      'https://pactum.example/',
      'pact-123',
      'b'.repeat(64),
      'secret-invite-token-xyz',
    );
    const parsed = new URL(url);
    expect(parsed.pathname).toBe('/pay/pact-123');
    expect(parsed.search).toBe('');
    expect(parsed.hash).toContain('terms=');
    expect(parsed.hash).toContain('invite=secret-invite-token-xyz');

    const pact: SellerPactRecord = {
      id: 'pact-123',
      seller: SELLER,
      buyer: null,
      resolver: RESOLVER,
      status: 'draft',
      currentVersion: 2,
      acceptedVersion: null,
      termsHash: 'c'.repeat(64),
      terms: {
        title: 'T',
        description: 'D',
        amountMinor: 100,
        currency: 'XLM',
        dueAt: '2026-12-28T12:00:00.000Z',
      },
      createdAt: '2026-12-21T10:00:00.000Z',
      updatedAt: '2026-12-21T11:00:00.000Z',
      acceptedAt: null,
    };

    const baseInv: SellerInvitationSummary = {
      id: 'inv-1',
      pactId: 'pact-123',
      version: 2,
      termsHash: 'c'.repeat(64),
      parties: { seller: SELLER, buyer: null, resolver: RESOLVER },
      tokenPrefix: 'pkt_1234',
      createdBy: SELLER,
      intendedBuyer: null,
      expiresAt: '2026-12-22T12:00:00.000Z',
      revokedAt: null,
      acceptedAt: null,
      acceptedBy: null,
      createdAt: '2026-12-21T11:00:00.000Z',
    };

    expect(deriveInvitationStatus(baseInv, pact, NOW_MS)).toBe('active');
    expect(deriveInvitationStatus({ ...baseInv, version: 1 }, pact, NOW_MS)).toBe('parties_changed');
    expect(
      deriveInvitationStatus({ ...baseInv, expiresAt: '2026-12-21T11:59:00.000Z' }, pact, NOW_MS),
    ).toBe('expired');
    expect(
      deriveInvitationStatus({ ...baseInv, revokedAt: '2026-12-21T11:30:00.000Z' }, pact, NOW_MS),
    ).toBe('revoked');
    expect(
      deriveInvitationStatus(
        { ...baseInv, acceptedAt: '2026-12-21T11:40:00.000Z', acceptedBy: BUYER },
        pact,
        NOW_MS,
      ),
    ).toBe('accepted');
    expect(containsSecretSeed(SAMPLE_SECRET)).toBe(true);
  });

  it('redacts diagnostics cleanly', () => {
    const evt = toRedactedSellerDiagnostic({
      action: 'issue_share_link',
      ok: true,
      code: 'OK',
      pactId: 'pact-1',
      version: 2,
    });
    expect(Object.keys(evt).sort()).toEqual(['action', 'code', 'ok', 'pactId', 'source', 'version']);
  });
});
