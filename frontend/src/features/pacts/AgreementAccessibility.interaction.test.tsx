// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DisputeRefundJourneyPanel } from './DisputeRefundJourneyPanel';
import SellerDeliveryPanel from './SellerDeliveryPanel';
import { createFixtureSubmission, createFixtureTransport, FIXTURE_PACT_ID, FIXTURE_SELLER } from './fixtures';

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

describe('Agreement-page accessibility (PACT-108 / #450)', () => {
  it('exposes non-color money state badge, explicit form labels, and jump-to-field error summary in DisputeRefundJourneyPanel', async () => {
    const onRaiseDispute = vi.fn().mockResolvedValue(undefined);
    const { container } = await mount(
      <DisputeRefundJourneyPanel
        commitmentId={42}
        buyer="GBUYER1234567890"
        seller="GSELLER1234567890"
        resolverAddress="GRESOLVER1234567890"
        viewerAddress="GBUYER1234567890"
        commitmentStatus="Funded"
        totalAmountStroops="10000000"
        onRaiseDispute={onRaiseDispute}
      />,
    );

    // Non-color money state badge with symbol, text label, and descriptive aria-label
    const badge = container.querySelector('[data-money-state="funded_in_escrow"]');
    expect(badge).not.toBeNull();
    expect(badge?.querySelector('[data-testid="money-state-symbol"]')?.textContent).toBe('●');
    expect(badge?.textContent).toContain('Funded in Escrow');
    expect(badge?.getAttribute('aria-label')).toContain('Money state: Funded in Escrow');

    // Every input/textarea has a programmatically associated <label for="...">
    const reasonTextarea = container.querySelector<HTMLTextAreaElement>('textarea')!;
    expect(reasonTextarea.id).toBeTruthy();
    expect(container.querySelector(`label[for="${reasonTextarea.id}"]`)?.textContent).toContain(
      'Dispute reason',
    );

    const inputs = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="text"]'));
    expect(inputs).toHaveLength(2);
    for (const input of inputs) {
      expect(input.id).toBeTruthy();
      expect(container.querySelector(`label[for="${input.id}"]`)).not.toBeNull();
    }

    // Submitting an empty dispute reason focuses the accessible error summary and sets aria-invalid
    await act(async () => {
      findButton(container, 'Submit Dispute').click();
      await Promise.resolve();
    });

    const summary = container.querySelector<HTMLElement>('[data-testid="agreement-error-summary"]');
    expect(summary).not.toBeNull();
    expect(summary?.getAttribute('role')).toBe('alert');
    expect(document.activeElement).toBe(summary);
    expect(reasonTextarea.getAttribute('aria-invalid')).toBe('true');

    // Clicking the error summary jump button moves focus directly to the dispute reason field
    const jumpButton = summary!.querySelector<HTMLButtonElement>('button')!;
    await act(async () => {
      jumpButton.click();
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(reasonTextarea);
  });

  it('moves focus into SellerDeliveryPanel confirmation dialog, closes on Escape, and restores focus to opener', async () => {
    const submission = createFixtureSubmission();
    const transport = createFixtureTransport(submission);

    const { container } = await mount(
      <SellerDeliveryPanel
        pactId={FIXTURE_PACT_ID}
        sellerAddress={FIXTURE_SELLER}
        transport={transport}
      />,
    );

    await waitFor(() => {
      expect(findButton(container, 'Review and confirm submission')).toBeTruthy();
    });

    const opener = findButton(container, 'Review and confirm submission');
    opener.focus();
    expect(document.activeElement).toBe(opener);

    await act(async () => {
      opener.click();
      await Promise.resolve();
    });

    const dialog = container.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const heading = container.querySelector<HTMLElement>('#delivery-confirm-title');
    expect(document.activeElement).toBe(heading);

    // Pressing Escape dismisses the modal and restores focus back to the opener button
    await act(async () => {
      dialog!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await Promise.resolve();
    });

    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});
