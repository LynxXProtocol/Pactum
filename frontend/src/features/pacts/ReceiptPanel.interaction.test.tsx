// @vitest-environment jsdom
import { act } from 'react';
import type { ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ReceiptPanel, { type ReceiptPanelProps } from './ReceiptPanel';
import type { ReceiptTransport } from './receiptApi';
import { ReceiptExportError, type ReceiptDownloadResult } from './receiptExport';
import { ReceiptApiError } from './receiptTypes';
import {
  createFixtureReceipt,
  createFixtureReceiptTransport,
  FIXTURE_PACT_ID,
} from './receiptFixtures';

const actEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;

interface Mounted {
  root: Root;
  container: HTMLDivElement;
}

const mounted: Mounted[] = [];

afterEach(() => {
  while (mounted.length > 0) {
    const panel = mounted.pop()!;
    act(() => panel.root.unmount());
    panel.container.remove();
  }
  vi.restoreAllMocks();
});

function element(props: ReceiptPanelProps): ReactElement {
  return <ReceiptPanel {...props} />;
}

async function renderPanel(props: ReceiptPanelProps): Promise<Mounted> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  await act(async () => {
    root.render(element(props));
    await Promise.resolve();
  });
  return { root, container };
}

async function rerender(panel: Mounted, props: ReceiptPanelProps): Promise<void> {
  await act(async () => {
    panel.root.render(element(props));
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
  if (!button) throw new Error(`Button not found: ${label}`);
  return button;
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
}

const VIEWER = createFixtureReceipt().buyer;

function okExporter(): {
  exporter: (receipt: Parameters<NonNullable<ReceiptPanelProps['exporter']>>[0], format: 'json' | 'csv') => ReceiptDownloadResult;
  calls: Array<{ receiptId: string; format: string }>;
} {
  const calls: Array<{ receiptId: string; format: string }> = [];
  const exporter = (receipt: Parameters<NonNullable<ReceiptPanelProps['exporter']>>[0], format: 'json' | 'csv') => {
    calls.push({ receiptId: receipt.receiptId, format });
    return {
      fileName: `receipt-${receipt.pactId}-${receipt.receiptId}.${format}`,
      format,
      mimeType: format === 'json' ? 'application/json' : 'text/csv',
      sizeBytes: 256,
    };
  };
  return { exporter, calls };
}

describe('ReceiptPanel real interactions (PACT-102)', () => {
  it('stays disconnected until a wallet is connected, then loads the receipt', async () => {
    const inner = createFixtureReceiptTransport();
    const fetchReceipt = vi.fn(inner.fetchReceipt);
    const transport: ReceiptTransport = { ...inner, fetchReceipt };
    const onConnectWallet = vi.fn();

    const panel = await renderPanel({
      pactId: FIXTURE_PACT_ID,
      viewerAddress: null,
      transport,
      onConnectWallet,
    });
    expect(panel.container.textContent).toContain('Connect a wallet to view the private payment receipt');
    expect(fetchReceipt).not.toHaveBeenCalled();
    await click(getButton(panel.container, 'Connect wallet'));
    expect(onConnectWallet).toHaveBeenCalledTimes(1);

    await rerender(panel, {
      pactId: FIXTURE_PACT_ID,
      viewerAddress: VIEWER,
      transport,
    });
    await waitFor(() => expect(panel.container.textContent).toContain('Completed — paid'));
    expect(fetchReceipt).toHaveBeenCalledTimes(1);
    expect(panel.container.textContent).toContain('rcptv1_fixture_0001');
  });

  it('shows a retryable load error and recovers on Retry', async () => {
    const inner = createFixtureReceiptTransport();
    const fetchReceipt = vi
      .fn<ReceiptTransport['fetchReceipt']>()
      .mockRejectedValueOnce(
        new ReceiptApiError('NETWORK', 'Receipt service unavailable. Retry.', { retryable: true }),
      )
      .mockImplementation((pactId, viewer, signal) => inner.fetchReceipt(pactId, viewer, signal));
    const transport: ReceiptTransport = { ...inner, fetchReceipt };

    const { container } = await renderPanel({
      pactId: FIXTURE_PACT_ID,
      viewerAddress: VIEWER,
      transport,
    });
    await waitFor(() => expect(container.textContent).toContain('Could not load payment receipt'));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Receipt service unavailable',
    );

    await click(getButton(container, 'Retry'));
    await waitFor(() => expect(container.textContent).toContain('Completed — paid'));
    expect(fetchReceipt).toHaveBeenCalledTimes(2);
  });

  it('exports JSON without private fields and shows a success notice', async () => {
    const transport = createFixtureReceiptTransport();
    const { exporter, calls } = okExporter();
    const { container } = await renderPanel({
      pactId: FIXTURE_PACT_ID,
      viewerAddress: VIEWER,
      transport,
      exporter,
    });
    await waitFor(() => expect(container.textContent).toContain('Completed — paid'));

    await click(getButton(container, 'Export JSON'));
    await waitFor(() => expect(container.textContent).toContain('Exported receipt-pact-fixture-1-rcptv1_fixture_0001.json'));
    expect(calls).toEqual([{ receiptId: 'rcptv1_fixture_0001', format: 'json' }]);
    expect(container.textContent).toContain('no private evidence');
    expect(container.textContent).toContain('125 XLM');
  });

  it('shows an explicit export error and lets the user retry with the same format', async () => {
    const transport = createFixtureReceiptTransport();
    const formats: string[] = [];
    let fail = true;
    const exporter = (_receipt: Parameters<NonNullable<ReceiptPanelProps['exporter']>>[0], format: 'json' | 'csv') => {
      formats.push(format);
      if (fail) {
        fail = false;
        throw new ReceiptExportError('EXPORT_FAILED', 'Could not start the receipt download.');
      }
      return {
        fileName: `receipt-fixture.${format}`,
        format,
        mimeType: 'text/csv',
        sizeBytes: 120,
      };
    };
    const { container } = await renderPanel({
      pactId: FIXTURE_PACT_ID,
      viewerAddress: VIEWER,
      transport,
      exporter,
    });
    await waitFor(() => expect(container.textContent).toContain('Completed — paid'));

    await click(getButton(container, 'Export CSV'));
    await waitFor(() => expect(container.textContent).toContain('Export failed: Could not start the receipt download.'));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Try export again');

    await click(getButton(container, 'Try export again'));
    await waitFor(() => expect(container.textContent).toContain('Exported receipt-fixture.csv'));
    expect(formats).toEqual(['csv', 'csv']);
  });

  it('shows a stale warning, disables export, and refreshes to the latest receipt', async () => {
    const inner = createFixtureReceiptTransport(createFixtureReceipt(), { staleNextLoad: true });
    const transport: ReceiptTransport = { ...inner };
    const { exporter } = okExporter();
    const { container } = await renderPanel({
      pactId: FIXTURE_PACT_ID,
      viewerAddress: VIEWER,
      transport,
      exporter,
    });
    await waitFor(() => expect(container.textContent).toContain('This receipt may be stale'));
    expect(getButton(container, 'Export JSON').disabled).toBe(true);

    await click(getButton(container, 'Refresh'));
    await waitFor(() => expect(container.textContent).not.toContain('This receipt may be stale'));
    expect(getButton(container, 'Export JSON').disabled).toBe(false);
  });

  it('shows the empty state when no receipt exists and exposes no export action', async () => {
    const transport = createFixtureReceiptTransport(null);
    const { container } = await renderPanel({
      pactId: FIXTURE_PACT_ID,
      viewerAddress: VIEWER,
      transport,
    });
    await waitFor(() => expect(container.textContent).toContain('No receipt available yet'));
    expect(container.textContent).not.toContain('Export JSON');
  });

  it('keeps the stale/refresh error path explicit without exposing private links', async () => {
    const receipt = createFixtureReceipt();
    const inner = createFixtureReceiptTransport(receipt);
    let failRefresh = false;
    const transport: ReceiptTransport = {
      fetchReceipt: async (pactId, actor, signal) => {
        if (failRefresh) {
          failRefresh = false;
          throw new ReceiptApiError('SERVER', 'Temporary outage', { retryable: true });
        }
        return inner.fetchReceipt(pactId, actor, signal);
      },
    };
    const { container } = await renderPanel({
      pactId: FIXTURE_PACT_ID,
      viewerAddress: VIEWER,
      transport,
    });
    await waitFor(() => expect(container.textContent).toContain('Completed — paid'));

    // Confirm the only link is the public explorer reference.
    const anchors = Array.from(container.querySelectorAll('a[href]'));
    expect(anchors).toHaveLength(1);
    expect(anchors[0].getAttribute('href')).toMatch(/^https:\/\/stellar\.expert\/explorer\/testnet\/tx\/[a-f0-9]{64}$/);
    expect(anchors[0].getAttribute('rel')).toContain('noopener');
    expect(container.innerHTML).not.toMatch(/evidenceUrl|publicUrl|downloadUrl|blob:/);

    failRefresh = true;
    await click(getButton(container, 'Refresh'));
    await waitFor(() => expect(container.textContent).toContain('Refresh failed: Temporary outage'));
    expect(container.textContent).toContain('Completed — paid');
  });
});
