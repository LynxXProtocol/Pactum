import { describe, expect, it } from 'vitest';
import {
  LEGACY_COMMITMENT_STATUSES,
  PACT_PAYMENT_LIFECYCLE_VERSION,
  PACT_PAYMENT_STATES,
} from '@pactum/domain';
import {
  CORE_PAYMENT_BADGE_CATEGORIES,
  resolveLegacyStatusBadgeMeta,
  resolveMobileFlowPaymentState,
  resolvePaymentBadgeMeta,
} from './statusPresentation';

describe('statusPresentation (PACT-022 / PACT-015 status vocabulary)', () => {
  it('distinguishes reserved, released, refunded, and pending in text, icon, and accessibility metadata', () => {
    const metas = CORE_PAYMENT_BADGE_CATEGORIES.map((category) =>
      resolvePaymentBadgeMeta(category),
    );

    const labels = new Set(metas.map((m) => m.label));
    const icons = new Set(metas.map((m) => m.icon));
    const ariaLabels = new Set(metas.map((m) => m.ariaLabel));

    expect(labels.size).toBe(4);
    expect(icons.size).toBe(4);
    expect(ariaLabels.size).toBe(4);

    expect(resolvePaymentBadgeMeta('reserved')).toMatchObject({
      category: 'reserved',
      label: 'Reserved',
      icon: 'lock',
      borderStyle: 'solid',
      isTerminal: false,
    });
    expect(resolvePaymentBadgeMeta('released')).toMatchObject({
      category: 'released',
      label: 'Released',
      icon: 'check-circle',
      borderStyle: 'solid',
      isTerminal: true,
    });
    expect(resolvePaymentBadgeMeta('refunded')).toMatchObject({
      category: 'refunded',
      label: 'Refunded',
      icon: 'rotate-ccw',
      borderStyle: 'dashed',
      isTerminal: true,
    });
    expect(resolvePaymentBadgeMeta('pending')).toMatchObject({
      category: 'pending',
      label: 'Pending',
      icon: 'clock',
      borderStyle: 'dotted',
      isTerminal: false,
    });
  });

  it('covers every PACT-015 PactPaymentState explicitly without falling through to unknown', () => {
    for (const state of PACT_PAYMENT_STATES) {
      const meta = resolvePaymentBadgeMeta(state);
      expect(meta.category).not.toBe('unknown');
      expect(meta.label.length).toBeGreaterThan(0);
      expect(meta.description.length).toBeGreaterThan(0);
      expect(meta.contractVersion).toBe(PACT_PAYMENT_LIFECYCLE_VERSION);
    }

    expect(resolvePaymentBadgeMeta('funded').category).toBe('reserved');
    expect(resolvePaymentBadgeMeta('awaiting_funding').category).toBe('pending');
    expect(resolvePaymentBadgeMeta('funding_pending').category).toBe('pending');
    expect(resolvePaymentBadgeMeta('draft').category).toBe('draft');
    expect(resolvePaymentBadgeMeta('cancelled').category).toBe('cancelled');
    expect(resolvePaymentBadgeMeta('disputed').category).toBe('disputed');
  });

  it('fails closed to unknown status for null, undefined, or unrecognized inputs', () => {
    for (const input of [null, undefined, '', 'mystery_state']) {
      const meta = resolvePaymentBadgeMeta(input);
      expect(meta.category).toBe('unknown');
      expect(meta.label).toBe('Unknown status');
      expect(meta.icon).toBe('help-circle');
    }
  });

  it('maps mobile flow statuses without collapsing Funded, Approved, Refunded, or Disputed', () => {
    expect(resolveMobileFlowPaymentState('Funded').paymentState).toBe('reserved');
    expect(resolveMobileFlowPaymentState('Approved').paymentState).toBe('released');
    expect(resolveMobileFlowPaymentState('Refunded').paymentState).toBe('refunded');
    expect(resolveMobileFlowPaymentState('Accepted').paymentState).toBe('awaiting_funding');
    expect(resolveMobileFlowPaymentState('Disputed').paymentState).toBe('disputed');
  });

  it('keeps legacy CommitmentStatus separate from verified payment release icons and labels', () => {
    const legacyMetas = LEGACY_COMMITMENT_STATUSES.map((status) =>
      resolveLegacyStatusBadgeMeta(status),
    );
    const icons = new Set(legacyMetas.map((m) => m.icon));
    expect(icons.size).toBe(LEGACY_COMMITMENT_STATUSES.length);

    for (const meta of legacyMetas) {
      expect(meta.isLegacy).toBe(true);
      expect(meta.ariaLabel).toContain('Legacy commitment status:');
    }

    // Legacy Fulfilled uses plain 'check', distinct from verified payment 'check-circle'
    expect(resolveLegacyStatusBadgeMeta('Fulfilled').icon).toBe('check');
    expect(resolvePaymentBadgeMeta('released').icon).toBe('check-circle');

    // Unknown legacy status fails closed
    expect(resolveLegacyStatusBadgeMeta('bogus')).toMatchObject({
      status: 'Unknown',
      icon: 'help-circle',
      tone: 'unknown',
    });
  });
});
