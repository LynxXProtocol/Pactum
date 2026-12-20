// @vitest-environment jsdom
/**
 * PACT-111 / #453: a dispute or resolution whose outcome is unknown must not
 * be offered again until its status is checked.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DisputeRefundJourneyPanel } from './DisputeRefundJourneyPanel';
import { tagMoneyActionError } from './moneyAction';

const BUYER = 'GBUYER7FIXTURE2345678901234567890123456789012345678901';
const HASH = 'a'.repeat(64);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function mount(props: Partial<Parameters<typeof DisputeRefundJourneyPanel>[0]> = {}) {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  return render(
    <DisputeRefundJourneyPanel commitmentId={7} buyer={BUYER} viewerAddress={BUYER} {...props} />,
  );
}

async function raiseDispute() {
  fireEvent.change(screen.getByPlaceholderText(/Describe the discrepancy/), {
    target: { value: 'Not delivered' },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /dispute/i }));
  });
}

function disputeButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: /dispute/i }) as HTMLButtonElement;
}

describe('DisputeRefundJourneyPanel retry boundaries', () => {
  it('does not call an unconfirmed dispute retryable and blocks a second submission', async () => {
    const onRaiseDispute = vi.fn(async () => {
      throw new Error(`Transaction confirmation timed out. Hash: ${HASH}`);
    });
    mount({ onRaiseDispute });
    await raiseDispute();

    expect(screen.queryByText(/retryable/i)).toBeNull();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Transaction status unknown');
    expect(alert.textContent).toContain(HASH);
    expect(alert.textContent).toMatch(/PCT-[0-9A-Z]{4}-[0-9A-Z]{4}/);
    expect(disputeButton().disabled).toBe(true);

    await act(async () => {
      fireEvent.click(disputeButton());
    });
    expect(onRaiseDispute).toHaveBeenCalledTimes(1);
  });

  it('settles a confirmed dispute by hash without sending it again', async () => {
    const onRaiseDispute = vi.fn(async () => {
      throw new Error(`Transaction confirmation timed out. Hash: ${HASH}`);
    });
    const lookupTransaction = vi.fn(async () => ({ status: 'SUCCESS' }));
    mount({ onRaiseDispute, lookupTransaction });
    await raiseDispute();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Check transaction status' }));
    });
    expect(lookupTransaction).toHaveBeenCalledWith(HASH);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('went through');
    expect(onRaiseDispute).toHaveBeenCalledTimes(1);
    expect(disputeButton().disabled).toBe(false);
  });

  it('keeps the lock while the transaction is still pending', async () => {
    const onRaiseDispute = vi.fn(async () => {
      throw new Error(`Transaction confirmation timed out. Hash: ${HASH}`);
    });
    const lookupTransaction = vi.fn(async () => ({ status: 'NOT_FOUND' }));
    mount({ onRaiseDispute, lookupTransaction });
    await raiseDispute();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Check transaction status' }));
    });
    expect(screen.getByRole('alert').textContent).toContain('Not confirmed yet');
    expect(disputeButton().disabled).toBe(true);
  });

  it('asks the user to check the agreement when the node no longer holds that history', async () => {
    const onRaiseDispute = vi.fn(async () => {
      throw tagMoneyActionError(new Error('Transaction confirmation timed out.'), {
        stage: 'confirm',
        txHash: HASH,
        validUntil: 1_000,
      });
    });
    const lookupTransaction = vi.fn(async () => ({
      status: 'NOT_FOUND',
      latestLedgerCloseTime: 9_999_999_999,
      oldestLedgerCloseTime: 9_999_999_000,
    }));
    mount({ onRaiseDispute, lookupTransaction });
    await raiseDispute();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Check transaction status' }));
    });
    expect(disputeButton().disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Check transaction status' })).toBeNull();
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'I checked: it is not on the agreement' }),
      );
    });
    expect(disputeButton().disabled).toBe(false);
  });

  it('offers trying again when the wallet declined, since nothing was sent', async () => {
    const onRaiseDispute = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('User declined access'))
      .mockResolvedValueOnce(undefined);
    mount({ onRaiseDispute });
    await raiseDispute();

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Signature cancelled');
    expect(disputeButton().disabled).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    expect(onRaiseDispute).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Dispute submitted for Pact #7.')).toBeTruthy();
  });

  it('never shows the raw error text, which may hold private details', async () => {
    const onRaiseDispute = vi.fn(async () => {
      throw new Error('User declined: secret terms "pay 900 XLM for project falcon"');
    });
    mount({ onRaiseDispute });
    await raiseDispute();
    expect(document.body.textContent).not.toContain('project falcon');
  });
});
