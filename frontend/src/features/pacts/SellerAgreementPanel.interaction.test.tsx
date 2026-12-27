// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SellerAgreementPanel } from './SellerAgreementPanel';
import { createFixtureSellerAgreementTransport } from './sellerAgreementApi';
import { SellerAgreementApiError } from './sellerAgreementTypes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SELLER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const SELLER_ALT = 'GD777777777777777777777777777777777777777777777777777777';
const BUYER = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB43G';
const RESOLVER = 'GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC76D';
const SAMPLE_SECRET = 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const NOW_MS = Date.parse('2026-12-21T12:00:00.000Z');

const mounted: { root: Root; container: HTMLElement }[] = [];

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
  vi.restoreAllMocks();
});

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function setCheckbox(el: HTMLInputElement, checked: boolean) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
  setter?.call(el, checked);
  el.dispatchEvent(new Event('click', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('SellerAgreementPanel interaction journey (#502 / PACT-094)', () => {
  it('blocks disconnected/wrong-network/unauthenticated states safely and connects wallet on request', async () => {
    const onConnectWallet = vi.fn();
    const { transport } = createFixtureSellerAgreementTransport({ now: () => NOW_MS });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    mounted.push({ root, container });

    await act(async () => {
      root.render(
        <SellerAgreementPanel
          walletAddress={null}
          supportedNetwork={true}
          authToken={null}
          transport={transport}
          onConnectWallet={onConnectWallet}
          now={() => NOW_MS}
        />,
      );
    });

    const panel = container.querySelector('[data-testid="seller-agreement-panel"]')!;
    expect(panel.getAttribute('data-status')).toBe('wallet_disconnected');
    expect(
      container.querySelector<HTMLButtonElement>('#seller-save-draft-btn')!.disabled,
    ).toBe(true);

    const connectBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.includes('Connect Wallet'),
    )!;
    act(() => connectBtn.click());
    expect(onConnectWallet).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.render(
        <SellerAgreementPanel
          walletAddress={SELLER}
          supportedNetwork={false}
          authToken="tok"
          transport={transport}
          now={() => NOW_MS}
        />,
      );
    });
    expect(panel.getAttribute('data-status')).toBe('wrong_network');
    expect(
      container.querySelector<HTMLButtonElement>('#seller-save-draft-btn')!.disabled,
    ).toBe(true);
  });

  it('validates fields, previews canonical digest, creates draft, issues share link, copies, and revokes', async () => {
    const diagnostics: unknown[] = [];
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const { transport } = createFixtureSellerAgreementTransport({ now: () => NOW_MS });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    mounted.push({ root, container });

    await act(async () => {
      root.render(
        <SellerAgreementPanel
          walletAddress={SELLER}
          supportedNetwork={true}
          authToken="seller-jwt"
          transport={transport}
          shareOrigin="https://pactum.example"
          onDiagnostic={(evt) => diagnostics.push(evt)}
          now={() => NOW_MS}
        />,
      );
    });

    // Rejects invalid form + secret seed input cleanly without leaking secret
    const titleInput = container.querySelector<HTMLInputElement>('#seller-pact-title')!;
    const descInput = container.querySelector<HTMLTextAreaElement>('#seller-pact-description')!;
    const amountInput = container.querySelector<HTMLInputElement>('#seller-pact-amount')!;
    const buyerInput = container.querySelector<HTMLInputElement>('#seller-pact-intended-buyer')!;
    const resolverInput = container.querySelector<HTMLInputElement>('#seller-pact-resolver')!;

    await act(async () => {
      setInputValue(titleInput, 'Brand system');
      setInputValue(descInput, 'Deliver UI kit and docs');
      setInputValue(amountInput, '0');
      setInputValue(buyerInput, SAMPLE_SECRET);
      setInputValue(resolverInput, RESOLVER);
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('#seller-save-draft-btn')!.click();
    });
    expect(container.textContent).toContain('Amount must be greater than zero');
    expect(container.textContent).toContain('Do not paste a secret seed');
    expect(container.textContent).not.toContain(SAMPLE_SECRET);

    // Fix inputs -> preview canonical terms digest updates
    await act(async () => {
      setInputValue(amountInput, '420.50');
      setInputValue(buyerInput, BUYER);
    });
    await flush();

    const digestText = container.querySelector('[data-testid="terms-preview-digest"]')?.textContent ?? '';
    expect(digestText).toMatch(/^[0-9a-f]{64}$/);

    // Submit opens canonical intent confirmation dialog
    await act(async () => {
      container.querySelector<HTMLButtonElement>('#seller-save-draft-btn')!.click();
    });
    await flush();

    const modal = container.querySelector('[data-testid="seller-intent-dialog"]');
    expect(modal).not.toBeNull();
    const confirmBtn = container.querySelector<HTMLButtonElement>('#seller-confirm-intent-btn')!;
    expect(confirmBtn.disabled).toBe(true);

    const consentCheckbox = modal!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => setCheckbox(consentCheckbox, true));
    expect(confirmBtn.disabled).toBe(false);

    await act(async () => confirmBtn.click());
    await flush();

    expect(container.querySelector('[data-testid="seller-agreement-panel"]')!.getAttribute('data-status')).toBe('ready');
    expect(container.textContent).toContain('Agreement draft created (v1)');

    // Create revocable share link (also requires canonical intent modal confirmation)
    await act(async () => {
      container.querySelector<HTMLButtonElement>('#seller-issue-link-btn')!.click();
    });
    await flush();

    const shareModal = container.querySelector('[data-testid="seller-intent-dialog"]')!;
    await act(async () => setCheckbox(shareModal.querySelector('input[type="checkbox"]')!, true));
    await act(async () => {
      container.querySelector<HTMLButtonElement>('#seller-confirm-intent-btn')!.click();
    });
    await flush();

    const shareUrlEl = container.querySelector('[data-testid="issued-share-url"]')!;
    expect(shareUrlEl.textContent).toContain('https://pactum.example/pay/pact-fixture-');
    expect(shareUrlEl.textContent).toContain('#terms=');
    expect(shareUrlEl.textContent).toContain('&invite=');

    await act(async () => {
      container.querySelector<HTMLButtonElement>('#seller-copy-link-btn')!.click();
    });
    await flush();
    expect(writeText).toHaveBeenCalledWith(shareUrlEl.textContent);

    // Revoke link cleanly
    const revokeBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Revoke link',
    )!;
    await act(async () => revokeBtn.click());
    await flush();

    const revokeModal = container.querySelector('[data-testid="seller-intent-dialog"]')!;
    await act(async () => setCheckbox(revokeModal.querySelector('input[type="checkbox"]')!, true));
    await act(async () => {
      container.querySelector<HTMLButtonElement>('#seller-confirm-intent-btn')!.click();
    });
    await flush();

    expect(container.textContent).toContain('Revoked share link');
    expect(container.textContent).toContain('revoked');
    expect(diagnostics.length).toBeGreaterThanOrEqual(3);
  });

  it('recovers from transient rejection via Retry and handles STALE_VERSION + account change safely', async () => {
    const handle = createFixtureSellerAgreementTransport({
      now: () => NOW_MS,
      failNextWith: [
        new SellerAgreementApiError('UNAVAILABLE', 'Temporary service outage', {
          status: 503,
          retryable: true,
        }),
      ],
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    mounted.push({ root, container });

    await act(async () => {
      root.render(
        <SellerAgreementPanel
          walletAddress={SELLER}
          supportedNetwork={true}
          authToken="seller-jwt"
          sessionEpoch={1}
          transport={handle.transport}
          now={() => NOW_MS}
        />,
      );
    });

    await act(async () => {
      setInputValue(container.querySelector('#seller-pact-title')!, 'Contract deliverable');
      setInputValue(container.querySelector('#seller-pact-description')!, 'Deliver signed artifact');
      setInputValue(container.querySelector('#seller-pact-amount')!, '100');
    });
    await flush();

    // First submit triggers 503 rejection
    await act(async () => container.querySelector<HTMLButtonElement>('#seller-save-draft-btn')!.click());
    await flush();
    await act(async () =>
      setCheckbox(container.querySelector('[data-testid="seller-intent-dialog"] input[type="checkbox"]')!, true),
    );
    await act(async () => container.querySelector<HTMLButtonElement>('#seller-confirm-intent-btn')!.click());
    await flush();

    expect(container.querySelector('[data-testid="seller-error-banner"]')).not.toBeNull();
    const retryBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Retry')!;
    await act(async () => retryBtn.click());
    await flush();
    expect(container.textContent).toContain('Agreement draft created (v1)');

    // External bump causes STALE_VERSION on next edit
    await handle.simulateExternalDraftBump('Remote v2 title');
    await act(async () => {
      setInputValue(container.querySelector('#seller-pact-title')!, 'My local v2 edit');
    });
    await flush();

    await act(async () => container.querySelector<HTMLButtonElement>('#seller-save-draft-btn')!.click());
    await flush();
    await act(async () =>
      setCheckbox(container.querySelector('[data-testid="seller-intent-dialog"] input[type="checkbox"]')!, true),
    );
    await act(async () => container.querySelector<HTMLButtonElement>('#seller-confirm-intent-btn')!.click());
    await flush();

    expect(container.querySelector('[data-testid="seller-stale-banner"]')).not.toBeNull();

    const refreshKeepBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Refresh & keep my edits'),
    )!;
    await act(async () => refreshKeepBtn.click());
    await flush();
    expect(container.querySelector<HTMLInputElement>('#seller-pact-title')!.value).toBe('My local v2 edit');
    expect(container.textContent).toContain('v2');

    // Account switch fails closed and clears sensitive seller draft view
    await act(async () => {
      root.render(
        <SellerAgreementPanel
          walletAddress={SELLER_ALT}
          supportedNetwork={true}
          authToken="alt-jwt"
          sessionEpoch={2}
          transport={handle.transport}
          now={() => NOW_MS}
        />,
      );
    });
    await flush();
    expect(
      container.querySelector('[data-testid="seller-agreement-panel"]')!.getAttribute('data-status'),
    ).toBe('account_changed');
  });
});
