import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SellerProfileView } from './SellerProfilePanel';
import {
  createSellerProfileFixtureSnapshot,
  FIXTURE_SELLER_ELIGIBLE,
  FIXTURE_SELLER_PROFILE_NOW,
  getSellerProfileFixtureLegacy,
  getSellerProfileFixtureSummary,
  type SellerProfileFixtureName,
} from './sellerProfileFixtures';
import { SELLER_PROFILE_STALE_AFTER_MS, type SellerProfileLoadResult } from './sellerProfileTypes';
import type { SellerProfileViewState } from './sellerProfileWorkflow';

const NOW = new Date(FIXTURE_SELLER_PROFILE_NOW);

interface SnapshotOptions {
  projection?: boolean;
  stale?: boolean;
  projectedAt?: string;
  fetchedAt?: string;
}

function loadData(
  name: SellerProfileFixtureName = 'eligible',
  options: SnapshotOptions = {},
  extra: Partial<SellerProfileLoadResult> = {},
): SellerProfileLoadResult {
  const summary = getSellerProfileFixtureSummary(name);
  return {
    profile: createSellerProfileFixtureSnapshot(summary, options),
    legacy: getSellerProfileFixtureLegacy(name),
    legacyError: null,
    ...extra,
  };
}

function readyState(
  data: SellerProfileLoadResult,
  overrides: Partial<Extract<SellerProfileViewState, { phase: 'ready' }>> = {},
): SellerProfileViewState {
  return {
    phase: 'ready',
    address: data.profile.subject,
    data,
    refreshing: false,
    refreshError: null,
    ...overrides,
  };
}

function render(
  state: SellerProfileViewState,
  now: Date = NOW,
  extra: Partial<Parameters<typeof SellerProfileView>[0]> = {},
): string {
  return renderToStaticMarkup(<SellerProfileView state={state} now={now} {...extra} />);
}

function metricValue(html: string, key: string): string | null {
  const after = html.split(`data-metric="${key}"`)[1];
  if (after === undefined) return null;
  const fragment = after.split('</li>')[0];
  return fragment.match(/<strong[^>]*>(\d+)<\/strong>/)?.[1] ?? null;
}

function legacyMetricValue(html: string, key: string): string | null {
  const after = html.split(`data-legacy-metric="${key}"`)[1];
  if (after === undefined) return null;
  const fragment = after.split('</div>')[0];
  return fragment.match(/<dd[^>]*>(\d+)<\/dd>/)?.[1] ?? null;
}

describe('SellerProfileView deterministic states (PACT-123)', () => {
  it('shows wallet-disconnected guidance without fetching or rendering counts', () => {
    const html = render({ phase: 'wallet_disconnected' });
    expect(html).toContain('data-state="wallet-disconnected"');
    expect(html).toContain('role="status"');
    expect(html).toContain('Connect a wallet or enter a seller address');
    expect(html).toContain('never expose private pact terms');
    expect(html).not.toContain('data-verified-metrics');
    expect(html).not.toContain('data-legacy-counters');
  });

  it('shows an accessible loading state with the requested address', () => {
    const html = render({ phase: 'loading', address: FIXTURE_SELLER_ELIGIBLE });
    expect(html).toContain('data-state="loading"');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('Loading seller profile');
    expect(html).toContain(FIXTURE_SELLER_ELIGIBLE);
    expect(html).not.toContain('data-verified-metrics');
  });

  it('shows retryable and non-retryable error states accessibly', () => {
    const retryable = render({
      phase: 'error',
      address: FIXTURE_SELLER_ELIGIBLE,
      error: {
        message: 'Could not reach the seller profile service. Check your connection and retry.',
        code: 'NETWORK',
        retryable: true,
      },
    });
    expect(retryable).toContain('data-state="error"');
    expect(retryable).toContain('data-error-code="NETWORK"');
    expect(retryable).toContain('role="alert"');
    expect(retryable).toContain('Could not load seller profile');
    expect(retryable).toContain('Error code: NETWORK');
    expect(retryable).toContain('>Retry</button>');

    const fatal = render({
      phase: 'error',
      address: FIXTURE_SELLER_ELIGIBLE,
      error: {
        message: 'Enter a valid Stellar seller address.',
        code: 'INVALID_ADDRESS',
        retryable: false,
      },
    });
    expect(fatal).toContain('data-error-code="INVALID_ADDRESS"');
    expect(fatal).toContain('Enter a valid Stellar seller address.');
    expect(fatal).not.toContain('Retry');
  });

  it('renders verified counts, sample-size eligibility, limitations and freshness for an eligible seller', () => {
    const data = loadData('eligible');
    const html = render(readyState(data));

    expect(html).toContain('data-state="ready"');
    expect(html).toContain('data-contract="pact-123.v1"');
    expect(html).toContain('data-policy-version="pact-005.v1"');
    expect(html).toContain('data-eligible="true"');
    expect(html).toContain('data-empty="false"');
    expect(html).toContain('data-stale="false"');
    expect(html).toContain('data-uncertainty-level="low"');
    expect(html).toContain('data-uncertainty-source="derived"');
    expect(html).toContain('Sample-size eligible');
    expect(html).toContain(
      'Meets the sample-size threshold with 4 counted qualifying completions across 3 distinct clients.',
    );
    expect(html).toContain('Verified paid-history counts');
    expect(html).toContain('Policy pact-005.v1');

    expect(metricValue(html, 'countedCompletions')).toBe('4');
    expect(metricValue(html, 'paidOnTime')).toBe('4');
    expect(metricValue(html, 'late')).toBe('0');
    expect(metricValue(html, 'splitResolved')).toBe('0');
    expect(metricValue(html, 'distinctCounterparties')).toBe('3');
    expect(metricValue(html, 'excludedByCap')).toBe('0');

    expect(html).toContain('Repeated clients and per-client cap');
    expect(html).toContain(
      'At most 2 qualifying pacts per client count toward eligibility. No qualifying pacts were excluded by this cap.',
    );
    expect(html).toContain('data-limitation="identity_diversity_unverified"');
    expect(html).toContain('Client independence not verified');
    expect(html).toContain('data-limitation="settlement_outcomes_only"');
    expect(html).toContain('Settlement outcomes only');
    expect(html).toContain('Uncertainty derived from the paid-history summary');

    expect(html).toContain('Fresh');
    expect(html).toContain('Paid-history summary received by this browser (fetchedAt)');
    expect(html).toContain('2026-12-19 12:00 UTC');
    expect(html).toContain('less than a minute old');
    expect(html).not.toContain('data-state-banner="stale"');
    expect(html).toContain('data-privacy-note');
    expect(html).toContain(
      'Private pact terms, counterparty addresses, pact IDs, amounts, evidence references and signing material are never shown.',
    );
    expect(html).not.toContain('href=');
  });

  it('renders repeated-client cap exclusions and boundary limitations', () => {
    const data = loadData('repeatedCap');
    const html = render(readyState(data));

    expect(html).toContain('data-eligible="true"');
    expect(html).toContain('data-uncertainty-level="moderate"');
    expect(html).toContain('Moderate uncertainty');
    expect(html).toContain(
      'At most 2 qualifying pacts per client count toward eligibility. 3 qualifying pacts were excluded by this cap.',
    );
    expect(metricValue(html, 'countedCompletions')).toBe('3');
    expect(metricValue(html, 'distinctCounterparties')).toBe('2');
    expect(metricValue(html, 'excludedByCap')).toBe('3');
    expect(html).toContain('data-limitation="at_completion_threshold"');
    expect(html).toContain('data-limitation="at_counterparty_threshold"');
    expect(html).toContain('data-limitation="counterparty_cap_applied"');
    expect(html).toContain(
      '3 qualifying pacts left out because one client can contribute at most 2 counted pacts.',
    );
    expect(html).toContain('Qualifying pacts excluded by cap');
  });

  it('renders the insufficient-history state with explicit threshold gaps', () => {
    const data = loadData('insufficient');
    const html = render(readyState(data));

    expect(html).toContain('data-eligible="false"');
    expect(html).toContain('Not yet sample-size eligible');
    expect(html).toContain('This address has not yet reached the sample-size threshold.');
    expect(html).toContain('data-eligibility-reasons');
    expect(html).toContain(
      'Needs 2 more counted qualifying completions to reach the minimum of 3.',
    );
    expect(html).toContain('Needs 1 more distinct client to reach the minimum of 2.');
    expect(html).toContain('data-limitation="ineligible"');
    expect(metricValue(html, 'countedCompletions')).toBe('1');
    expect(metricValue(html, 'distinctCounterparties')).toBe('1');
    expect(html).not.toContain('data-state-banner="empty"');
  });

  it('renders the empty state, high uncertainty and empty legacy section', () => {
    const data = loadData('empty');
    const html = render(readyState(data));

    expect(html).toContain('data-empty="true"');
    expect(html).toContain('data-state-banner="empty"');
    expect(html).toContain('No verified paid history yet.');
    expect(html).toContain(
      'Eligibility starts at 3 counted qualifying completions across 2 distinct clients.',
    );
    expect(html).toContain('data-uncertainty-level="high"');
    expect(html).toContain('High uncertainty');
    expect(html).toContain('data-limitation="no_verified_history"');
    expect(html).toContain('data-legacy-empty');
    expect(html).toContain('No legacy/self-attested counters are available for this address.');
    expect(html).toContain('data-legacy-category-records="0"');
    expect(metricValue(html, 'countedCompletions')).toBe('0');
    expect(metricValue(html, 'distinctCounterparties')).toBe('0');
  });

  it('keeps legacy attestation records out of verified counts', () => {
    const data = loadData('legacyOnly');
    const html = render(readyState(data));

    expect(html).toContain('data-empty="false"');
    expect(html).toContain('data-legacy-category-records="3"');
    expect(html).toContain(
      'Legacy attestations recorded in the paid-history summary (kept separate, never counted):',
    );
    expect(metricValue(html, 'countedCompletions')).toBe('0');
    expect(metricValue(html, 'distinctCounterparties')).toBe('0');
    expect(legacyMetricValue(html, 'fulfilled')).toBe('3');
    expect(legacyMetricValue(html, 'total')).toBe('3');
  });

  it('shows aggregate rejection diagnostics without exposing private records', () => {
    const data = loadData('rejected');
    const html = render(readyState(data));

    expect(html).toContain('data-uncertainty-level="moderate"');
    expect(html).toContain('data-limitation="rejected_records_present"');
    expect(html).toContain('data-diagnostics');
    expect(html).toContain('Input records: 6 - Accepted: 2 - Rejected: 4');
    expect(html).toContain('data-rejection-reason="self_dealing"');
    expect(html).toContain('Self-dealing (same address): 4');
    expect(html).not.toContain('pactId');
    expect(html).not.toContain('counterpartyAddress');
  });

  it('flags a server-marked stale snapshot and uses the projection timestamp', () => {
    const data = loadData('eligible', {
      projection: true,
      stale: true,
      projectedAt: '2026-12-19T11:00:00.000Z',
    });
    const html = render(readyState(data));

    expect(html).toContain('data-stale="true"');
    expect(html).toContain('data-freshness-badge');
    expect(html).toContain('Stale snapshot');
    expect(html).toContain('data-state-banner="stale"');
    expect(html).toContain('This profile snapshot may be stale.');
    expect(html).toContain('The server marked this snapshot as behind the latest projection.');
    expect(html).toContain('PACT-119 projection (projectedAt)');
    expect(html).toContain('Projected at');
    expect(html).toContain('2026-12-19 11:00 UTC');
    expect(html).toContain('data-uncertainty-source="server"');
    expect(html).toContain('Uncertainty supplied by the server PACT-119 projection.');
  });

  it('flags age-based staleness only after the 24-hour boundary', () => {
    const data = loadData('eligible', {
      projection: true,
      stale: false,
      projectedAt: FIXTURE_SELLER_PROFILE_NOW,
    });
    const exactBoundary = new Date(NOW.getTime() + SELLER_PROFILE_STALE_AFTER_MS);
    const freshHtml = render(readyState(data), exactBoundary);
    expect(freshHtml).toContain('data-stale="false"');
    expect(freshHtml).not.toContain('data-state-banner="stale"');
    expect(freshHtml).toContain('1 day old');

    const staleHtml = render(readyState(data), new Date(exactBoundary.getTime() + 1));
    expect(staleHtml).toContain('data-stale="true"');
    expect(staleHtml).toContain('data-state-banner="stale"');
    expect(staleHtml).toContain('The snapshot is older than 24 hours (1 day old).');
    expect(staleHtml).toContain('Refresh before relying on these counts.');
  });

  it('renders refresh-failure and refreshing states while keeping the last snapshot visible', () => {
    const data = loadData('eligible');
    const html = render(
      readyState(data, {
        refreshError: {
          message: 'The seller profile service is temporarily unavailable. Try again.',
          code: 'SERVER',
          retryable: true,
        },
      }),
    );
    expect(html).toContain('data-state-banner="refresh-error"');
    expect(html).toContain('role="alert"');
    expect(html).toContain('Refresh failed.');
    expect(html).toContain('The seller profile service is temporarily unavailable. Try again.');
    expect(html).toContain('Showing the last loaded profile.');
    expect(html).toContain('Error code: SERVER.');
    expect(html).toContain('Retry refresh');
    expect(html).toContain('Dismiss');
    expect(metricValue(html, 'countedCompletions')).toBe('4');

    const refreshingHtml = render(readyState(data, { refreshing: true }));
    expect(refreshingHtml).toContain('Refreshing...');
    expect(refreshingHtml).toContain('disabled=""');
  });

  it('keeps verified counts visible when legacy counters fail to load', () => {
    const data = loadData(
      'eligible',
      {},
      { legacy: null, legacyError: 'Legacy attestation service is unreachable.' },
    );
    const html = render(readyState(data));

    expect(metricValue(html, 'countedCompletions')).toBe('4');
    expect(html).toContain('data-legacy-error');
    expect(html).toContain('Legacy data could not be loaded.');
    expect(html).toContain('Verified paid-history counts above are unaffected.');
    expect(html).toContain('Legacy attestation service is unreachable.');
    expect(html).not.toContain('data-legacy-counters');
    expect(html).not.toContain('data-legacy-empty');
  });

  it('renders legacy counters only inside the visually distinct legacy section', () => {
    const data = loadData('eligible');
    const html = render(readyState(data));
    const legacyIndex = html.indexOf('data-source="legacy-self-attested"');
    const verifiedIndex = html.indexOf('data-verified-metrics');
    expect(legacyIndex).toBeGreaterThan(-1);
    expect(verifiedIndex).toBeGreaterThan(-1);
    expect(legacyIndex).toBeGreaterThan(verifiedIndex);

    const legacyFragment = html.slice(legacyIndex);
    expect(legacyFragment).toContain('border:1px dashed #d97706');
    expect(legacyFragment).toContain('background:#fffbeb');
    expect(legacyFragment).toContain('Not verified payment history');
    expect(legacyFragment).toContain('never added to the verified paid-history counts above');
    expect(legacyMetricValue(legacyFragment, 'fulfilled')).toBe('5');
    expect(legacyMetricValue(legacyFragment, 'late')).toBe('2');
    expect(legacyMetricValue(legacyFragment, 'breached')).toBe('1');
    expect(legacyMetricValue(legacyFragment, 'total')).toBe('8');
  });

  it('uses wrapping, auto-fit grids and break-anywhere addresses for narrow screens', () => {
    const html = render(readyState(loadData('eligible')));
    expect(html).toContain('minmax(min(220px, 100%), 1fr)');
    expect(html).toContain('minmax(min(300px, 100%), 1fr)');
    expect(html).toContain('minmax(min(140px, 100%), 1fr)');
    expect(html).toContain('flex-wrap:wrap');
    expect(html).toContain('overflow-wrap:anywhere');
    expect(html).toContain('min-width:0');
    expect(html).toContain('max-width:100%');
  });
});
