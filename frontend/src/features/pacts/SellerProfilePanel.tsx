import { useEffect, useMemo, useReducer, useRef } from 'react';
import type { ReactNode } from 'react';
import {
  createHttpSellerProfileTransport,
  normalizeSellerAddress,
  type SellerProfileTransport,
} from './sellerProfileApi';
import {
  buildSellerProfileViewModel,
  type SellerProfileMetric,
  type SellerProfileViewModel,
} from './sellerProfilePresentation';
import { SELLER_PROFILE_CONTRACT_VERSION } from './sellerProfileTypes';
import {
  initialSellerProfileState,
  sellerProfileReducer,
  type SellerProfileViewState,
} from './sellerProfileWorkflow';

export interface SellerProfilePanelProps {
  /**
   * Public seller address to look up. When `null` or blank (no lookup address and
   * no connected wallet), the panel shows the explicit wallet-disconnected guidance.
   */
  address: string | null;
  /** Injectable transport for tests/fixtures; defaults to the public HTTP transport. */
  transport?: SellerProfileTransport;
  /** Injectable clock used for freshness and staleness display. */
  now?: () => Date;
}

const cardStyle = {
  background: 'var(--surface, #ffffff)',
  border: '1px solid var(--border, #e2e8f0)',
  borderRadius: '14px',
  padding: '16px',
  display: 'grid',
  gap: '12px' as const,
  minWidth: 0,
};

const buttonStyle = {
  padding: '9px 14px',
  borderRadius: '9px',
  border: '1px solid var(--border, #cbd5e1)',
  background: 'var(--surface, #ffffff)',
  color: 'var(--text-primary, #0f172a)',
  fontWeight: 700,
  fontSize: '13px',
  cursor: 'pointer',
};

const primaryButtonStyle = {
  ...buttonStyle,
  border: 'none',
  background: 'linear-gradient(135deg, #1e1b4b, #4338ca)',
  color: '#ffffff',
};

const badgeStyle = (color: string) => ({
  display: 'inline-flex',
  alignItems: 'center',
  padding: '2px 8px',
  borderRadius: '999px',
  fontSize: '11px',
  fontWeight: 700,
  background: `${color}1a`,
  color,
  border: `1px solid ${color}55`,
});

const smallTextStyle = {
  margin: 0,
  fontSize: '12px',
  color: 'var(--text-secondary, #64748b)',
};

const bannerStyle = (background: string, border: string, color: string) => ({
  padding: '10px 12px',
  borderRadius: '10px',
  border: `1px solid ${border}`,
  background,
  color,
  fontSize: '13px',
  overflowWrap: 'anywhere' as const,
});

const metricGridStyle = {
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'grid',
  gap: '10px',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))',
};

function SectionCard({ children, section }: { children: ReactNode; section: string }) {
  return (
    <div style={cardStyle} data-section={section}>
      {children}
    </div>
  );
}

function MetricGrid({ items }: { items: readonly SellerProfileMetric[] }) {
  return (
    <ul style={metricGridStyle} data-verified-metrics>
      {items.map((item) => (
        <li
          key={item.key}
          data-metric={item.key}
          style={{
            border: '1px solid var(--border, #e2e8f0)',
            borderRadius: '10px',
            padding: '12px',
            display: 'grid',
            gap: '4px',
            minWidth: 0,
            overflowWrap: 'anywhere',
            background: 'var(--surface-muted, #f8fafc)',
          }}
        >
          <span
            style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text-secondary, #475569)' }}
          >
            {item.label}
          </span>
          <strong style={{ fontSize: '26px', lineHeight: 1.1 }}>{item.value}</strong>
          <span style={{ fontSize: '11px', color: 'var(--text-secondary, #64748b)' }}>
            {item.hint}
          </span>
        </li>
      ))}
    </ul>
  );
}

function LegacySection({ view }: { view: SellerProfileViewModel }) {
  const counters = view.legacy.counters;
  const rows = counters
    ? [
        { key: 'fulfilled', label: 'Legacy fulfilled', value: counters.fulfilled },
        { key: 'late', label: 'Legacy late', value: counters.late },
        { key: 'breached', label: 'Legacy breached', value: counters.breached },
        { key: 'total', label: 'Legacy total', value: counters.total },
      ]
    : [];

  return (
    <section
      aria-label="Legacy self-attested reputation - not verified payment history"
      data-source="legacy-self-attested"
      data-section="legacy"
      style={{
        background: '#fffbeb',
        color: '#78350f',
        border: '1px dashed #d97706',
        borderRadius: '14px',
        padding: '16px',
        display: 'grid',
        gap: '10px',
        minWidth: 0,
        maxWidth: '100%',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '8px',
          justifyContent: 'space-between',
          alignItems: 'center',
        }}
      >
        <h4 style={{ margin: 0 }}>Legacy / self-attested reputation</h4>
        <span style={badgeStyle('#b45309')} data-legacy-badge>
          Not verified payment history
        </span>
      </div>
      <p style={{ margin: 0, fontSize: '13px' }}>
        Legacy issuer attestations and legacy outcome counters are self-attested. They are shown
        separately and are never added to the verified paid-history counts above.
      </p>
      <p
        style={{ margin: 0, fontSize: '12px' }}
        data-legacy-category-records={view.legacyCategoryRecords}
      >
        Legacy attestations recorded in the paid-history summary (kept separate, never counted):{' '}
        <strong>{view.legacyCategoryRecords}</strong>.
      </p>
      {view.legacy.error && (
        <div role="status" data-legacy-error style={bannerStyle('#fff7ed', '#f59e0b', '#7c2d12')}>
          <strong>Legacy data could not be loaded.</strong> Verified paid-history counts above are
          unaffected. {view.legacy.error}
        </div>
      )}
      {counters ? (
        <dl
          style={{
            display: 'grid',
            gap: '10px',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(140px, 100%), 1fr))',
            margin: 0,
          }}
          data-legacy-counters
        >
          {rows.map((row) => (
            <div
              key={row.key}
              data-legacy-metric={row.key}
              style={{
                border: '1px dashed #f59e0b',
                borderRadius: '10px',
                padding: '10px',
                background: '#fffdf5',
                minWidth: 0,
                overflowWrap: 'anywhere',
              }}
            >
              <dt style={{ fontSize: '12px', fontWeight: 700 }}>{row.label}</dt>
              <dd style={{ margin: '2px 0 0', fontSize: '24px', fontWeight: 800 }}>{row.value}</dd>
            </div>
          ))}
        </dl>
      ) : !view.legacy.error ? (
        <p style={{ margin: 0, fontSize: '13px' }} data-legacy-empty>
          No legacy/self-attested counters are available for this address.
        </p>
      ) : null}
    </section>
  );
}

export interface SellerProfileViewProps {
  state: SellerProfileViewState;
  /** Clock used to compute freshness/staleness. Injectable for deterministic tests. */
  now?: Date;
  onRetryLoad?: () => void;
  // When `now` is omitted, freshness is evaluated against the snapshot's own
  // fetchedAt timestamp, so rendering stays deterministic and impure clock reads
  // stay out of render. Callers wanting wall-clock staleness (the stateful panel
  // or tests) pass `now` explicitly.
  onRefresh?: () => void;
  onDismissRefreshError?: () => void;
}

/**
 * Presentational seller profile view with explicit wallet-disconnected, loading,
 * empty, error, stale and refresh-failure states. Exported separately so every
 * state can be SSR-tested without a DOM or network.
 */
export function SellerProfileView({
  state,
  now,
  onRetryLoad,
  onRefresh,
  onDismissRefreshError,
}: SellerProfileViewProps) {
  const wrapperStyle = {
    display: 'grid',
    gap: '14px',
    width: '100%',
    maxWidth: '100%',
    minWidth: 0,
  } as const;

  if (state.phase === 'wallet_disconnected') {
    return (
      <section
        aria-label="Seller profile and sample size"
        data-contract={SELLER_PROFILE_CONTRACT_VERSION}
        data-state="wallet-disconnected"
        style={wrapperStyle}
      >
        <div style={cardStyle} role="status" aria-live="polite">
          <h3 style={{ margin: 0 }}>Seller profile</h3>
          <p style={{ margin: 0, color: 'var(--text-secondary, #475569)' }}>
            Connect a wallet or enter a seller address to load a public seller profile.
          </p>
          <p style={smallTextStyle}>
            Verified paid-history counts, sample-size eligibility, limitations and legacy data are
            presented separately. Public profiles never expose private pact terms.
          </p>
        </div>
      </section>
    );
  }

  if (state.phase === 'loading') {
    return (
      <section
        aria-label="Seller profile and sample size"
        data-contract={SELLER_PROFILE_CONTRACT_VERSION}
        data-state="loading"
        style={wrapperStyle}
      >
        <div style={cardStyle} role="status" aria-live="polite" aria-busy="true">
          <h3 style={{ margin: 0 }}>Seller profile</h3>
          <p style={{ margin: 0 }}>
            Loading seller profile for{' '}
            <span
              style={{ fontFamily: 'monospace', overflowWrap: 'anywhere', wordBreak: 'break-word' }}
            >
              {state.address}
            </span>
            ...
          </p>
          <p style={smallTextStyle}>
            Checking policy-verified paid history and legacy data separately.
          </p>
        </div>
      </section>
    );
  }

  if (state.phase === 'error') {
    return (
      <section
        aria-label="Seller profile and sample size"
        data-contract={SELLER_PROFILE_CONTRACT_VERSION}
        data-state="error"
        data-error-code={state.error.code}
        style={wrapperStyle}
      >
        <div style={cardStyle} role="alert">
          <h3 style={{ margin: 0 }}>Could not load seller profile</h3>
          <p style={{ margin: 0 }}>{state.error.message}</p>
          <p style={{ margin: 0, fontSize: '13px', overflowWrap: 'anywhere' }}>
            Address:{' '}
            <span style={{ fontFamily: 'monospace', wordBreak: 'break-word' }}>
              {state.address}
            </span>
          </p>
          <p style={{ margin: 0, fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>
            Error code: {state.error.code}
          </p>
          {state.error.retryable && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              <button type="button" style={primaryButtonStyle} onClick={onRetryLoad}>
                Retry
              </button>
            </div>
          )}
        </div>
      </section>
    );
  }

  const referenceNow = now ?? Date.parse(state.data.profile.freshness.fetchedAt);
  const view = buildSellerProfileViewModel(state.data, referenceNow);
  const uncertaintyColor =
    view.uncertainty.level === 'low'
      ? '#0f766e'
      : view.uncertainty.level === 'moderate'
        ? '#b45309'
        : '#b91c1c';

  return (
    <section
      aria-label="Seller profile and sample size"
      data-contract={view.contractVersion}
      data-state="ready"
      data-stale={view.freshness.isStale ? 'true' : 'false'}
      data-empty={view.isEmpty ? 'true' : 'false'}
      data-eligible={view.eligible ? 'true' : 'false'}
      data-uncertainty-level={view.uncertainty.level}
      data-uncertainty-source={view.uncertainty.source}
      data-policy-version={view.policyVersion}
      style={wrapperStyle}
    >
      <div style={cardStyle}>
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '10px',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
          }}
        >
          <div style={{ minWidth: 0, flex: '1 1 240px' }}>
            <h3 style={{ margin: 0 }}>Seller profile</h3>
            <p
              style={{
                margin: '6px 0 0',
                fontFamily: 'monospace',
                fontSize: '12px',
                overflowWrap: 'anywhere',
                wordBreak: 'break-word',
              }}
              data-seller-subject
            >
              {view.subject}
            </p>
            <p style={{ ...smallTextStyle, marginTop: '4px' }}>
              Policy {view.policyVersion} - aggregate paid history only
            </p>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            <span style={badgeStyle(view.eligible ? '#15803d' : '#b45309')} data-eligibility-badge>
              {view.eligibilityLabel}
            </span>
            <span style={badgeStyle(uncertaintyColor)} data-uncertainty-badge>
              {view.uncertainty.label}
            </span>
            {view.freshness.isStale && (
              <span style={badgeStyle('#b45309')} data-freshness-badge>
                Stale snapshot
              </span>
            )}
            <button
              type="button"
              style={buttonStyle}
              onClick={onRefresh}
              disabled={state.refreshing}
              aria-label="Refresh seller profile"
            >
              {state.refreshing ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>
        </div>

        {view.freshness.isStale && (
          <div
            role="status"
            aria-live="polite"
            data-state-banner="stale"
            style={bannerStyle('#fffbeb', '#fde68a', '#92400e')}
          >
            <strong>This profile snapshot may be stale.</strong> {view.freshness.staleReason}{' '}
            Refresh before relying on these counts.
          </div>
        )}

        {state.refreshError && (
          <div
            role="alert"
            data-state-banner="refresh-error"
            style={{
              ...bannerStyle('#fef2f2', '#fecaca', '#991b1b'),
              display: 'grid',
              gap: '8px',
            }}
          >
            <div>
              <strong>Refresh failed.</strong> {state.refreshError.message} Showing the last loaded
              profile. Error code: {state.refreshError.code}.
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              <button
                type="button"
                style={{ ...primaryButtonStyle, padding: '6px 10px' }}
                onClick={onRefresh}
              >
                Retry refresh
              </button>
              <button
                type="button"
                style={{ ...buttonStyle, padding: '6px 10px' }}
                onClick={onDismissRefreshError}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {view.isEmpty && view.emptyDetail && (
          <div
            role="status"
            data-state-banner="empty"
            style={bannerStyle('#f8fafc', '#e2e8f0', '#334155')}
          >
            <strong>No verified paid history yet.</strong> {view.emptyDetail}
          </div>
        )}
      </div>

      <div
        style={{
          display: 'grid',
          gap: '14px',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(300px, 100%), 1fr))',
          minWidth: 0,
        }}
      >
        <SectionCard section="eligibility">
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '8px',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <h4 style={{ margin: 0 }}>Sample-size eligibility</h4>
            <span style={badgeStyle(view.eligible ? '#15803d' : '#b45309')}>
              {view.eligibilityLabel}
            </span>
          </div>
          <p style={{ margin: 0, fontSize: '13px' }}>{view.eligibilityDetail}</p>
          <dl style={{ display: 'grid', gap: '8px', margin: 0, fontSize: '13px' }}>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: '6px',
                justifyContent: 'space-between',
              }}
            >
              <dt>Counted qualifying completions</dt>
              <dd style={{ margin: 0, fontWeight: 700 }}>
                {view.threshold.completionsCounted} / minimum {view.threshold.completionsMinimum}
              </dd>
            </div>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: '6px',
                justifyContent: 'space-between',
              }}
            >
              <dt>Distinct clients counted</dt>
              <dd style={{ margin: 0, fontWeight: 700 }}>
                {view.threshold.distinctCounted} / minimum {view.threshold.distinctMinimum}
              </dd>
            </div>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: '6px',
                justifyContent: 'space-between',
              }}
            >
              <dt>Counted per client cap</dt>
              <dd style={{ margin: 0, fontWeight: 700 }}>
                at most {view.threshold.capPerClient} per client
              </dd>
            </div>
          </dl>
          {!view.eligible && view.eligibilityReasons.length > 0 && (
            <ul
              data-eligibility-reasons
              style={{
                margin: 0,
                paddingLeft: '18px',
                display: 'grid',
                gap: '4px',
                fontSize: '13px',
              }}
            >
              {view.eligibilityReasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          )}
        </SectionCard>

        <SectionCard section="repeated-clients">
          <h4 style={{ margin: 0 }}>Repeated clients and per-client cap</h4>
          <p style={{ margin: 0, fontSize: '13px' }}>{view.capExplanation}</p>
          <dl style={{ display: 'grid', gap: '8px', margin: 0, fontSize: '13px' }}>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: '6px',
                justifyContent: 'space-between',
              }}
            >
              <dt>Maximum counted per client</dt>
              <dd style={{ margin: 0, fontWeight: 700 }}>{view.threshold.capPerClient}</dd>
            </div>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: '6px',
                justifyContent: 'space-between',
              }}
            >
              <dt>Qualifying pacts excluded by cap</dt>
              <dd style={{ margin: 0, fontWeight: 700 }}>{view.threshold.excludedByCap}</dd>
            </div>
          </dl>
          <p style={smallTextStyle}>
            Only the first {view.threshold.capPerClient} qualifying pacts per client enter the
            counted totals. Extra pacts with the same client remain recorded but do not help meet
            either threshold.
          </p>
        </SectionCard>

        <div style={{ ...cardStyle, gridColumn: '1 / -1' }} data-section="verified-counts">
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '8px',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <h4 style={{ margin: 0 }}>Verified paid-history counts</h4>
            <span style={badgeStyle('#0f766e')}>Policy {view.policyVersion}</span>
          </div>
          <p style={smallTextStyle}>
            Counts that passed paid-history policy validation. These are settlement outcomes, not a
            quality rating.
          </p>
          <MetricGrid items={view.counted} />
        </div>

        <SectionCard section="not-counted">
          <h4 style={{ margin: 0 }}>Not counted as completions</h4>
          <ul
            style={{
              listStyle: 'none',
              margin: 0,
              padding: 0,
              display: 'grid',
              gap: '8px',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(140px, 100%), 1fr))',
            }}
          >
            {view.uncounted.map((item) => (
              <li
                key={item.key}
                data-category={item.key}
                style={{
                  border: '1px solid var(--border, #e2e8f0)',
                  borderRadius: '10px',
                  padding: '10px',
                  display: 'grid',
                  gap: '2px',
                  minWidth: 0,
                  overflowWrap: 'anywhere',
                }}
              >
                <span style={{ fontSize: '12px', fontWeight: 700 }}>{item.label}</span>
                <strong style={{ fontSize: '22px' }}>{item.value}</strong>
              </li>
            ))}
          </ul>
          <p style={smallTextStyle}>
            Refunds, unresolved disputes and cancellations are recorded as outcomes but never count
            as qualifying completions.
          </p>
        </SectionCard>

        <SectionCard section="uncertainty-limitations">
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '8px',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <h4 style={{ margin: 0 }}>Uncertainty and limitations</h4>
            <span style={badgeStyle(uncertaintyColor)}>{view.uncertainty.label}</span>
          </div>
          <p style={{ margin: 0, fontSize: '13px' }}>{view.uncertainty.description}</p>
          <p style={smallTextStyle}>
            {view.uncertainty.source === 'server'
              ? 'Uncertainty supplied by the server PACT-119 projection.'
              : 'Uncertainty derived from the paid-history summary using the documented PACT-119 rules.'}
          </p>
          <ul
            data-limitations
            style={{
              margin: 0,
              paddingLeft: '18px',
              display: 'grid',
              gap: '6px',
              fontSize: '13px',
            }}
          >
            {view.limitations.map((item) => (
              <li key={item.code} data-limitation={item.code}>
                <strong>{item.label}:</strong> {item.detail}
              </li>
            ))}
          </ul>
          <div
            data-diagnostics
            style={{
              fontSize: '12px',
              color: 'var(--text-secondary, #64748b)',
              borderTop: '1px solid var(--border, #e2e8f0)',
              paddingTop: '10px',
              display: 'grid',
              gap: '4px',
              overflowWrap: 'anywhere',
            }}
          >
            <strong>Diagnostics (aggregate only)</strong>
            <span>
              Input records: {view.diagnostics.inputRecords} - Accepted:{' '}
              {view.diagnostics.acceptedRecords} - Rejected: {view.diagnostics.rejectedRecords} -
              Duplicate records ignored: {view.diagnostics.duplicateRecordsIgnored}
            </span>
            {view.diagnostics.rejectionReasons.length > 0 && (
              <ul style={{ margin: 0, paddingLeft: '18px' }}>
                {view.diagnostics.rejectionReasons.map((row) => (
                  <li key={row.reason} data-rejection-reason={row.reason}>
                    {row.label}: {row.count}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </SectionCard>

        <SectionCard section="freshness">
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '8px',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <h4 style={{ margin: 0 }}>Freshness</h4>
            <span style={badgeStyle(view.freshness.isStale ? '#b45309' : '#15803d')}>
              {view.freshness.isStale ? 'Stale' : 'Fresh'}
            </span>
          </div>
          <dl style={{ display: 'grid', gap: '8px', margin: 0, fontSize: '13px' }}>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: '6px',
                justifyContent: 'space-between',
              }}
            >
              <dt>{view.freshness.timestampLabel}</dt>
              <dd style={{ margin: 0, fontWeight: 700 }}>{view.freshness.timestampDisplay}</dd>
            </div>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: '6px',
                justifyContent: 'space-between',
              }}
            >
              <dt>Timestamp source</dt>
              <dd style={{ margin: 0, fontWeight: 700, textAlign: 'right' }}>
                {view.freshness.sourceLabel}
              </dd>
            </div>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: '6px',
                justifyContent: 'space-between',
              }}
            >
              <dt>Age</dt>
              <dd style={{ margin: 0, fontWeight: 700 }}>{view.freshness.ageLabel} old</dd>
            </div>
          </dl>
          <p style={smallTextStyle}>{view.freshness.detail}</p>
          <p style={smallTextStyle}>
            Snapshots older than 24 hours or marked stale by the server are flagged before you rely
            on them.
          </p>
        </SectionCard>
      </div>

      <LegacySection view={view} />

      <p style={smallTextStyle} data-privacy-note>
        {view.privacyNote}
      </p>
    </section>
  );
}

/**
 * Controller wiring the HTTP/fixture transport into the pure seller-profile workflow.
 */
export default function SellerProfilePanel({ address, transport, now }: SellerProfilePanelProps) {
  const transportImpl = useMemo(() => transport ?? createHttpSellerProfileTransport(), [transport]);
  const normalizedAddress = normalizeSellerAddress(address ?? '') || null;
  const [state, dispatch] = useReducer(
    sellerProfileReducer,
    normalizedAddress,
    initialSellerProfileState,
  );
  const abortRef = useRef<AbortController | null>(null);

  const load = (targetAddress: string | null) => {
    const normalized = normalizeSellerAddress(targetAddress ?? '');
    if (!normalized) {
      abortRef.current?.abort();
      dispatch({ type: 'WALLET_DISCONNECTED' });
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    dispatch({ type: 'LOAD_STARTED', address: normalized });

    let request: ReturnType<SellerProfileTransport['fetchProfile']>;
    try {
      request = transportImpl.fetchProfile(normalized, controller.signal);
    } catch (error: unknown) {
      if (!controller.signal.aborted) {
        dispatch({ type: 'LOAD_FAILED', address: normalized, error });
      }
      return;
    }
    request
      .then((data) => {
        if (!controller.signal.aborted) {
          dispatch({ type: 'LOAD_SUCCEEDED', address: normalized, data });
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          dispatch({ type: 'LOAD_FAILED', address: normalized, error });
        }
      });
  };

  useEffect(() => {
    if (!normalizedAddress) {
      abortRef.current?.abort();
      dispatch({ type: 'WALLET_DISCONNECTED' });
      return;
    }
    load(normalizedAddress);
    return () => {
      abortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [normalizedAddress, transportImpl]);

  const handleRetry = () => load(normalizedAddress);
  const handleRefresh = () => load(normalizedAddress);

  return (
    <SellerProfileView
      state={state}
      now={now ? now() : undefined}
      onRetryLoad={handleRetry}
      onRefresh={handleRefresh}
      onDismissRefreshError={() => dispatch({ type: 'DISMISS_REFRESH_ERROR' })}
    />
  );
}
