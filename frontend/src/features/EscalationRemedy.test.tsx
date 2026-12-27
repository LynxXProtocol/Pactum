// @vitest-environment jsdom
import * as matchers from '@testing-library/jest-dom/matchers';
import type {} from '@testing-library/jest-dom/vitest';
/**
 * Tests for EscalationRemedy component.
 *
 * Tests the two-screen remedy selection flow:
 * 1. Selection screen: buyer chooses between refund or dispute
 * 2. Confirmation screen: review implications and provide reasoning
 */

import { describe, it, expect, vi } from 'vitest';
expect.extend(matchers);
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import EscalationRemedy, { AVAILABLE_REMEDIES } from './EscalationRemedy';

describe('EscalationRemedy', () => {
  describe('Selection Screen', () => {
    it('renders both remedy options by default', () => {
      const handler = vi.fn();

      render(
        <EscalationRemedy
          pactId="test-pact-001"
          onSelectRemedy={handler}
          onCancel={vi.fn()}
        />
      );

      expect(screen.getByText(/Full Refund/)).toBeInTheDocument();
      expect(screen.getByText(/Third-Party Review/)).toBeInTheDocument();
    });

    it('displays remedy descriptions', () => {
      render(
        <EscalationRemedy
          pactId="test-pact-001"
          onSelectRemedy={vi.fn()}
          onCancel={vi.fn()}
        />
      );

      expect(screen.getByText(/refund of the escrowed amount/i)).toBeInTheDocument();
      expect(screen.getByText(/neutral dispute review/i)).toBeInTheDocument();
    });

    it('shows implications for each remedy', () => {
      render(
        <EscalationRemedy
          pactId="test-pact-001"
          onSelectRemedy={vi.fn()}
          onCancel={vi.fn()}
        />
      );

      // Refund implications
      expect(screen.getByText(/funds are released back to you/i)).toBeInTheDocument();
      expect(screen.getByText(/marked as refunded/i)).toBeInTheDocument();

      // Dispute implications
      expect(screen.getByText(/dispute record is created/i)).toBeInTheDocument();
      expect(screen.getByText(/arbiter reviews evidence/i)).toBeInTheDocument();
    });

    it('indicates recommended remedy (refund)', () => {
      render(
        <EscalationRemedy
          pactId="test-pact-001"
          onSelectRemedy={vi.fn()}
          onCancel={vi.fn()}
        />
      );

      // Refund should be marked as recommended
      const refundCard = screen.getByText(/Full Refund/).closest('button');
      expect(refundCard).toHaveTextContent('Recommended');
    });

    it('shows timeline for each remedy', () => {
      render(
        <EscalationRemedy
          pactId="test-pact-001"
          onSelectRemedy={vi.fn()}
          onCancel={vi.fn()}
        />
      );

      expect(screen.getByText(/Settles within 24 hours/)).toBeInTheDocument();
      expect(screen.getByText(/5-7 days/)).toBeInTheDocument();
    });

    it('allows selecting a remedy', () => {
      render(
        <EscalationRemedy
          pactId="test-pact-001"
          onSelectRemedy={vi.fn()}
          onCancel={vi.fn()}
        />
      );

      const refundButton = screen.getByText(/Full Refund/).closest('button');
      fireEvent.click(refundButton!);

      // Continue button should be enabled
      const continueButton = screen.getByRole('button', { name: /Continue/i });
      expect(continueButton).not.toHaveAttribute('disabled');
    });

    it('disables Continue button until remedy is selected', () => {
      render(
        <EscalationRemedy
          pactId="test-pact-001"
          onSelectRemedy={vi.fn()}
          onCancel={vi.fn()}
        />
      );

      const continueButton = screen.getByRole('button', { name: /Continue/i });
      expect(continueButton).toHaveAttribute('disabled');
    });

    it('calls onCancel when Cancel button is clicked', () => {
      const cancelHandler = vi.fn();

      render(
        <EscalationRemedy
          pactId="test-pact-001"
          onSelectRemedy={vi.fn()}
          onCancel={cancelHandler}
        />
      );

      const cancelButton = screen.getByRole('button', { name: /Cancel/i });
      fireEvent.click(cancelButton);

      expect(cancelHandler).toHaveBeenCalled();
    });

    it('calls onCancel when close button (×) is clicked', () => {
      const cancelHandler = vi.fn();

      render(
        <EscalationRemedy
          pactId="test-pact-001"
          onSelectRemedy={vi.fn()}
          onCancel={cancelHandler}
        />
      );

      const closeButton = screen.getByRole('button', { name: /×/i });
      fireEvent.click(closeButton);

      expect(cancelHandler).toHaveBeenCalled();
    });

    it('respects availableRemedies prop to filter options', () => {
      render(
        <EscalationRemedy
          pactId="test-pact-001"
          onSelectRemedy={vi.fn()}
          onCancel={vi.fn()}
          availableRemedies={['refund']}
        />
      );

      // Should only show refund
      expect(screen.getByText(/Full Refund/)).toBeInTheDocument();
      expect(screen.queryByText(/Third-Party Review/)).not.toBeInTheDocument();
    });
  });

  describe('Confirmation Screen', () => {
    it('transitions to confirmation after selecting a remedy and clicking Continue', async () => {
      render(
        <EscalationRemedy
          pactId="test-pact-001"
          onSelectRemedy={vi.fn()}
          onCancel={vi.fn()}
        />
      );

      const refundButton = screen.getByText(/Full Refund/).closest('button');
      fireEvent.click(refundButton!);

      const continueButton = screen.getByRole('button', { name: /Continue/i });
      fireEvent.click(continueButton);

      // Should now show confirmation UI
      await waitFor(() => {
        expect(screen.getByText(/Confirm Escalation/i)).toBeInTheDocument();
      });
    });

    it('displays selected remedy summary on confirmation screen', async () => {
      render(
        <EscalationRemedy
          pactId="test-pact-001"
          onSelectRemedy={vi.fn()}
          onCancel={vi.fn()}
        />
      );

      const refundButton = screen.getByText(/Full Refund/).closest('button');
      fireEvent.click(refundButton!);

      const continueButton = screen.getByRole('button', { name: /Continue/i });
      fireEvent.click(continueButton);

      await waitFor(() => {
        expect(screen.getByText(/Selected Remedy/)).toBeInTheDocument();
        expect(screen.getByText(/Full Refund/)).toBeInTheDocument();
      });
    });

    it('shows key implications checklist on confirmation', async () => {
      render(
        <EscalationRemedy
          pactId="test-pact-001"
          onSelectRemedy={vi.fn()}
          onCancel={vi.fn()}
        />
      );

      const refundButton = screen.getByText(/Full Refund/).closest('button');
      fireEvent.click(refundButton!);

      const continueButton = screen.getByRole('button', { name: /Continue/i });
      fireEvent.click(continueButton);

      await waitFor(() => {
        expect(screen.getByText(/funds are released back to you/i)).toBeInTheDocument();
      });
    });

    it('provides optional reasoning textarea', async () => {
      render(
        <EscalationRemedy
          pactId="test-pact-001"
          onSelectRemedy={vi.fn()}
          onCancel={vi.fn()}
        />
      );

      const refundButton = screen.getByText(/Full Refund/).closest('button');
      fireEvent.click(refundButton!);

      const continueButton = screen.getByRole('button', { name: /Continue/i });
      fireEvent.click(continueButton);

      await waitFor(() => {
        const textarea = screen.getByPlaceholderText(
          /seller missed deadline|delivery not approved/i
        );
        expect(textarea).toBeInTheDocument();
      });
    });

    it('tracks reasoning character count', async () => {
      render(
        <EscalationRemedy
          pactId="test-pact-001"
          onSelectRemedy={vi.fn()}
          onCancel={vi.fn()}
        />
      );

      const refundButton = screen.getByText(/Full Refund/).closest('button');
      fireEvent.click(refundButton!);

      const continueButton = screen.getByRole('button', { name: /Continue/i });
      fireEvent.click(continueButton);

      await waitFor(() => {
        const textarea = screen.getByPlaceholderText(
          /seller missed deadline|delivery not approved/i
        ) as HTMLTextAreaElement;

        fireEvent.change(textarea, { target: { value: 'Test reason' } });

        expect(screen.getByText(/11 \/ 500 characters/)).toBeInTheDocument();
      });
    });

    it('shows dispute warning when dispute is selected', async () => {
      render(
        <EscalationRemedy
          pactId="test-pact-001"
          onSelectRemedy={vi.fn()}
          onCancel={vi.fn()}
        />
      );

      const disputeButton = screen.getByText(/Third-Party Review/).closest('button');
      fireEvent.click(disputeButton!);

      const continueButton = screen.getByRole('button', { name: /Continue/i });
      fireEvent.click(continueButton);

      await waitFor(() => {
        expect(screen.getByText(/Dispute Takes Time/i)).toBeInTheDocument();
        expect(screen.getByText(/funds remain escrowed/i)).toBeInTheDocument();
      });
    });

    it('no dispute warning when refund is selected', async () => {
      render(
        <EscalationRemedy
          pactId="test-pact-001"
          onSelectRemedy={vi.fn()}
          onCancel={vi.fn()}
        />
      );

      const refundButton = screen.getByText(/Full Refund/).closest('button');
      fireEvent.click(refundButton!);

      const continueButton = screen.getByRole('button', { name: /Continue/i });
      fireEvent.click(continueButton);

      await waitFor(() => {
        expect(screen.queryByText(/Dispute Takes Time/i)).not.toBeInTheDocument();
      });
    });

    it('allows going back to selection screen', async () => {
      render(
        <EscalationRemedy
          pactId="test-pact-001"
          onSelectRemedy={vi.fn()}
          onCancel={vi.fn()}
        />
      );

      const refundButton = screen.getByText(/Full Refund/).closest('button');
      fireEvent.click(refundButton!);

      const continueButton = screen.getByRole('button', { name: /Continue/i });
      fireEvent.click(continueButton);

      await waitFor(() => {
        const backButton = screen.getByRole('button', { name: /Back/i });
        expect(backButton).toBeInTheDocument();

        fireEvent.click(backButton);
      });

      // Should return to selection screen
      await waitFor(() => {
        expect(screen.getByText(/How would you like to proceed/i)).toBeInTheDocument();
      });
    });

    it('calls onSelectRemedy with remedy and reasoning on confirmation', async () => {
      const selectHandler = vi.fn();

      render(
        <EscalationRemedy
          pactId="test-pact-001"
          onSelectRemedy={selectHandler}
          onCancel={vi.fn()}
        />
      );

      const refundButton = screen.getByText(/Full Refund/).closest('button');
      fireEvent.click(refundButton!);

      const continueButton = screen.getByRole('button', { name: /Continue/i });
      fireEvent.click(continueButton);

      await waitFor(() => {
        const textarea = screen.getByPlaceholderText(
          /seller missed deadline|delivery not approved/i
        ) as HTMLTextAreaElement;

        fireEvent.change(textarea, {
          target: { value: 'Seller did not meet delivery deadline' },
        });

        const confirmButton = screen.getByRole('button', {
          name: /Confirm Request Refund/i,
        });
        fireEvent.click(confirmButton);
      });

      await waitFor(() => {
        expect(selectHandler).toHaveBeenCalledWith('refund', 'Seller did not meet delivery deadline');
      });
    });

    it('handles empty reasoning', async () => {
      const selectHandler = vi.fn();

      render(
        <EscalationRemedy
          pactId="test-pact-001"
          onSelectRemedy={selectHandler}
          onCancel={vi.fn()}
        />
      );

      const refundButton = screen.getByText(/Full Refund/).closest('button');
      fireEvent.click(refundButton!);

      const continueButton = screen.getByRole('button', { name: /Continue/i });
      fireEvent.click(continueButton);

      await waitFor(() => {
        const confirmButton = screen.getByRole('button', {
          name: /Confirm Request Refund/i,
        });
        fireEvent.click(confirmButton);
      });

      await waitFor(() => {
        expect(selectHandler).toHaveBeenCalledWith('refund', '');
      });
    });

    it('shows loading state while submitting', async () => {
      const selectHandler = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            setTimeout(resolve, 100);
          })
      );

      render(
        <EscalationRemedy
          pactId="test-pact-001"
          onSelectRemedy={selectHandler}
          onCancel={vi.fn()}
        />
      );

      const refundButton = screen.getByText(/Full Refund/).closest('button');
      fireEvent.click(refundButton!);

      const continueButton = screen.getByRole('button', { name: /Continue/i });
      fireEvent.click(continueButton);

      await waitFor(() => {
        const confirmButton = screen.getByRole('button', {
          name: /Confirm Request Refund/i,
        });
        fireEvent.click(confirmButton);

        expect(screen.getByText(/Submitting/i)).toBeInTheDocument();
      });
    });
  });

  describe('Remedy Data', () => {
    it('provides complete remedy definitions', () => {
      expect(AVAILABLE_REMEDIES.refund).toEqual(
        expect.objectContaining({
          type: 'refund',
          label: 'Request Refund',
          headline: 'Full Refund',
          description: expect.any(String),
          implications: expect.any(Array),
          timeline: expect.any(String),
          recommended: true,
        })
      );

      expect(AVAILABLE_REMEDIES.dispute).toEqual(
        expect.objectContaining({
          type: 'dispute',
          label: 'Escalate to Dispute',
          headline: 'Third-Party Review',
          description: expect.any(String),
          implications: expect.any(Array),
          timeline: expect.any(String),
        })
      );
    });

    it('refund remedy has reasonable implications list', () => {
      expect(AVAILABLE_REMEDIES.refund.implications.length).toBeGreaterThanOrEqual(3);
      expect(AVAILABLE_REMEDIES.refund.implications[0]).toContain('released back');
    });

    it('dispute remedy has reasonable implications list', () => {
      expect(AVAILABLE_REMEDIES.dispute.implications.length).toBeGreaterThanOrEqual(3);
      expect(AVAILABLE_REMEDIES.dispute.implications[0]).toContain('dispute record');
    });
  });
});
