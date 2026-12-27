// @vitest-environment jsdom
/**
 * PACT-111 / #453: a dispute or resolution whose outcome is unknown must not
 * be offered again until its status is checked.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DisputeRefundJourneyPanel } from './DisputeRefundJourneyPanel';
import { tagMoneyActionError } from './moneyAction';
import {
  recordMoneyActionSubmission,
  reloadMoneyActionStore,
  resetMoneyActionStore,
} from './moneyActionStore';
import { UnsettledMoneyActions } from './components/UnsettledMoneyActions';
import { useMoneyAction } from './useMoneyAction';

const BUYER = 'GBUYER7FIXTURE2345678901234567890123456789012345678901';
const HASH = 'a'.repeat(64);

afterEach(() => {
  cleanup();
  resetMoneyActionStore();
  vi.restoreAllMocks();
});

/** Fails like a confirmation timeout: sent, outcome unknown, expiry known. */
function timedOut(): never {
  throw tagMoneyActionError(new Error('Transaction confirmation timed out.'), {
    stage: 'confirm',
    txHash: HASH,
    validUntil: 1_000,
    submittedLedger: 500,
  });
}

/** Stands in for the app's own on-chain form, which shares the lock. */
function AppActionProbe() {
  const action = useMoneyAction({ operation: 'Attest', scope: 'app:on-chain' });
  return (
    <button type="button" disabled={!action.canSubmit}>
      App action
    </button>
  );
}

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

  it('locks money actions elsewhere in the app while a panel outcome is unknown', async () => {
    render(<AppActionProbe />);
    mount({ onRaiseDispute: vi.fn(async () => timedOut()) });
    await raiseDispute();
    expect((screen.getByRole('button', { name: 'App action' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('keeps an unknown outcome locked after leaving the panel and coming back', async () => {
    const onRaiseDispute = vi.fn(async () => timedOut());
    const first = mount({ onRaiseDispute });
    await raiseDispute();
    first.unmount();

    // Elsewhere in the app the action is still shown and still locks.
    const lookupTransaction = vi.fn(async () => ({ status: 'NOT_FOUND' }));
    const banner = render(<UnsettledMoneyActions lookupTransaction={lookupTransaction} />);
    expect(screen.getByText(/is not settled yet/).textContent).toContain('Raise dispute');
    banner.unmount();

    // A reload of the same tab restores it from session storage.
    reloadMoneyActionStore();
    mount({ onRaiseDispute });
    expect(screen.getByRole('alert').textContent).toContain('Transaction status unknown');
    expect(disputeButton().disabled).toBe(true);
    expect(onRaiseDispute).toHaveBeenCalledTimes(1);
  });

  it('lets the user check an unknown outcome from outside its panel', async () => {
    const first = mount({ onRaiseDispute: vi.fn(async () => timedOut()) });
    await raiseDispute();
    first.unmount();
    render(<UnsettledMoneyActions lookupTransaction={async () => ({ status: 'SUCCESS' })} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Check transaction status' }));
    });
    expect(screen.getByRole('status').textContent).toContain('went through');
  });

  it('shows the submitted allocation when a status check confirms a resolution', async () => {
    const onResolveDispute = vi.fn(async () => timedOut());
    mount({
      onResolveDispute,
      lookupTransaction: async () => ({ status: 'SUCCESS' }),
      readCommitmentStatus: async () => 'Fulfilled',
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Execute Split / Fulfilled' }));
    });
    expect(screen.getByRole('alert').textContent).toContain('Transaction status unknown');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Check transaction status' }));
    });
    expect((await screen.findByText(/Final outcome/)).textContent).toContain('Fulfilled');
    expect(screen.getByText(/Requested split:/).textContent).toContain('paid');
    expect(screen.queryByRole('button', { name: 'Execute Split / Fulfilled' })).toBeNull();

    // Dismissing the confirmation keeps the result, and nothing is resent.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    });
    expect(screen.getByText(/Requested split:/).textContent).toContain('paid');
    expect(onResolveDispute).toHaveBeenCalledTimes(1);
  });

  it('reports an applied resolution as a recorded vote until the agreement leaves Disputed', async () => {
    let status = 'Disputed';
    const onResolveDispute = vi.fn(async () => timedOut());
    mount({
      onResolveDispute,
      lookupTransaction: async () => ({ status: 'SUCCESS' }),
      readCommitmentStatus: async () => status,
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Execute Split / Fulfilled' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Check transaction status' }));
    });
    expect((await screen.findByText(/not final yet/)).textContent).toBeTruthy();
    expect(screen.queryByText(/Final outcome/)).toBeNull();
    // The resolver controls stay, so the result is not reported as settled.
    expect(screen.getByRole('button', { name: 'Execute Split / Fulfilled' })).toBeTruthy();

    status = 'Fulfilled';
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Check agreement status' }));
    });
    expect(screen.getByText(/Requested split:/).textContent).toContain('paid');
    expect(screen.getByText(/split requested here/)).toBeTruthy();
    expect(onResolveDispute).toHaveBeenCalledTimes(1);
  });

  it('never reports a directly applied resolution as final without the agreement status', async () => {
    mount({ onResolveDispute: vi.fn(async () => {}) });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Execute Split / Fulfilled' }));
    });
    expect(screen.getByText(/not final yet/)).toBeTruthy();
    expect(screen.queryByText(/Final outcome/)).toBeNull();
  });

  it('shows an unknown outcome at the top of the app while its panel is hidden', async () => {
    const view = mount({ onRaiseDispute: vi.fn(async () => timedOut()) });
    await raiseDispute();
    // The user moves to another page; the panel stays mounted but hidden.
    view.rerender(
      <DisputeRefundJourneyPanel
        commitmentId={7}
        buyer={BUYER}
        viewerAddress={BUYER}
        visible={false}
        onRaiseDispute={vi.fn()}
      />,
    );
    render(<UnsettledMoneyActions />);
    expect(screen.getByText(/is not settled yet/).textContent).toContain('Raise dispute');
  });

  it('keeps an action that was being sent locked after a reload', async () => {
    // The send never settles before the page goes away.
    const onRaiseDispute = vi.fn(() => new Promise<void>(() => {}));
    const first = mount({ onRaiseDispute });
    await raiseDispute();
    first.unmount();

    reloadMoneyActionStore();
    mount({ onRaiseDispute });
    expect(screen.getByRole('alert').textContent).toContain('reloaded or closed');
    expect(disputeButton().disabled).toBe(true);

    // With no hash to look up, the user confirms by checking the agreement.
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'I checked: it is not on the agreement' }),
      );
    });
    expect(disputeButton().disabled).toBe(false);
    expect(onRaiseDispute).toHaveBeenCalledTimes(1);
  });

  it('still loads when session storage cannot be read', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    expect(() => reloadMoneyActionStore()).not.toThrow();
  });

  it('shows the outcome the agreement reached, not the vote this resolver requested', async () => {
    // This resolver asked to pay the seller; the committee decided Breached.
    mount({
      onResolveDispute: vi.fn(async () => {}),
      readCommitmentStatus: async () => 'Breached',
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Execute Split / Fulfilled' }));
    });
    expect(screen.getByText(/Final outcome/).textContent).toContain('Breached');
    expect(screen.getByText(/Requested split:/).textContent).toContain('paid');
    expect(screen.getByText('Refunded to Buyer')).toBeTruthy();
    expect(screen.queryByText('Released to Seller')).toBeNull();
  });

  it('stops waiting for a status read that hangs, and frees the resolver controls', async () => {
    mount({
      onResolveDispute: vi.fn(async () => {}),
      readCommitmentStatus: () => new Promise<string>(() => {}),
      statusReadTimeoutMs: 20,
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Execute Split / Fulfilled' }));
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    expect(screen.getByText(/not final yet/)).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Execute Split / Fulfilled' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  it('looks a reloaded action up by the hash saved before it was sent', async () => {
    const onRaiseDispute = vi.fn(() => {
      // The helper records the signed transaction just before sending it.
      recordMoneyActionSubmission({ txHash: HASH, validUntil: 1_000, submittedLedger: 500 });
      return new Promise<void>(() => {});
    });
    const first = mount({ onRaiseDispute });
    await raiseDispute();
    first.unmount();

    reloadMoneyActionStore();
    const lookupTransaction = vi.fn(async () => ({ status: 'SUCCESS' }));
    mount({ onRaiseDispute, lookupTransaction });
    expect(screen.getByRole('alert').textContent).toContain(HASH);
    expect(
      screen.queryByRole('button', { name: 'I checked: it is not on the agreement' }),
    ).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Check transaction status' }));
    });
    expect(lookupTransaction).toHaveBeenCalledWith(HASH);
    expect(screen.getByRole('status').textContent).toContain('went through');
    expect(onRaiseDispute).toHaveBeenCalledTimes(1);
  });
});
