// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BuyerFundingJourney } from './BuyerFundingJourney';
import {
  FIXTURE_BUYER,
  FIXTURE_NOW_MS,
  FIXTURE_OTHER_ACCOUNT,
  FIXTURE_PACT_ID,
  FIXTURE_RESOLVER,
  FIXTURE_TERMS_DIGEST,
  FIXTURE_TERMS_DIGEST_V2,
  createFixtureBuyerFundingGateway,
  type FixtureScenario,
} from './fixtureGateway';
import type { BuyerFundingGateway, FundingNetwork } from './types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: { root: Root; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
  vi.restoreAllMocks();
});

interface Props {
  gateway: BuyerFundingGateway;
  walletAddress?: string | null;
  walletNetwork?: FundingNetwork | null;
  pinned?: string;
  onConnectWallet?: () => void;
}

function element({
  gateway,
  walletAddress = FIXTURE_BUYER,
  walletNetwork = 'testnet',
  pinned = FIXTURE_TERMS_DIGEST,
  onConnectWallet,
}: Props) {
  return (
    <BuyerFundingJourney
      link={{ pactId: FIXTURE_PACT_ID, pinnedTermsDigest: pinned }}
      walletAddress={walletAddress}
      walletNetwork={walletNetwork}
      gateway={gateway}
      now={() => FIXTURE_NOW_MS}
      statusPollMs={5}
      onConnectWallet={onConnectWallet}
    />
  );
}

async function render(props: Props) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  await act(async () => root.render(element(props)));
  const rerender = (next: Props) => act(async () => root.render(element(next)));
  return { container, rerender };
}

function journey(container: HTMLElement) {
  return container.querySelector<HTMLElement>('[data-status]')!;
}

async function until(container: HTMLElement, predicate: () => boolean, label: string) {
  for (let i = 0; i < 200; i += 1) {
    if (predicate()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  throw new Error(`timed out waiting for ${label}; status=${journey(container).dataset.status}`);
}

const statusIs = (container: HTMLElement, status: string) =>
  until(container, () => journey(container).dataset.status === status, status);

function button(container: HTMLElement, name: string | RegExp): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find((b) =>
    typeof name === 'string' ? b.textContent?.trim() === name : name.test(b.textContent ?? ''),
  );
  if (!found) throw new Error(`no button ${String(name)}`);
  return found;
}

async function click(target: HTMLElement) {
  await act(async () => {
    target.click();
  });
}

async function openReview(
  container: HTMLElement,
  name: 'Review and accept terms' | 'Review payment',
) {
  await click(button(container, name));
  await until(
    container,
    () => container.querySelector('[role="dialog"]') !== null,
    `${name} dialog`,
  );
}

async function consentAndSign(container: HTMLElement, label: 'Sign and accept' | 'Sign and pay') {
  const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog.getAttribute('aria-modal')).toBe('true');
  expect(button(container, label).disabled).toBe(true); // consent is explicit
  await click(dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
  expect(button(container, label).disabled).toBe(false);
  await click(button(container, label));
}

async function fundFromScratch(container: HTMLElement) {
  await statusIs(container, 'review_terms');
  await openReview(container, 'Review and accept terms');
  await consentAndSign(container, 'Sign and accept');
  await statusIs(container, 'ready_to_fund');
  await openReview(container, 'Review payment');
  await consentAndSign(container, 'Sign and pay');
}

const gw = (scenario: FixtureScenario = 'happy', confirmationPolls?: number) =>
  createFixtureBuyerFundingGateway({ scenario, now: () => FIXTURE_NOW_MS, confirmationPolls });

describe('BuyerFundingJourney', () => {
  it('shows immutable terms, exact amounts, resolver and cancellation policy before any consent control', async () => {
    const onConnectWallet = vi.fn();
    const { container } = await render({
      gateway: gw(),
      walletAddress: null,
      walletNetwork: null,
      onConnectWallet,
    });
    await statusIs(container, 'wallet_disconnected');
    const text = container.textContent!;
    expect(text).toContain('Brand identity package');
    expect(text).toContain(FIXTURE_TERMS_DIGEST);
    expect(text).toContain('Matches your link');
    expect(text).toContain('250 XLM'); // escrow deposit
    expect(text).toContain('1.25 XLM'); // protocol fee
    expect(text).toContain('251.25 XLM'); // total debit
    expect(text).toContain('up to 0.01 XLM'); // network fee cap
    expect(text).toContain(FIXTURE_RESOLVER);
    expect(text).toMatch(/cancelled only if both you and the seller agree/);
    expect(text).toMatch(/payment is never released automatically/);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
    await click(button(container, 'Connect wallet'));
    expect(onConnectWallet).toHaveBeenCalledOnce();
  });

  it('accepts, funds, shows "submitted — not funded yet", then confirms exactly once', async () => {
    const gateway = gw('slow_confirmation', 3);
    const { container } = await render({ gateway });
    await fundFromScratch(container);
    await statusIs(container, 'funding_submitted');
    expect(container.textContent).toMatch(/it is not funded yet/);
    expect(container.textContent).not.toMatch(/Escrow funded/);
    await statusIs(container, 'funded');
    expect(container.textContent).toMatch(/Escrow funded/);
    expect(gateway.depositCount()).toBe(1);
    expect(container.querySelector('[aria-current="step"]')?.textContent).toMatch(
      /Deposit confirmed/,
    );
  });

  it('wallet rejection returns to review with nothing moved, then succeeds on retry', async () => {
    const gateway = gw('wallet_rejects');
    const { container } = await render({ gateway });
    await statusIs(container, 'review_terms');
    await openReview(container, 'Review and accept terms');
    await consentAndSign(container, 'Sign and accept');
    await statusIs(container, 'review_terms');
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/Nothing was accepted/);
    await openReview(container, 'Review and accept terms');
    await consentAndSign(container, 'Sign and accept');
    await statusIs(container, 'ready_to_fund');
    await openReview(container, 'Review payment');
    await consentAndSign(container, 'Sign and pay');
    await statusIs(container, 'ready_to_fund');
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/No funds moved/);
    expect(gateway.depositCount()).toBe(0);
  });

  it('a lost funding response shows the do-not-pay-again recovery state and reconciles', async () => {
    const gateway = gw('ambiguous_submission');
    const { container } = await render({ gateway });
    await fundFromScratch(container);
    await until(
      container,
      () => /Don't pay again/.test(container.textContent ?? ''),
      'ambiguous notice',
    );
    expect(() => button(container, 'Review payment')).toThrow();
    await statusIs(container, 'funded');
    expect(gateway.depositCount()).toBe(1);
  });

  it('refuses to sign when the terms changed after review', async () => {
    const gateway = gw('terms_change');
    const { container } = await render({ gateway });
    await statusIs(container, 'ready_to_fund');
    await openReview(container, 'Review payment');
    await consentAndSign(container, 'Sign and pay');
    await statusIs(container, 'terms_changed');
    expect(container.textContent).toMatch(/Nothing was signed/);
    expect(gateway.depositCount()).toBe(0);
    await click(button(container, 'Refresh'));
    await statusIs(container, 'link_mismatch'); // the new terms no longer match the shared link
    expect(container.textContent).not.toContain('Brand identity package');
  });

  it('closes the review when the wallet switches account', async () => {
    const gateway = gw('terms_change');
    const { container, rerender } = await render({ gateway });
    await statusIs(container, 'ready_to_fund');
    await openReview(container, 'Review payment');
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    await rerender({ gateway, walletAddress: FIXTURE_OTHER_ACCOUNT });
    await statusIs(container, 'wrong_account');
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it('focuses the dialog on open and closes it with Escape', async () => {
    const { container } = await render({ gateway: gw() });
    await statusIs(container, 'review_terms');
    await openReview(container, 'Review and accept terms');
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(document.activeElement?.tagName).toBe('H3');
    await act(async () => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await statusIs(container, 'review_terms');
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    // Focus goes back to the control that opened the dialog.
    await until(
      container,
      () => document.activeElement?.textContent === 'Review and accept terms',
      'focus restore',
    );
  });

  it('keeps keyboard focus inside the dialog', async () => {
    const { container } = await render({ gateway: gw() });
    await statusIs(container, 'review_terms');
    await openReview(container, 'Review and accept terms');
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!;
    const cancel = button(container, 'Cancel');
    cancel.focus();
    await act(async () => {
      cancel.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
      );
    });
    // Cancel is the last enabled control; Tab wraps to the first (the heading).
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.tagName).toBe('H3');
  });

  it('retries after a load failure', async () => {
    const { container } = await render({ gateway: gw('load_fails_once') });
    await statusIs(container, 'load_failed');
    await click(button(container, 'Try again'));
    await statusIs(container, 'review_terms');
  });

  it.each<[string, FixtureScenario, string | undefined, string]>([
    ['not found', 'not_found', undefined, 'not_found'],
    ['a payload leaking private terms', 'private_leak', undefined, 'invalid_offer'],
    ['a link pinned to other terms', 'happy', FIXTURE_TERMS_DIGEST_V2, 'link_mismatch'],
    ['an expired offer', 'expired', undefined, 'closed'],
    ['an already funded pact', 'already_funded', undefined, 'funded'],
  ])('renders %s without consent controls', async (_name, scenario, pinned, expected) => {
    const { container } = await render({ gateway: gw(scenario), pinned });
    await statusIs(container, expected);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(() => button(container, 'Review and accept terms')).toThrow();
    expect(() => button(container, 'Review payment')).toThrow();
    expect(container.textContent).not.toContain('synthetic leaked plaintext');
  });

  it('wrong network blocks signing with an explicit message', async () => {
    const { container } = await render({ gateway: gw(), walletNetwork: 'mainnet' });
    await statusIs(container, 'wrong_network');
    expect(container.textContent).toMatch(/different network/);
  });
});
