// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useMobileWalletReturn } from './useMobileTouchSupport';
import { BuyerFundingJourney } from './buyerFunding/BuyerFundingJourney';
import {
  FIXTURE_BUYER,
  FIXTURE_NOW_MS,
  FIXTURE_PACT_ID,
  FIXTURE_TERMS_DIGEST,
  createFixtureBuyerFundingGateway,
} from './buyerFunding/fixtureGateway';
import SellerDeliveryPanel from './SellerDeliveryPanel';
import { createFixtureSubmission, createFixtureTransport, FIXTURE_SELLER } from './fixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: { root: Root; container: HTMLElement }[] = [];

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
  vi.restoreAllMocks();
});

async function mount(node: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  await act(async () => {
    root.render(node);
    await Promise.resolve();
  });
  return { root, container };
}

async function waitFor(check: () => void, timeoutMs = 1500) {
  const started = Date.now();
  for (;;) {
    try {
      check();
      return;
    } catch (err) {
      if (Date.now() - started > timeoutMs) throw err;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
  }
}

function findButton(container: HTMLElement, label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find(
    (btn) => btn.textContent?.trim() === label,
  );
  if (!found) throw new Error(`Button not found: ${label}`);
  return found;
}

describe('Mobile and touch interactions (PACT-107 / #449)', () => {
  it('reconciles pending funding state automatically when returning from a mobile wallet app', async () => {
    const base = createFixtureBuyerFundingGateway({ scenario: 'ambiguous_submission' });
    const getFundingStatusSpy = vi.fn(base.getFundingStatus.bind(base));
    const gateway = { ...base, getFundingStatus: getFundingStatusSpy };

    const { container } = await mount(
      <BuyerFundingJourney
        link={{ pactId: FIXTURE_PACT_ID, pinnedTermsDigest: FIXTURE_TERMS_DIGEST }}
        walletAddress={FIXTURE_BUYER}
        walletNetwork="testnet"
        gateway={gateway}
        now={() => FIXTURE_NOW_MS}
        statusPollMs={60_000}
      />,
    );

    await waitFor(() => {
      expect(container.querySelector('[data-status]')?.getAttribute('data-status')).toBe(
        'review_terms',
      );
    });

    // Accept terms
    await act(async () => {
      findButton(container, 'Review and accept terms').click();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    });
    await act(async () => {
      container.querySelector<HTMLInputElement>('[role="dialog"] input[type="checkbox"]')!.click();
      await Promise.resolve();
    });
    await act(async () => {
      findButton(container, 'Sign and accept').click();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(container.querySelector('[data-status]')?.getAttribute('data-status')).toBe(
        'ready_to_fund',
      );
    });

    // Fund escrow -> ambiguous_submission puts journey in funding_unknown
    await act(async () => {
      findButton(container, 'Review payment').click();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    });
    await act(async () => {
      container.querySelector<HTMLInputElement>('[role="dialog"] input[type="checkbox"]')!.click();
      await Promise.resolve();
    });
    await act(async () => {
      findButton(container, 'Sign and pay').click();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(container.querySelector('[data-status]')?.getAttribute('data-status')).toBe(
        'funding_unknown',
      );
    });

    const callsBeforeReturn = getFundingStatusSpy.mock.calls.length;

    // Simulate returning from mobile wallet app via visibilitychange
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(getFundingStatusSpy.mock.calls.length).toBeGreaterThan(callsBeforeReturn);
    });
  });

  it('keeps BuyerFundingJourney confirmation controls in a sticky footer and adapts to open mobile keyboard', async () => {
    const gateway = createFixtureBuyerFundingGateway({ scenario: 'happy' });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: {
        height: 510,
        offsetTop: 0,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    const { container } = await mount(
      <BuyerFundingJourney
        link={{ pactId: FIXTURE_PACT_ID, pinnedTermsDigest: FIXTURE_TERMS_DIGEST }}
        walletAddress={FIXTURE_BUYER}
        walletNetwork="testnet"
        gateway={gateway}
        now={() => FIXTURE_NOW_MS}
      />,
    );

    await waitFor(() => {
      expect(container.querySelector('[data-status]')?.getAttribute('data-status')).toBe(
        'review_terms',
      );
    });

    await act(async () => {
      findButton(container, 'Review and accept terms').click();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    });

    const backdrop = container.querySelector<HTMLElement>('.bfj-backdrop');
    expect(backdrop?.getAttribute('data-keyboard-open')).toBe('true');
    expect(container.querySelector('.bfj-dialog-body')).not.toBeNull();
    const footer = container.querySelector('.bfj-dialog-footer');
    expect(footer).not.toBeNull();
    expect(footer?.textContent).toContain('Sign and accept');
    expect(footer?.textContent).toContain('Cancel');
  });

  it('resets file input value on mobile so re-selecting the same file after an error works and keeps 44px touch targets', async () => {
    const transport = createFixtureTransport(createFixtureSubmission());
    const { container } = await mount(
      <SellerDeliveryPanel
        pactId={FIXTURE_PACT_ID}
        sellerAddress={FIXTURE_SELLER}
        transport={transport}
      />,
    );

    await waitFor(() => {
      expect(container.querySelector('#delivery-evidence-file')).not.toBeNull();
    });

    const input = container.querySelector<HTMLInputElement>('#delivery-evidence-file')!;
    expect(input.style.minHeight).toBe('44px');
    expect(findButton(container, 'Upload revision draft').style.minHeight).toBe('44px');

    const badFile = new File(['x'], 'malware.exe', { type: 'application/x-msdownload' });
    Object.defineProperty(input, 'files', { configurable: true, value: [badFile] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
    });
    expect(input.value).toBe('');
    expect(container.querySelector('[role="alert"]')).not.toBeNull();

    // Selecting a valid file next succeeds cleanly
    const goodFile = new File(['hello'], 'proof.pdf', { type: 'application/pdf' });
    Object.defineProperty(input, 'files', { configurable: true, value: [goodFile] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
    });
    expect(input.value).toBe('');
    expect(container.textContent).toContain('proof.pdf');
  });

  it('refreshes server-side pending payments when no local outstandingFunding key exists and reports failed reconciliation', async () => {
    const base = createFixtureBuyerFundingGateway({ scenario: 'happy' });
    const fetchOfferSpy = vi.fn(async (pactId: string, signal?: AbortSignal) => {
      const raw = (await base.fetchOffer(pactId, signal)) as Record<string, unknown> | null;
      if (!raw) return null;
      return {
        ...raw,
        buyerAccepted: true,
        fundingState: 'funding_pending',
      };
    });
    const getFundingStatusSpy = vi.fn(base.getFundingStatus.bind(base));
    const gateway = {
      ...base,
      fetchOffer: fetchOfferSpy,
      getFundingStatus: getFundingStatusSpy,
    };

    const { container } = await mount(
      <BuyerFundingJourney
        link={{ pactId: FIXTURE_PACT_ID, pinnedTermsDigest: FIXTURE_TERMS_DIGEST }}
        walletAddress={FIXTURE_BUYER}
        walletNetwork="testnet"
        gateway={gateway}
        now={() => FIXTURE_NOW_MS}
        statusPollMs={60_000}
      />,
    );

    await waitFor(() => {
      expect(container.querySelector('[data-status]')?.getAttribute('data-status')).toBe(
        'funding_submitted',
      );
    });

    const fetchesBefore = fetchOfferSpy.mock.calls.length;
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });

    // First return succeeds via fetchOffer (not getFundingStatus, since there is no local key)
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(fetchOfferSpy.mock.calls.length).toBeGreaterThan(fetchesBefore);
    });
    expect(getFundingStatusSpy).not.toHaveBeenCalled();

    // Return detection remains armed while funding_submitted stays pending; a subsequent
    // failed refresh surfaces the explicit wallet-return failure banner rather than 'synced'.
    fetchOfferSpy.mockRejectedValueOnce(new Error('network down'));
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(container.textContent).toContain(
        'Could not verify status after returning from your wallet',
      );
    });
  });

  it('ignores a late reconcile result if a newer wallet handoff starts before the previous reconcile resolves', async () => {
    let resolveFirst: ((ok: boolean) => void) | null = null;
    const onReturnReconcile = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveFirst = resolve;
        }),
    );

    function Harness() {
      const [action, setAction] = useState<string | null>('funding_submitted');
      const { walletReturn } = useMobileWalletReturn({
        activePendingAction: action,
        walletConnected: true,
        onReturnReconcile,
        now: () => FIXTURE_NOW_MS,
      });
      return (
        <div>
          <span data-testid="wr-status">{walletReturn.status}</span>
          <span data-testid="wr-action">{walletReturn.pendingAction ?? ''}</span>
          <button type="button" onClick={() => setAction('funding_unknown')}>
            Start newer handoff
          </button>
        </div>
      );
    }

    const { container } = await mount(<Harness />);
    expect(container.querySelector('[data-testid="wr-status"]')?.textContent).toBe(
      'awaiting_return',
    );

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="wr-status"]')?.textContent).toBe(
      'returned_reconciling',
    );

    // Newer handoff starts before first reconcile resolves
    await act(async () => {
      findButton(container, 'Start newer handoff').click();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="wr-status"]')?.textContent).toBe(
      'awaiting_return',
    );
    expect(container.querySelector('[data-testid="wr-action"]')?.textContent).toBe(
      'funding_unknown',
    );

    // Late resolution of the first reconcile must NOT overwrite the newer handoff
    await act(async () => {
      resolveFirst?.(true);
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="wr-status"]')?.textContent).toBe(
      'awaiting_return',
    );
    expect(container.querySelector('[data-testid="wr-action"]')?.textContent).toBe(
      'funding_unknown',
    );
  });
});
