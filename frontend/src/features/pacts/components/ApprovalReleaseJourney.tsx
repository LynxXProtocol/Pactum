import React from 'react';
import { formatTokenAmount } from '../canonicalIntent';
import { useApprovalReleaseJourney } from '../useApprovalReleaseJourney';
import { useMobileWalletReturn } from '../useMobileTouchSupport';
import type {
  Network,
  PactApprovalDataSource,
  PayoutReleaseGateway,
  PayoutWarningSeverity,
} from '../approvalTypes';

export interface ApprovalReleaseJourneyProps {
  readonly pactId: string;
  readonly connectedAddress: string | null;
  readonly connectedNetwork: Network;
  readonly dataSource: PactApprovalDataSource;
  readonly gateway: PayoutReleaseGateway;
  readonly onConnectWallet?: () => void;
  readonly maxStalenessMs?: number;
}

function shortHash(value: string): string {
  if (value.length <= 16) return value;
  return `${value.slice(0, 8)}…${value.slice(-8)}`;
}

function warningStyle(severity: PayoutWarningSeverity): React.CSSProperties {
  if (severity === 'critical') {
    return { background: '#fef2f2', border: '1px solid #fca5a5', color: '#991b1b' };
  }
  if (severity === 'warning') {
    return { background: '#fffbeb', border: '1px solid #fcd34d', color: '#92400e' };
  }
  return { background: '#eff6ff', border: '1px solid #93c5fd', color: '#1e40af' };
}

/**
 * Accessible, responsive Approval & Payment-Release Journey (#503).
 *
 * Displays the delivered revision, exact payout preview with warnings,
 * canonical pre-sign intent, and explicit handling for loading, empty,
 * wallet-disconnected, unauthorized, stale, disputed, changed, failed,
 * and confirmed states.
 */
export const ApprovalReleaseJourney: React.FC<ApprovalReleaseJourneyProps> = ({
  pactId,
  connectedAddress,
  connectedNetwork,
  dataSource,
  gateway,
  onConnectWallet,
  maxStalenessMs,
}) => {
  const {
    state,
    refresh,
    openIntentReview,
    cancelIntentReview,
    confirmAndRelease,
    retryRelease,
  } = useApprovalReleaseJourney({
    pactId,
    connectedAddress,
    connectedNetwork,
    dataSource,
    gateway,
    maxStalenessMs,
  });

  // Preserve an active `signing` operation when the mobile wallet returns:
  // invoking destructive `refresh()` mid-flight would dispatch LOAD_START,
  // clearing `intent` and discarding RELEASE_RESULT when executeRelease() settles.
  // Disconnected and stale-return banners still surface via useMobileWalletReturn.
  const { walletReturn, dismissWalletReturn } = useMobileWalletReturn({
    activePendingAction: state.status === 'signing' ? 'release_signing' : null,
    walletConnected: Boolean(connectedAddress),
    onReturnReconcile: () => {
      if (state.status === 'signing') {
        return true;
      }
      return refresh();
    },
    staleAfterMs: maxStalenessMs,
  });

  const containerStyle: React.CSSProperties = {
    maxWidth: '42rem',
    width: '100%',
    margin: '0 auto',
    padding: '1rem',
    borderRadius: '12px',
    border: '1px solid #e2e8f0',
    background: '#ffffff',
    color: '#0f172a',
    display: 'flex',
    flexDirection: 'column',
    gap: '1rem',
    boxSizing: 'border-box',
  };

  const buttonPrimary: React.CSSProperties = {
    padding: '0.625rem 1rem',
    borderRadius: '8px',
    border: 'none',
    background: '#1d4ed8',
    color: '#ffffff',
    fontWeight: 600,
    cursor: 'pointer',
    minHeight: '44px',
  };

  const buttonSecondary: React.CSSProperties = {
    padding: '0.625rem 1rem',
    borderRadius: '8px',
    border: '1px solid #cbd5e1',
    background: '#f8fafc',
    color: '#0f172a',
    fontWeight: 600,
    cursor: 'pointer',
    minHeight: '44px',
  };

  return (
    <section
      aria-labelledby="pact-approval-heading"
      style={containerStyle}
      data-testid="approval-release-journey"
      data-status={state.status}
    >
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
        <div>
          <h2 id="pact-approval-heading" style={{ margin: 0, fontSize: '1.125rem' }}>
            Review &amp; Release Payment
          </h2>
          <p style={{ margin: '0.25rem 0 0', fontSize: '0.8125rem', color: '#475569' }}>
            Pact <code>{pactId}</code> · Network <strong>{connectedNetwork}</strong>
          </p>
        </div>
        <button type="button" onClick={() => void refresh()} style={buttonSecondary}>
          Refresh
        </button>
      </header>

      <div role="status" aria-live="polite" style={{ fontSize: '0.875rem' }}>
        {walletReturn.message && (
          <div
            role={walletReturn.status === 'returned_reconciling' ? 'status' : 'alert'}
            data-wallet-return-status={walletReturn.status}
            style={{
              padding: '0.75rem',
              marginBottom: '0.5rem',
              borderRadius: '8px',
              background: walletReturn.status === 'returned_reconciling' ? '#eff6ff' : '#fffbeb',
              border: `1px solid ${walletReturn.status === 'returned_reconciling' ? '#93c5fd' : '#fcd34d'}`,
              color: walletReturn.status === 'returned_reconciling' ? '#1e40af' : '#92400e',
            }}
          >
            <p style={{ margin: '0 0 0.5rem' }}>{walletReturn.message}</p>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              {walletReturn.status === 'returned_disconnected' && onConnectWallet && (
                <button type="button" onClick={onConnectWallet} style={buttonPrimary}>
                  Reconnect Wallet
                </button>
              )}
              {(walletReturn.status === 'returned_stale' || walletReturn.status === 'failed') && (
                <button type="button" onClick={() => void refresh()} style={buttonPrimary}>
                  Refresh Latest State
                </button>
              )}
              <button type="button" onClick={dismissWalletReturn} style={buttonSecondary}>
                Dismiss
              </button>
            </div>
          </div>
        )}
        {state.status === 'loading' && <p>Loading delivered revision and payout preview…</p>}

        {state.status === 'empty' && (
          <div style={{ padding: '0.75rem', borderRadius: '8px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
            <strong>No delivery submitted yet.</strong> Payment release becomes available once the seller submits a revision.
          </div>
        )}

        {state.status === 'wallet_disconnected' && (
          <div style={{ padding: '0.75rem', borderRadius: '8px', background: '#fffbeb', border: '1px solid #fcd34d' }}>
            <p style={{ margin: '0 0 0.5rem' }}>
              Connect the buyer wallet to review canonical intent and authorize payment release.
            </p>
            {onConnectWallet && (
              <button type="button" onClick={onConnectWallet} style={buttonPrimary}>
                Connect Wallet
              </button>
            )}
          </div>
        )}

        {state.status === 'unauthorized' && (
          <div role="alert" style={{ padding: '0.75rem', borderRadius: '8px', background: '#fef2f2', border: '1px solid #fca5a5', color: '#991b1b' }}>
            <strong>Authorization blocked:</strong> {state.errorMessage}
          </div>
        )}

        {state.status === 'stale' && (
          <div role="alert" style={{ padding: '0.75rem', borderRadius: '8px', background: '#fffbeb', border: '1px solid #fcd34d', color: '#92400e' }}>
            <p style={{ margin: '0 0 0.5rem' }}>
              <strong>Data is stale.</strong> {state.errorMessage}
            </p>
            <button type="button" onClick={() => void refresh()} style={buttonPrimary}>
              Refresh Latest State
            </button>
          </div>
        )}

        {state.status === 'disputed' && (
          <div role="alert" style={{ padding: '0.75rem', borderRadius: '8px', background: '#fef2f2', border: '1px solid #fca5a5', color: '#991b1b' }}>
            <strong>Pact Disputed / Frozen:</strong> {state.errorMessage}
          </div>
        )}

        {state.status === 'changed' && (
          <div role="alert" style={{ padding: '0.75rem', borderRadius: '8px', background: '#fffbeb', border: '1px solid #fcd34d', color: '#92400e' }}>
            <p style={{ margin: '0 0 0.5rem' }}>
              <strong>Revision Changed:</strong> {state.errorMessage}
              {state.observedRevision !== null && ` (Latest revision: #${state.observedRevision})`}
            </p>
            <button type="button" onClick={() => void refresh()} style={buttonPrimary}>
              Load Latest Revision
            </button>
          </div>
        )}

        {state.status === 'failed' && (
          <div role="alert" style={{ padding: '0.75rem', borderRadius: '8px', background: '#fef2f2', border: '1px solid #fca5a5', color: '#991b1b' }}>
            <p style={{ margin: '0 0 0.5rem' }}>
              <strong>Release Failed ({state.errorCode}):</strong> {state.errorMessage}
            </p>
            {state.retryable && state.intent ? (
              <button type="button" onClick={retryRelease} style={buttonPrimary}>
                Retry with Same Intent
              </button>
            ) : (
              <button type="button" onClick={() => void refresh()} style={buttonSecondary}>
                Reload Pact
              </button>
            )}
          </div>
        )}

        {state.status === 'confirmed' && state.confirmation && (
          <div style={{ padding: '0.75rem', borderRadius: '8px', background: '#ecfdf5', border: '1px solid #6ee7b7', color: '#065f46' }}>
            <strong>Payment Released</strong>
            <p style={{ margin: '0.25rem 0 0' }}>
              Revision #{state.confirmation.revision} approved · Tx <code>{shortHash(state.confirmation.txHash)}</code>
              {state.confirmation.idempotentReplay && ' (idempotent replay)'}
            </p>
          </div>
        )}
      </div>

      {state.view?.latestRevision && state.preview && (
        <>
          <div
            aria-label="Delivered revision details"
            style={{ padding: '0.75rem', borderRadius: '8px', background: '#f8fafc', border: '1px solid #e2e8f0' }}
          >
            <h3 style={{ margin: '0 0 0.5rem', fontSize: '0.9375rem' }}>
              Delivered Revision #{state.view.latestRevision.revision}
            </h3>
            {state.view.latestRevision.summary && (
              <p style={{ margin: '0 0 0.5rem', fontSize: '0.875rem' }}>{state.view.latestRevision.summary}</p>
            )}
            <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '0.25rem 0.75rem', fontSize: '0.8125rem' }}>
              <dt style={{ color: '#475569' }}>Content Digest</dt>
              <dd style={{ margin: 0 }}><code>{shortHash(state.view.latestRevision.contentDigest)}</code></dd>
              <dt style={{ color: '#475569' }}>Evidence Digest</dt>
              <dd style={{ margin: 0 }}><code>{shortHash(state.view.latestRevision.evidenceDigest)}</code></dd>
              <dt style={{ color: '#475569' }}>Seller</dt>
              <dd style={{ margin: 0 }}><code>{shortHash(state.view.latestRevision.seller)}</code></dd>
            </dl>
          </div>

          <div
            aria-label="Exact payout preview"
            style={{ padding: '0.75rem', borderRadius: '8px', background: '#f8fafc', border: '1px solid #e2e8f0' }}
          >
            <h3 style={{ margin: '0 0 0.5rem', fontSize: '0.9375rem' }}>Exact Payout Preview</h3>
            <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '0.25rem 0.75rem', fontSize: '0.875rem', fontVariantNumeric: 'tabular-nums' }}>
              <dt style={{ color: '#475569' }}>Gross Escrow</dt>
              <dd style={{ margin: 0, fontWeight: 600 }}>
                {formatTokenAmount(state.preview.grossAmount, state.preview.decimals)} {state.preview.asset.code}
              </dd>
              <dt style={{ color: '#475569' }}>Protocol &amp; Network Fee</dt>
              <dd style={{ margin: 0 }}>
                -{formatTokenAmount(state.preview.feeAmount, state.preview.decimals)} {state.preview.asset.code}
              </dd>
              <dt style={{ fontWeight: 700 }}>Net Seller Payout</dt>
              <dd style={{ margin: 0, fontWeight: 700 }}>
                {formatTokenAmount(state.preview.netSellerPayout, state.preview.decimals)} {state.preview.asset.code}
              </dd>
            </dl>

            <ul style={{ listStyle: 'none', padding: 0, margin: '0.75rem 0 0', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              {state.preview.warnings.map((w) => (
                <li
                  key={w.code}
                  style={{ ...warningStyle(w.severity), padding: '0.5rem 0.75rem', borderRadius: '6px', fontSize: '0.8125rem' }}
                >
                  {w.message}
                </li>
              ))}
            </ul>
          </div>
        </>
      )}

      {state.status === 'ready' && (
        <button type="button" onClick={() => void openIntentReview()} style={buttonPrimary}>
          Review Canonical Intent &amp; Authorize
        </button>
      )}

      {(state.status === 'reviewing_intent' || state.status === 'signing') && state.intent && (
        <div
          aria-label="Canonical signing intent"
          style={{ padding: '0.75rem', borderRadius: '8px', background: '#eff6ff', border: '1px solid #93c5fd' }}
        >
          <h3 style={{ margin: '0 0 0.5rem', fontSize: '0.9375rem' }}>Canonical Intent (Pre-Sign)</h3>
          <dl style={{ margin: '0 0 0.75rem', display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '0.25rem 0.75rem', fontSize: '0.8125rem' }}>
            <dt>Intent Digest</dt>
            <dd style={{ margin: 0 }}><code>{shortHash(state.intent.intentDigest)}</code></dd>
            <dt>Idempotency Key</dt>
            <dd style={{ margin: 0 }}><code>{state.intent.idempotencyKey}</code></dd>
            <dt>Bound Revision</dt>
            <dd style={{ margin: 0 }}>#{state.intent.revision}</dd>
          </dl>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              disabled={state.status === 'signing'}
              onClick={() => void confirmAndRelease()}
              style={buttonPrimary}
            >
              {state.status === 'signing' ? 'Awaiting Signature & Confirmation…' : 'Sign & Release Payment'}
            </button>
            <button
              type="button"
              disabled={state.status === 'signing'}
              onClick={cancelIntentReview}
              style={buttonSecondary}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
};
