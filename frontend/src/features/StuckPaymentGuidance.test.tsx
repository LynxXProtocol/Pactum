// @vitest-environment jsdom
import * as matchers from '@testing-library/jest-dom/matchers';
import type {} from '@testing-library/jest-dom/vitest';
/**
 * Tests for StuckPaymentGuidance component.
 *
 * Five failure scenarios (fixtures) demonstrating the recovery path for stuck payments:
 * 1. Payment stuck — buyer eligible for refund (deadline passed, no approval)
 * 2. Dispute frozen — escalation blocked (dispute in progress)
 * 3. Delivery awaiting approval — payment not yet stuck (before deadline)
 * 4. Payment settled — escalation too late (already refunded or cancelled)
 * 5. Invalid deadline — unrecoverable state (requires support)
 */

import { describe, it, expect, vi } from 'vitest';
expect.extend(matchers);
import { render, screen, fireEvent } from '@testing-library/react';
import StuckPaymentGuidance, { CommitmentWithAssessment } from './StuckPaymentGuidance';

const NOW = Math.floor(Date.now() / 1000);
const TOMORROW = NOW + 86400;
const YESTERDAY = NOW - 86400;
const ONE_DAY_AGO = YESTERDAY;

/**
 * Fixture 1: Payment is stuck (deadline passed, no approved delivery)
 * Buyer is eligible to request refund or escalate dispute.
 */
const stuckPaymentFixture: CommitmentWithAssessment = {
  id: 'pact-001-stuck',
  issuer: 'GSELLER123',
  counterparty: 'GBUYER456',
  dueAt: ONE_DAY_AGO,
  status: 'Pending',
  now: NOW,
  userRole: 'buyer',
  escalationEligibility: 'eligible',
  overdueSeconds: 86400,
  escalationDeadlineAt: ONE_DAY_AGO + 604800, // 7-day grace
};

/**
 * Fixture 2: Dispute is frozen (escalation blocked)
 * Buyer cannot escalate; must wait for dispute resolution.
 */
const disputeFrozenFixture: CommitmentWithAssessment = {
  id: 'pact-002-frozen',
  issuer: 'GSELLER789',
  counterparty: 'GBUYER456',
  dueAt: ONE_DAY_AGO,
  status: 'Pending',
  now: NOW,
  userRole: 'buyer',
  escalationEligibility: 'frozen',
  overdueSeconds: 86400,
};

/**
 * Fixture 3: Delivery awaiting approval (not yet stuck)
 * Deadline has not passed; no escalation action available.
 */
const awaitingApprovalFixture: CommitmentWithAssessment = {
  id: 'pact-003-pending',
  issuer: 'GSELLER111',
  counterparty: 'GBUYER456',
  dueAt: TOMORROW,
  status: 'Pending',
  now: NOW,
  userRole: 'buyer',
  escalationEligibility: 'not_due',
  overdueSeconds: 0,
};

/**
 * Fixture 4: Payment is settled (too late to escalate)
 * Escrow is already released/refunded; no further action possible.
 */
const paymentSettledFixture: CommitmentWithAssessment = {
  id: 'pact-004-settled',
  issuer: 'GSELLER222',
  counterparty: 'GBUYER456',
  dueAt: ONE_DAY_AGO,
  status: 'Fulfilled',
  now: NOW,
  userRole: 'buyer',
  escalationEligibility: 'settled',
};

/**
 * Fixture 5: Invalid deadline (unrecoverable)
 * Deadline arithmetic failed; requires support intervention.
 */
const invalidDeadlineFixture: CommitmentWithAssessment = {
  id: 'pact-005-invalid',
  issuer: 'GSELLER333',
  counterparty: 'GBUYER456',
  dueAt: -1, // Invalid timestamp
  status: 'Pending',
  now: NOW,
  userRole: 'buyer',
  escalationEligibility: 'invalid_due_time',
};

describe('StuckPaymentGuidance', () => {
  describe('Fixture 1: Stuck payment (eligible for escalation)', () => {
    it('displays urgent status with refund and dispute actions', () => {
      const refundHandler = vi.fn();
      const disputeHandler = vi.fn();

      render(
        <StuckPaymentGuidance
          commitment={stuckPaymentFixture}
          onEscalateRefund={refundHandler}
          onEscalateDispute={disputeHandler}
        />
      );

      // Status headline indicates escalation is available
      expect(screen.getByText(/Payment is stuck/i)).toBeInTheDocument();
      expect(screen.getAllByText(/escalation/i).length).toBeGreaterThan(0);

      // Both actions are rendered for buyer role
      const refundButton = screen.getByRole('button', { name: /Request Refund/i });
      const disputeButton = screen.getByRole('button', { name: /Escalate Dispute/i });

      expect(refundButton).toBeInTheDocument();
      expect(disputeButton).toBeInTheDocument();

      // Actions trigger callbacks
      fireEvent.click(refundButton);
      expect(refundHandler).toHaveBeenCalled();

      fireEvent.click(disputeButton);
      expect(disputeHandler).toHaveBeenCalled();
    });

    it('shows overdue time in status indicator', () => {
      render(<StuckPaymentGuidance commitment={stuckPaymentFixture} />);

      // Should show "1 day overdue" or similar
      expect(screen.getByText(/overdue/i)).toBeInTheDocument();
    });

    it('provides help link to escalation documentation', () => {
      render(<StuckPaymentGuidance commitment={stuckPaymentFixture} />);

      const helpLink = screen.getByRole('link', { name: /Learn more/i });
      expect(helpLink).toHaveAttribute('href', '/help/stuck-payment-escalation');
    });

    it('renders compact badge variant', () => {
      const { container } = render(
        <StuckPaymentGuidance commitment={stuckPaymentFixture} compact={true} />
      );

      // Compact badge should not contain action buttons
      const buttons = container.querySelectorAll('button');
      expect(buttons).toHaveLength(0);

      // Should show status text in badge
      expect(screen.getByText(/Stuck — Escalation available/i)).toBeInTheDocument();
    });
  });

  describe('Fixture 2: Dispute frozen (blocked from escalation)', () => {
    it('indicates dispute is in progress and blocks escalation actions', () => {
      render(<StuckPaymentGuidance commitment={disputeFrozenFixture} />);

      expect(screen.getByText(/Dispute is in progress/i)).toBeInTheDocument();
      expect(screen.getByText(/frozen pending resolution/i)).toBeInTheDocument();

      // Refund and dispute buttons should NOT be present (not eligible)
      expect(screen.queryByRole('button', { name: /Request Refund/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Escalate Dispute/i })).not.toBeInTheDocument();
    });

    it('provides help link for dispute resolution', () => {
      render(<StuckPaymentGuidance commitment={disputeFrozenFixture} />);

      const helpLink = screen.getByRole('link', { name: /Learn more/i });
      expect(helpLink).toHaveAttribute('href', '/help/dispute-resolution');
    });

    it('shows "Dispute in progress" status label', () => {
      render(<StuckPaymentGuidance commitment={disputeFrozenFixture} compact={true} />);

      expect(screen.getByText(/Dispute in progress/i)).toBeInTheDocument();
    });
  });

  describe('Fixture 3: Delivery awaiting approval (not yet stuck)', () => {
    it('shows countdown until deadline without escalation actions', () => {
      render(<StuckPaymentGuidance commitment={awaitingApprovalFixture} />);

      expect(screen.getByRole('heading', { name: /on track/i })).toBeInTheDocument();
      expect(screen.getByText(/due in 1 day/i)).toBeInTheDocument();

      // No escalation actions should be available
      expect(screen.queryByRole('button', { name: /Request Refund/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Escalate Dispute/i })).not.toBeInTheDocument();
    });

    it('provides help link for commitment timeline', () => {
      render(<StuckPaymentGuidance commitment={awaitingApprovalFixture} />);

      const helpLink = screen.getByRole('link', { name: /Learn more/i });
      expect(helpLink).toHaveAttribute('href', '/help/commitment-timeline');
    });

    it('renders with neutral status badge in compact mode', () => {
      render(<StuckPaymentGuidance commitment={awaitingApprovalFixture} compact={true} />);

      // Should not have red warning styling
      const badge = screen.getByText(/on track/i).closest('div');
      expect(getComputedStyle(badge!).color).not.toBe('rgb(220, 38, 38)');
    });
  });

  describe('Fixture 4: Payment settled (too late to escalate)', () => {
    it('shows terminal state with no escalation options', () => {
      render(<StuckPaymentGuidance commitment={paymentSettledFixture} />);

      expect(screen.getByText(/Payment is settled/i)).toBeInTheDocument();
      expect(screen.getByText(/closed, refunded, or cancelled/i)).toBeInTheDocument();

      // No escalation actions
      expect(screen.queryByRole('button', { name: /Request Refund/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Escalate Dispute/i })).not.toBeInTheDocument();
    });

    it('provides help link for settled commitments', () => {
      render(<StuckPaymentGuidance commitment={paymentSettledFixture} />);

      const helpLink = screen.getByRole('link', { name: /Learn more/i });
      expect(helpLink).toHaveAttribute('href', '/help/settled-commitments');
    });

    it('shows "Settled" status label in compact mode', () => {
      render(<StuckPaymentGuidance commitment={paymentSettledFixture} compact={true} />);

      expect(screen.getByText(/Settled/i)).toBeInTheDocument();
    });
  });

  describe('Fixture 5: Invalid deadline (unrecoverable)', () => {
    it('displays error state with support contact guidance', () => {
      render(<StuckPaymentGuidance commitment={invalidDeadlineFixture} />);

      expect(screen.getByText('Commitment timeline is invalid')).toBeInTheDocument();
      expect(screen.getByText(/Contact support/i)).toBeInTheDocument();

      // No escalation actions
      expect(screen.queryByRole('button', { name: /Request Refund/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Escalate Dispute/i })).not.toBeInTheDocument();
    });

    it('provides help link to support', () => {
      render(<StuckPaymentGuidance commitment={invalidDeadlineFixture} />);

      const helpLink = screen.getByRole('link', { name: /Learn more/i });
      expect(helpLink).toHaveAttribute('href', '/help/support');
    });
  });

  describe('Cross-cutting concerns', () => {
    it('calls onViewDetails callback when Details button is clicked', () => {
      const detailsHandler = vi.fn();

      render(
        <StuckPaymentGuidance commitment={stuckPaymentFixture} onViewDetails={detailsHandler} />
      );

      const detailsButton = screen.getByRole('button', { name: /Details/i });
      fireEvent.click(detailsButton);

      expect(detailsHandler).toHaveBeenCalled();
    });

    it('does not display escalation actions for seller role', () => {
      const sellerCommitment: CommitmentWithAssessment = {
        ...stuckPaymentFixture,
        userRole: 'seller',
      };

      render(<StuckPaymentGuidance commitment={sellerCommitment} />);

      // Buyer-specific escalation actions should not be present
      expect(screen.queryByRole('button', { name: /Request Refund/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Escalate Dispute/i })).not.toBeInTheDocument();
    });

    it('renders without color as the only status indicator', () => {
      const { container } = render(<StuckPaymentGuidance commitment={stuckPaymentFixture} />);

      // Status text should always be present, not color-only
      expect(screen.getByText(/Stuck — Escalation available/i)).toBeInTheDocument();

      // Icon should supplement, not replace, text
      const headline = screen.getByText(/Payment is stuck/i);
      expect(headline).toBeInTheDocument();
    });

    it('handles missing optional handlers gracefully', () => {
      const { container } = render(<StuckPaymentGuidance commitment={stuckPaymentFixture} />);

      // Should render without errors even if no handlers provided
      expect(container.querySelector('button')).toBeInTheDocument();
    });

    it('respects compact mode across all fixtures', () => {
      const fixtures = [
        stuckPaymentFixture,
        disputeFrozenFixture,
        awaitingApprovalFixture,
        paymentSettledFixture,
      ];

      fixtures.forEach((fixture) => {
        const { container, unmount } = render(
          <StuckPaymentGuidance commitment={fixture} compact={true} />
        );

        // Compact mode should have inline badge styling
        const badge = container.querySelector('div');
        expect(badge).toHaveStyle('display: inline-flex');

        unmount();
      });
    });
  });

  describe('Status Label Generation', () => {
    it('generates correct labels for each eligibility state', () => {
      const testCases: Array<[CommitmentWithAssessment, RegExp]> = [
        [stuckPaymentFixture, /Stuck — Escalation available/],
        [disputeFrozenFixture, /Dispute in progress/],
        [awaitingApprovalFixture, /on track/i],
        [paymentSettledFixture, /Settled/],
        [invalidDeadlineFixture, /invalid/i],
      ];

      testCases.forEach(([fixture, expectedPattern]) => {
        const { unmount } = render(<StuckPaymentGuidance commitment={fixture} compact={true} />);

        expect(screen.getByText(expectedPattern)).toBeInTheDocument();

        unmount();
      });
    });
  });
});
