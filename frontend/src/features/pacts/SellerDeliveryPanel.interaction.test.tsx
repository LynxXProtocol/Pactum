// @vitest-environment jsdom
import { act } from 'react';
import type { ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SellerDeliveryPanel from './SellerDeliveryPanel';
import type { DeliveryTransport } from './deliveryApi';
import { DeliveryApiError, type UploadRevisionInput } from './types';
import {
  createFixtureSubmission,
  createFixtureTransport,
  FIXTURE_PACT_ID,
  FIXTURE_SELLER,
} from './fixtures';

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

function panelElement(
  transport: DeliveryTransport,
  sellerAddress: string | null = FIXTURE_SELLER,
): ReactElement {
  return (
    <SellerDeliveryPanel
      pactId={FIXTURE_PACT_ID}
      sellerAddress={sellerAddress}
      transport={transport}
    />
  );
}

async function renderPanel(
  transport: DeliveryTransport,
  sellerAddress: string | null = FIXTURE_SELLER,
): Promise<MountedPanel> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  await act(async () => {
    root.render(panelElement(transport, sellerAddress));
    await Promise.resolve();
  });
  return { root, container };
}

async function rerenderPanel(
  panel: MountedPanel,
  transport: DeliveryTransport,
  sellerAddress: string | null,
): Promise<void> {
  await act(async () => {
    panel.root.render(panelElement(transport, sellerAddress));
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

async function chooseFile(container: HTMLElement, file: File): Promise<void> {
  const input = container.querySelector<HTMLInputElement>('#delivery-evidence-file');
  if (!input) {
    throw new Error('File input not found');
  }
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
  });
}

describe('SellerDeliveryPanel real interactions (PACT-100)', () => {
  it('stays disconnected without fetching until a seller wallet is connected', async () => {
    const fetchSubmission = vi.fn().mockResolvedValue(createFixtureSubmission());
    const transport: DeliveryTransport = {
      ...createFixtureTransport(createFixtureSubmission()),
      fetchSubmission,
    };
    const panel = await renderPanel(transport, null);
    expect(panel.container.textContent).toContain('Connect the seller wallet');
    expect(fetchSubmission).not.toHaveBeenCalled();
    expect(panel.container.querySelector('#delivery-evidence-file')).toBeNull();

    await rerenderPanel(panel, transport, FIXTURE_SELLER);
    await waitFor(() =>
      expect(panel.container.textContent).toContain('Revision history (2)'),
    );
    expect(fetchSubmission).toHaveBeenCalledTimes(1);
  });

  it('shows a retryable load error and recovers when Retry is clicked', async () => {
    const inner = createFixtureTransport(createFixtureSubmission());
    const fetchSubmission = vi
      .fn<DeliveryTransport['fetchSubmission']>()
      .mockRejectedValueOnce(
        new DeliveryApiError('NETWORK', 'Server unavailable', { retryable: true }),
      )
      .mockImplementation((pactId, sellerAddress, signal) =>
        inner.fetchSubmission(pactId, sellerAddress, signal),
      );
    const transport: DeliveryTransport = { ...inner, fetchSubmission };
    const { container } = await renderPanel(transport);
    await waitFor(() =>
      expect(container.textContent).toContain('Could not load proof of delivery'),
    );
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Server unavailable',
    );

    await click(getButton(container, 'Retry'));
    await waitFor(() => expect(container.textContent).toContain('Revision history (2)'));
    expect(fetchSubmission).toHaveBeenCalledTimes(2);
  });

  it('rejects an unsupported file locally without calling upload', async () => {
    const inner = createFixtureTransport(createFixtureSubmission());
    const uploadRevision = vi.fn(inner.uploadRevision);
    const transport: DeliveryTransport = { ...inner, uploadRevision };
    const { container } = await renderPanel(transport);
    await waitFor(() => expect(container.textContent).toContain('Revision history (2)'));

    await chooseFile(
      container,
      new File(['not allowed'], 'payload.exe', { type: 'application/x-msdownload' }),
    );
    expect(container.textContent).toContain('File type is not supported');
    const uploadButton = getButton(container, 'Retry upload');
    expect(uploadButton.disabled).toBe(true);
    await click(uploadButton);
    expect(uploadRevision).not.toHaveBeenCalled();
  });

  it('shows real upload progress and adds the uploaded revision as a draft', async () => {
    const inner = createFixtureTransport(createFixtureSubmission());
    let releaseUpload!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    let reportProgress: ((percent: number) => void) | null = null;
    const inputs: UploadRevisionInput[] = [];
    const uploadRevision = vi.fn(
      async (input: UploadRevisionInput, onProgress: (percent: number) => void) => {
        inputs.push(input);
        reportProgress = onProgress;
        onProgress(20);
        await gate;
        return inner.uploadRevision(input, onProgress);
      },
    );
    const transport: DeliveryTransport = { ...inner, uploadRevision };
    const { container } = await renderPanel(transport);
    await waitFor(() => expect(container.textContent).toContain('Revision history (2)'));

    await chooseFile(
      container,
      new File(['proof bytes'], 'final-proof.pdf', { type: 'application/pdf' }),
    );
    expect(container.textContent).toContain('Selected: final-proof.pdf');

    await click(getButton(container, 'Upload revision draft'));
    expect(container.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe(
      '20',
    );
    expect(container.textContent).toContain('Uploading revision… 20%');
    expect(getButton(container, 'Uploading…').disabled).toBe(true);

    await act(async () => {
      reportProgress?.(65);
    });
    expect(container.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe(
      '65',
    );

    await act(async () => {
      releaseUpload();
      await Promise.resolve();
    });
    await waitFor(() => expect(container.textContent).toContain('Revision history (3)'));
    expect(container.textContent).toContain('Revision 3 uploaded as a draft');
    expect(container.textContent).toContain('final-proof.pdf');
    expect(inputs[0].idempotencyKey).toMatch(/^delivery-revision-/);
    expect(inputs[0].file.name).toBe('final-proof.pdf');
    expect(inputs[0].sellerAddress).toBe(FIXTURE_SELLER);
  });

  it('shows an upload error and retries with the same idempotency key', async () => {
    const inner = createFixtureTransport(createFixtureSubmission(), {
      failNextUpload: true,
    });
    const keys: string[] = [];
    const transport: DeliveryTransport = {
      ...inner,
      uploadRevision: (input, onProgress) => {
        keys.push(input.idempotencyKey);
        return inner.uploadRevision(input, onProgress);
      },
    };
    const { container } = await renderPanel(transport);
    await waitFor(() => expect(container.textContent).toContain('Revision history (2)'));

    await chooseFile(
      container,
      new File(['proof'], 'proof.pdf', { type: 'application/pdf' }),
    );
    await click(getButton(container, 'Upload revision draft'));
    await waitFor(() =>
      expect(container.textContent).toContain(
        'Upload failed. Check your connection and retry.',
      ),
    );

    await click(getButton(container, 'Retry upload'));
    await waitFor(() => expect(container.textContent).toContain('Revision history (3)'));
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it('requires explicit confirmation, supports cancel, and shows the receipt', async () => {
    const inner = createFixtureTransport(createFixtureSubmission());
    const confirmSubmission = vi.fn(inner.confirmSubmission);
    const transport: DeliveryTransport = { ...inner, confirmSubmission };
    const { container } = await renderPanel(transport);
    await waitFor(() => expect(container.textContent).toContain('Revision history (2)'));

    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(inner.getSubmission()?.status).toBe('draft');

    await click(getButton(container, 'Review and confirm submission'));
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain('Confirm proof of delivery submission');
    expect(dialog?.textContent).toContain('cannot be edited');
    expect(container.textContent).not.toContain('Submission confirmed');

    await click(getButton(dialog!, 'Cancel'));
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(confirmSubmission).not.toHaveBeenCalled();

    await click(getButton(container, 'Review and confirm submission'));
    const reopened = container.querySelector<HTMLElement>('[role="dialog"]');
    await click(getButton(reopened!, 'Confirm and submit'));
    await waitFor(() => expect(container.textContent).toContain('Submission confirmed'));
    expect(container.textContent).toContain('rcpt_fixture_0001');
    expect(inner.getSubmission()?.status).toBe('submitted');
    expect(confirmSubmission).toHaveBeenCalledTimes(1);
    expect(confirmSubmission.mock.calls[0][0].idempotencyKey).toMatch(/^delivery-confirm-/);
  });

  it('shows a retryable confirmation error and lets the user confirm again', async () => {
    const inner = createFixtureTransport(createFixtureSubmission(), {
      failNextConfirm: true,
    });
    const transport: DeliveryTransport = { ...inner };
    const { container } = await renderPanel(transport);
    await waitFor(() => expect(container.textContent).toContain('Revision history (2)'));

    await click(getButton(container, 'Review and confirm submission'));
    await click(getButton(container, 'Confirm and submit'));
    await waitFor(() =>
      expect(container.textContent).toContain(
        'The server could not confirm the submission.',
      ),
    );
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Try confirmation again',
    );
    expect(inner.getSubmission()?.status).toBe('draft');

    await click(getButton(container, 'Try confirmation again'));
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    await click(getButton(dialog!, 'Confirm and submit'));
    await waitFor(() => expect(container.textContent).toContain('Submission confirmed'));
    expect(container.textContent).toContain('rcpt_fixture_0001');
  });

  it('opens private evidence through the authenticated transport with a local blob URL only', async () => {
    const inner = createFixtureTransport(createFixtureSubmission());
    const openPrivateEvidence = vi.fn(inner.openPrivateEvidence);
    const transport: DeliveryTransport = { ...inner, openPrivateEvidence };
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    const createObjectURL = vi.fn(() => 'blob:local-private-evidence');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: createObjectURL,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: revokeObjectURL,
    });
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

    try {
      const { container } = await renderPanel(transport);
      await waitFor(() => expect(container.textContent).toContain('Revision history (2)'));
      expect(container.querySelector('a[href]')).toBeNull();

      await click(getButton(container, 'View private evidence'));
      await waitFor(() => expect(openPrivateEvidence).toHaveBeenCalledTimes(1));
      expect(openPrivateEvidence.mock.calls[0][0]).toMatchObject({
        pactId: FIXTURE_PACT_ID,
        sellerAddress: FIXTURE_SELLER,
        evidenceId: expect.stringMatching(/^evd_/),
      });
      await waitFor(() =>
        expect(openSpy).toHaveBeenCalledWith(
          'blob:local-private-evidence',
          '_blank',
          'noopener,noreferrer',
        ),
      );
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(container.innerHTML).not.toContain('blob:local-private-evidence');
      expect(container.innerHTML).not.toMatch(/https?:\/\//);
    } finally {
      Object.defineProperty(URL, 'createObjectURL', {
        configurable: true,
        value: originalCreate,
      });
      Object.defineProperty(URL, 'revokeObjectURL', {
        configurable: true,
        value: originalRevoke,
      });
    }
  });
});
