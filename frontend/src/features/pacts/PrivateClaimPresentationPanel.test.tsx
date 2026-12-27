import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { PrivateClaimPresentationView } from './PrivateClaimPresentationPanel';
import {
  PRIVATE_CLAIM_FEATURE_ENV_VAR,
  PRIVATE_CLAIM_REVIEW_ENV_VAR,
  resolvePrivateClaimFeatureGate,
} from './privateClaimGate';
import {
  FIXTURE_CLAIM_BASE_TIME_MS,
  PrivateClaimError,
  assertNoPrivateDisclosure,
  createPrivateClaimFixture,
} from './privateClaimModel';
import { FIXTURE_SELLER } from './fixtures';

describe('PrivateClaimPresentation gate and deterministic markup (PACT-150 / #469)', () => {
  it('stays disabled by default until both feature flag and crypto/privacy review pass', () => {
    expect(resolvePrivateClaimFeatureGate({}).enabled).toBe(false);
    expect(
      resolvePrivateClaimFeatureGate({ [PRIVATE_CLAIM_FEATURE_ENV_VAR]: 'true' }).enabled,
    ).toBe(false);
    expect(resolvePrivateClaimFeatureGate({ [PRIVATE_CLAIM_REVIEW_ENV_VAR]: 'true' }).enabled).toBe(
      false,
    );
    expect(
      resolvePrivateClaimFeatureGate({
        [PRIVATE_CLAIM_FEATURE_ENV_VAR]: 'TRUE',
        [PRIVATE_CLAIM_REVIEW_ENV_VAR]: 'true',
      }).enabled,
    ).toBe(false);

    const enabled = resolvePrivateClaimFeatureGate({
      [PRIVATE_CLAIM_FEATURE_ENV_VAR]: 'true',
      [PRIVATE_CLAIM_REVIEW_ENV_VAR]: 'true',
    });
    expect(enabled.enabled).toBe(true);
    expect(enabled.reason).toBeNull();
  });

  it('renders disabled gate without any proof sharing controls', () => {
    const gate = resolvePrivateClaimFeatureGate({});
    const html = renderToStaticMarkup(
      <PrivateClaimPresentationView state={{ phase: 'disabled', reasonMessage: gate.message }} />,
    );
    expect(html).toContain('data-private-claim-gate="disabled"');
    expect(html).toContain('cryptography and privacy review');
    expect(html).not.toContain('Review and share claim');
  });

  it('renders wallet-disconnected, loading, empty, and retryable error states accessibly', () => {
    const disconnected = renderToStaticMarkup(
      <PrivateClaimPresentationView state={{ phase: 'wallet-disconnected' }} />,
    );
    expect(disconnected).toContain('Wallet disconnected');
    expect(disconnected).not.toContain('Review and share claim');

    const loading = renderToStaticMarkup(
      <PrivateClaimPresentationView state={{ phase: 'loading', actorAddress: FIXTURE_SELLER }} />,
    );
    expect(loading).toContain('aria-busy="true"');

    const empty = renderToStaticMarkup(
      <PrivateClaimPresentationView
        state={{ phase: 'empty', actorAddress: FIXTURE_SELLER }}
        onPreparePreview={() => undefined}
      />,
    );
    expect(empty).toContain('Preview private claim');

    const error = renderToStaticMarkup(
      <PrivateClaimPresentationView
        state={{
          phase: 'error',
          actorAddress: FIXTURE_SELLER,
          code: 'NETWORK',
          message: 'Snapshot unavailable',
          retryable: true,
        }}
        onPreparePreview={() => undefined}
      />,
    );
    expect(error).toContain('role="alert"');
    expect(error).toContain('Error code: NETWORK');
    expect(error).toContain('Retry preview');
  });

  it('renders claim summary, exact public signals, kept-private guarantees, expiry, stale warning, and responsive grid', () => {
    const preview = createPrivateClaimFixture({ stale: true });
    const html = renderToStaticMarkup(
      <PrivateClaimPresentationView
        nowMs={FIXTURE_CLAIM_BASE_TIME_MS + 60_000}
        state={{
          phase: 'ready',
          actorAddress: FIXTURE_SELLER,
          preview,
          confirmOpen: false,
          sharing: false,
          shareError: null,
          receipt: null,
        }}
        onOpenConfirm={() => undefined}
      />,
    );

    expect(html).toContain('What you prove');
    expect(html).toContain('Exact public signals disclosed (4)');
    expect(html).toContain('aboveThreshold');
    expect(html).toContain('snapshotRoot');
    expect(html).toContain('Kept private (never disclosed)');
    expect(html).toContain('14m 0s remaining');
    expect(html).toContain('may be stale');
    expect(html).toContain('minmax(min(240px, 100%), 1fr)');
    expect(html).toContain('disabled=""');
  });

  it('blocks sharing on expired claims and rejects private/secret disclosure payloads', () => {
    const preview = createPrivateClaimFixture();
    const expiredHtml = renderToStaticMarkup(
      <PrivateClaimPresentationView
        nowMs={preview.expiresAtMs + 1000}
        state={{
          phase: 'ready',
          actorAddress: FIXTURE_SELLER,
          preview,
          confirmOpen: false,
          sharing: false,
          shareError: null,
          receipt: null,
        }}
        onOpenConfirm={() => undefined}
      />,
    );
    expect(expiredHtml).toContain('Expired');
    expect(expiredHtml).toContain('role="alert"');
    expect(expiredHtml).toContain('disabled=""');

    expect(() => assertNoPrivateDisclosure({ secretSeed: `S${'A'.repeat(55)}` })).toThrow(
      PrivateClaimError,
    );
    expect(() => assertNoPrivateDisclosure({ merklePath: ['0x01'] })).toThrow(PrivateClaimError);
  });
});
