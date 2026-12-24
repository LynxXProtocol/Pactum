// @vitest-environment jsdom
import { act } from 'react';
import type { ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import PrivateClaimPresentationPanel from './PrivateClaimPresentationPanel';
import { resolvePrivateClaimFeatureGate } from './privateClaimGate';
import {
  FIXTURE_CLAIM_BASE_TIME_MS,
  createFixturePrivateClaimTransport,
  createPrivateClaimFixture,
} from './privateClaimModel';
import { FIXTURE_SELLER } from './fixtures';

const actEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;

const ENABLED_GATE = resolvePrivateClaimFeatureGate({
  NEXT_PUBLIC_ENABLE_PRIVATE_CLAIM_UI: 'true',
  NEXT_PUBLIC_PRIVATE_CLAIM_CRYPTO_REVIEW_PASSED: 'true',
});

interface Mounted {
  root: Root;
  container: HTMLDivElement;
}

const mounted: Mounted[] = [];

afterEach(() => {
  while (mounted.length > 0) {
    const item = mounted.pop()!;
    act(() => item.root.unmount());
    item.container.remove();
  }
});

function mountPanel(element: ReactElement): HTMLDivElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  mounted.push({ root, container });
  return container;
}

function findButton(container: HTMLElement, textMatch: RegExp): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll('button')).find((btn) =>
    textMatch.test(btn.textContent ?? ''),
  );
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('PrivateClaimPresentationPanel real interactions (PACT-150 / #469)', () => {
  it('stays disabled by default when crypto/privacy review gate has not passed', () => {
    const container = mountPanel(<PrivateClaimPresentationPanel walletAddress={FIXTURE_SELLER} />);
    expect(container.textContent).toMatch(/cryptography and privacy review/i);
    expect(findButton(container, /Preview private claim/i)).toBeUndefined();
  });

  it('previews public signals and expiry, confirms disclosure, and records share receipt', async () => {
    const transport = createFixturePrivateClaimTransport();
    const container = mountPanel(
      <PrivateClaimPresentationPanel
        walletAddress={FIXTURE_SELLER}
        gateOverride={ENABLED_GATE}
        transport={transport}
        now={() => FIXTURE_CLAIM_BASE_TIME_MS + 30_000}
      />,
    );

    const previewBtn = findButton(container, /Preview private claim/i)!;
    expect(previewBtn).toBeTruthy();
    act(() => {
      previewBtn.click();
    });
    await flush();

    expect(container.textContent).toMatch(/Private-Claim Presentation Preview/i);
    expect(container.textContent).toMatch(/Exact public signals disclosed \(4\)/i);
    expect(container.textContent).toMatch(/14m 30s remaining/i);

    const reviewBtn = findButton(container, /Review and share claim/i)!;
    act(() => {
      reviewBtn.click();
    });
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();

    // Cancel closes dialog without sharing.
    const cancelBtn = findButton(container, /^Cancel$/i)!;
    act(() => {
      cancelBtn.click();
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    // Re-open and confirm share.
    act(() => {
      findButton(container, /Review and share claim/i)!.click();
    });
    act(() => {
      findButton(container, /Confirm and share/i)!.click();
    });
    await flush();

    expect(container.textContent).toMatch(/Claim shared safely/i);
    expect(container.textContent).toMatch(/share-fixture-0001/i);
  });

  it('recovers from retryable preparation error and blocks sharing expired claims', async () => {
    let failFirst = true;
    const baseTransport = createFixturePrivateClaimTransport({
      initialPreview: createPrivateClaimFixture({
        expiresAtMs: FIXTURE_CLAIM_BASE_TIME_MS + 1000,
      }),
    });
    const transport = {
      async preparePreview(input: { actorAddress: string; nowMs: number }) {
        if (failFirst) {
          failFirst = false;
          return createFixturePrivateClaimTransport({ shouldFailPrepare: true }).preparePreview(
            input,
          );
        }
        return baseTransport.preparePreview(input);
      },
      shareClaim: baseTransport.shareClaim,
    };

    const container = mountPanel(
      <PrivateClaimPresentationPanel
        walletAddress={FIXTURE_SELLER}
        gateOverride={ENABLED_GATE}
        transport={transport}
        now={() => FIXTURE_CLAIM_BASE_TIME_MS + 5_000}
      />,
    );

    act(() => {
      findButton(container, /Preview private claim/i)!.click();
    });
    await flush();
    expect(container.querySelector('[role="alert"]')).toBeTruthy();

    act(() => {
      findButton(container, /Retry preview/i)!.click();
    });
    await flush();

    expect(container.textContent).toMatch(/This claim expired at/i);
    const shareBtn = findButton(container, /Review and share claim/i)!;
    expect(shareBtn.disabled).toBe(true);
  });
});
