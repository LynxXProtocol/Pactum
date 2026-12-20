// @vitest-environment jsdom
import { act } from 'react';
import type { ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SellerProfilePanel from './SellerProfilePanel';
import type { SellerProfileTransport } from './sellerProfileApi';
import {
  createSellerProfileFixtureSnapshot,
  createSellerProfileFixtureTransport,
  FIXTURE_SELLER_ELIGIBLE,
  FIXTURE_SELLER_EMPTY,
  FIXTURE_SELLER_PROFILE_NOW,
  getSellerProfileFixtureLegacy,
  getSellerProfileFixtureSummary,
  type SellerProfileFixtureName,
} from './sellerProfileFixtures';
import { SellerProfileError, type SellerProfileLoadResult } from './sellerProfileTypes';

const NOW = new Date(FIXTURE_SELLER_PROFILE_NOW);
const fixedNow = () => NOW;

const actEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;

interface MountedPanel {
  root: Root;
  container: HTMLDivElement;
}

const mounted: MountedPanel[] = [];

afterEach(() => {
  while (mounted.length > 0) {
    const panel = mounted.pop()!;
    act(() => panel.root.unmount());
    panel.container.remove();
  }
  vi.restoreAllMocks();
});

function dataFor(name: SellerProfileFixtureName): SellerProfileLoadResult {
  const summary = getSellerProfileFixtureSummary(name);
  return {
    profile: createSellerProfileFixtureSnapshot(summary, { fetchedAt: FIXTURE_SELLER_PROFILE_NOW }),
    legacy: getSellerProfileFixtureLegacy(name),
    legacyError: null,
  };
}

function panelElement(
  transport: SellerProfileTransport,
  address: string | null = FIXTURE_SELLER_ELIGIBLE,
): ReactElement {
  return <SellerProfilePanel address={address} transport={transport} now={fixedNow} />;
}

async function renderPanel(
  transport: SellerProfileTransport,
  address: string | null = FIXTURE_SELLER_ELIGIBLE,
): Promise<MountedPanel> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  await act(async () => {
    root.render(panelElement(transport, address));
    await Promise.resolve();
  });
  return { root, container };
}

async function rerenderPanel(
  panel: MountedPanel,
  transport: SellerProfileTransport,
  address: string | null,
): Promise<void> {
  await act(async () => {
    panel.root.render(panelElement(transport, address));
    await Promise.resolve();
  });
}

async function waitFor<T>(check: () => T, timeoutMs = 1500): Promise<T> {
  const started = Date.now();
  for (;;) {
    try {
      return check();
    } catch (error) {
      if (Date.now() - started > timeoutMs) throw error;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
  }
}

function getButton(container: ParentNode, label: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll('button')).find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!button) {
    throw new Error(`Button not found: ${label}`);
  }
  return button;
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
}

describe('SellerProfilePanel real interactions (PACT-123)', () => {
  it('shows wallet-disconnected guidance without fetching, then loads once an address is available', async () => {
    const inner = createSellerProfileFixtureTransport();
    const fetchProfile = vi.fn(inner.fetchProfile);
    const transport: SellerProfileTransport = { ...inner, fetchProfile };

    const panel = await renderPanel(transport, null);
    expect(panel.container.textContent).toContain('Connect a wallet or enter a seller address');
    expect(fetchProfile).not.toHaveBeenCalled();
    expect(panel.container.querySelector('[data-state="wallet-disconnected"]')).not.toBeNull();

    await rerenderPanel(panel, transport, FIXTURE_SELLER_ELIGIBLE);
    await waitFor(() => expect(panel.container.textContent).toContain('Sample-size eligible'));
    expect(fetchProfile).toHaveBeenCalledTimes(1);
    expect(panel.container.querySelector('[data-state="ready"]')).not.toBeNull();
    expect(
      panel.container.querySelector('[data-metric="countedCompletions"]')?.textContent,
    ).toContain('4');
    expect(
      panel.container.querySelector('[data-metric="distinctCounterparties"]')?.textContent,
    ).toContain('3');
    expect(
      panel.container.querySelector(
        '[data-source="legacy-self-attested"] [data-legacy-metric="total"]',
      )?.textContent,
    ).toContain('8');
  });

  it('shows a loading state until the pending request resolves', async () => {
    const inner = createSellerProfileFixtureTransport();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchProfile = vi.fn(async (address: string, signal?: AbortSignal) => {
      await gate;
      return inner.fetchProfile(address, signal);
    });
    const transport: SellerProfileTransport = { ...inner, fetchProfile };

    const { container } = await renderPanel(transport);
    const busy = container.querySelector('[aria-busy="true"]');
    expect(busy).not.toBeNull();
    expect(busy?.textContent).toContain('Loading seller profile');
    expect(container.querySelector('[data-verified-metrics]')).toBeNull();

    await act(async () => {
      release();
      await Promise.resolve();
    });
    await waitFor(() => expect(container.textContent).toContain('Verified paid-history counts'));
    expect(container.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it('shows a retryable load error and recovers when Retry is clicked', async () => {
    const inner = createSellerProfileFixtureTransport({ failNextLoad: true });
    const fetchProfile = vi.fn(inner.fetchProfile);
    const transport: SellerProfileTransport = { ...inner, fetchProfile };

    const { container } = await renderPanel(transport);
    await waitFor(() => expect(container.textContent).toContain('Could not load seller profile'));
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Could not reach the seller profile service.');
    expect(alert?.textContent).toContain('Error code: NETWORK');
    expect(container.querySelector('[data-verified-metrics]')).toBeNull();

    await click(getButton(container, 'Retry'));
    await waitFor(() => expect(container.textContent).toContain('Sample-size eligible'));
    expect(fetchProfile).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[data-metric="countedCompletions"]')?.textContent).toContain(
      '4',
    );
  });

  it('rejects an invalid address without a retry action', async () => {
    const transport = createSellerProfileFixtureTransport();
    const { container } = await renderPanel(transport, 'not-an-address');

    await waitFor(() =>
      expect(container.querySelector('[data-error-code="INVALID_ADDRESS"]')).not.toBeNull(),
    );
    expect(container.textContent).toContain('Enter a valid Stellar seller address.');
    const buttons = Array.from(container.querySelectorAll('button')).map((button) =>
      button.textContent?.trim(),
    );
    expect(buttons).not.toContain('Retry');
  });

  it('keeps the last snapshot visible when refresh fails, then recovers on retry', async () => {
    const inner = createSellerProfileFixtureTransport();
    const fetchProfile = vi
      .fn<SellerProfileTransport['fetchProfile']>()
      .mockImplementationOnce((address, signal) => inner.fetchProfile(address, signal))
      .mockRejectedValueOnce(
        new SellerProfileError(
          'SERVER',
          'The seller profile service is temporarily unavailable. Try again.',
          { status: 503, retryable: true },
        ),
      )
      .mockImplementationOnce((address, signal) => inner.fetchProfile(address, signal));
    const transport: SellerProfileTransport = { ...inner, fetchProfile };

    const { container } = await renderPanel(transport);
    await waitFor(() => expect(container.textContent).toContain('Sample-size eligible'));

    await click(getButton(container, 'Refresh'));
    await waitFor(() =>
      expect(container.querySelector('[data-state-banner="refresh-error"]')).not.toBeNull(),
    );
    const banner = container.querySelector('[data-state-banner="refresh-error"]');
    expect(banner?.getAttribute('role')).toBe('alert');
    expect(banner?.textContent).toContain('Refresh failed.');
    expect(banner?.textContent).toContain('Showing the last loaded profile.');
    expect(banner?.textContent).toContain('Error code: SERVER.');
    expect(container.querySelector('[data-metric="countedCompletions"]')?.textContent).toContain(
      '4',
    );
    expect(container.querySelector('[data-state="ready"]')).not.toBeNull();

    await click(getButton(container, 'Dismiss'));
    expect(container.querySelector('[data-state-banner="refresh-error"]')).toBeNull();
    expect(container.querySelector('[data-metric="countedCompletions"]')?.textContent).toContain(
      '4',
    );

    await click(getButton(container, 'Refresh'));
    await waitFor(() => expect(fetchProfile).toHaveBeenCalledTimes(3));
    await waitFor(() =>
      expect(container.querySelector('[data-state-banner="refresh-error"]')).toBeNull(),
    );
    await waitFor(() => expect(getButton(container, 'Refresh').disabled).toBe(false));
    expect(container.querySelector('[data-metric="countedCompletions"]')?.textContent).toContain(
      '4',
    );
  });

  it('aborts the previous request on address change and ignores its late response', async () => {
    interface PendingCall {
      address: string;
      signal?: AbortSignal;
      resolve: (data: SellerProfileLoadResult) => void;
    }
    const calls: PendingCall[] = [];
    const fetchProfile = vi.fn<SellerProfileTransport['fetchProfile']>(
      (address, signal) =>
        new Promise<SellerProfileLoadResult>((resolve) => {
          calls.push({ address, signal, resolve });
        }),
    );
    const transport: SellerProfileTransport = { fetchProfile };

    const panel = await renderPanel(transport, FIXTURE_SELLER_ELIGIBLE);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].address).toBe(FIXTURE_SELLER_ELIGIBLE);

    await rerenderPanel(panel, transport, FIXTURE_SELLER_EMPTY);
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[0].signal?.aborted).toBe(true);
    expect(calls[1].address).toBe(FIXTURE_SELLER_EMPTY);
    expect(panel.container.textContent).toContain('Loading seller profile');

    await act(async () => {
      calls[1].resolve(dataFor('empty'));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(panel.container.querySelector('[data-empty="true"]')).not.toBeNull(),
    );
    expect(panel.container.textContent).toContain('No verified paid history yet.');

    // The superseded eligible response arrives late and must not overwrite the new address.
    await act(async () => {
      calls[0].resolve(dataFor('eligible'));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(panel.container.textContent).toContain('No verified paid history yet.'),
    );
    expect(panel.container.querySelector('[data-empty="true"]')).not.toBeNull();
    expect(panel.container.querySelector('[data-seller-subject]')?.textContent).toBe(
      FIXTURE_SELLER_EMPTY,
    );
  });

  it('flags a server-stale projection after refresh and keeps verified counts visible', async () => {
    const transport = createSellerProfileFixtureTransport({ staleNextLoad: true });
    const { container } = await renderPanel(transport);

    await waitFor(() => expect(container.querySelector('[data-stale="true"]')).not.toBeNull());
    expect(container.querySelector('[data-state-banner="stale"]')?.textContent).toContain(
      'This profile snapshot may be stale.',
    );
    expect(container.textContent).toContain(
      'The server marked this snapshot as behind the latest projection.',
    );
    expect(container.querySelector('[data-metric="countedCompletions"]')?.textContent).toContain(
      '4',
    );

    await click(getButton(container, 'Refresh'));
    await waitFor(() => expect(container.querySelector('[data-stale="false"]')).not.toBeNull());
    expect(container.querySelector('[data-state-banner="stale"]')).toBeNull();
  });

  it('shows verified counts while reporting a non-blocking legacy failure', async () => {
    const inner = createSellerProfileFixtureTransport();
    inner.setLegacyError('Legacy attestation service is unreachable.');
    const { container } = await renderPanel(inner);

    await waitFor(() => expect(container.textContent).toContain('Sample-size eligible'));
    expect(container.querySelector('[data-metric="countedCompletions"]')?.textContent).toContain(
      '4',
    );
    const legacyError = container.querySelector('[data-legacy-error]');
    expect(legacyError).not.toBeNull();
    expect(legacyError?.textContent).toContain('Legacy data could not be loaded.');
    expect(legacyError?.textContent).toContain(
      'Verified paid-history counts above are unaffected.',
    );
    expect(legacyError?.textContent).toContain('Legacy attestation service is unreachable.');
    expect(container.querySelector('[data-legacy-counters]')).toBeNull();
  });

  it('renders the explicit empty profile through the fixture transport', async () => {
    const transport = createSellerProfileFixtureTransport({
      summary: getSellerProfileFixtureSummary('empty'),
      legacy: null,
    });
    const { container } = await renderPanel(transport, FIXTURE_SELLER_EMPTY);

    await waitFor(() =>
      expect(container.querySelector('[data-state-banner="empty"]')).not.toBeNull(),
    );
    expect(container.textContent).toContain('No verified paid history yet.');
    expect(container.querySelector('[data-uncertainty-level="high"]')).not.toBeNull();
    expect(container.querySelector('[data-legacy-empty]')).not.toBeNull();
  });
});
