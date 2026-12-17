import { Suspense, type ReactNode } from 'react';

import {
  experimentalFeatureDisabledMessage,
  isExperimentalFeatureEnabled,
  type ExperimentalFeature,
} from '../lib/experimentalFeatures';
import { ErrorBoundary } from './ErrorBoundary';

/**
 * Explicit, accessible disabled state for an experimental entrypoint
 * (Issue #401). Rendered instead of the feature itself, so reaching the
 * entrypoint in a production-default build explains what is off and how to
 * enable it — without loading the feature's modules or starting its
 * workers. Works wallet-disconnected and in narrow layouts: plain text,
 * wraps anywhere, announced via `role="status"`.
 */
export function ExperimentalDisabledNotice({ feature }: { feature: ExperimentalFeature }) {
  return (
    <div
      className="inline-alert info"
      role="status"
      aria-live="polite"
      data-experimental-feature={feature}
      data-state="disabled"
      style={{ maxWidth: '100%', overflowWrap: 'anywhere' }}
    >
      {experimentalFeatureDisabledMessage(feature)}
    </div>
  );
}

interface ExperimentalFeatureErrorNoticeProps {
  feature: ExperimentalFeature;
  /** Human-readable name of the feature that failed to load. */
  loadingLabel: string;
  error: Error;
  /** Recovery action; defaults to reloading the page. Injectable for tests. */
  onReload?: () => void;
}

/**
 * Contained failure state for a lazily loaded experimental entrypoint.
 *
 * Recovery is a page reload, not an in-place retry: React caches a
 * rejected `React.lazy` payload on the module-level lazy component, so
 * merely clearing the error boundary re-renders the same component and
 * rethrows the same rejection without another load attempt. Reloading
 * drops the cached rejection and fetches the chunk afresh. The rest of
 * the shell (wallet, commitments, payments) keeps working meanwhile.
 */
export function ExperimentalFeatureErrorNotice({
  feature,
  loadingLabel,
  error,
  onReload = () => window.location.reload(),
}: ExperimentalFeatureErrorNoticeProps) {
  return (
    <div
      className="inline-alert warning"
      role="alert"
      data-experimental-feature={feature}
      data-state="error"
      style={{ maxWidth: '100%', overflowWrap: 'anywhere' }}
    >
      <div>
        {loadingLabel} failed to load: {error.message}. Payment and commitment flows are
        unaffected. Reload the page to try loading it again.
      </div>
      <div style={{ marginTop: '8px' }}>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onReload}>
          Reload page
        </button>
      </div>
    </div>
  );
}

interface ExperimentalFeatureGateProps {
  feature: ExperimentalFeature;
  /** Shown while the lazily loaded feature chunk is fetched. */
  loadingLabel: string;
  children: ReactNode;
}

/**
 * Gate for a lazily loaded experimental entrypoint.
 *
 * - Disabled (production default): renders only the disabled notice; the
 *   children — and therefore the dynamic `import()` behind a `React.lazy`
 *   child — are never rendered, so no feature code, worker, or service
 *   worker starts.
 * - Enabled: renders the children behind an accessible loading state and an
 *   error boundary, so a chunk that fails to load degrades to a contained,
 *   diagnosable alert (with a page-reload recovery, since a rejected lazy
 *   import cannot be retried in place) instead of taking down the payment
 *   shell.
 */
export function ExperimentalFeatureGate({
  feature,
  loadingLabel,
  children,
}: ExperimentalFeatureGateProps) {
  if (!isExperimentalFeatureEnabled(feature)) {
    return <ExperimentalDisabledNotice feature={feature} />;
  }

  return (
    <ErrorBoundary
      fallback={({ error }) => (
        <ExperimentalFeatureErrorNotice
          feature={feature}
          loadingLabel={loadingLabel}
          error={error}
        />
      )}
    >
      <Suspense
        fallback={
          <div
            className="inline-alert info"
            role="status"
            aria-live="polite"
            data-experimental-feature={feature}
            data-state="loading"
          >
            Loading {loadingLabel}…
          </div>
        }
      >
        {children}
      </Suspense>
    </ErrorBoundary>
  );
}
