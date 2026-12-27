import { publicEnv } from '../../lib/publicEnv';
import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import { resolvePrivateClaimFeatureGate, type PrivateClaimGateStatus } from './privateClaimGate';
import {
  PrivateClaimError,
  assertNoPrivateDisclosure,
  createFixturePrivateClaimTransport,
  formatTtlRemaining,
  isClaimExpired,
  type PrivateClaimTransport,
  type PrivateClaimViewState,
} from './privateClaimModel';

export interface PrivateClaimPresentationPanelProps {
  walletAddress: string | null;
  gateOverride?: PrivateClaimGateStatus;
  transport?: PrivateClaimTransport;
  now?: () => number;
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

const disabledButtonStyle = {
  ...primaryButtonStyle,
  opacity: 0.5,
  cursor: 'not-allowed',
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

const Wrapper = ({ children }: { children: ReactNode }) => (
  <section
    aria-label="Private claim presentation"
    style={{ display: 'grid', gap: '14px', width: '100%', maxWidth: '100%', minWidth: 0 }}
  >
    {children}
  </section>
);

export interface PrivateClaimPresentationViewProps {
  state: PrivateClaimViewState;
  nowMs?: number;
  onPreparePreview?: () => void;
  onRefreshPreview?: () => void;
  onOpenConfirm?: () => void;
  onCancelConfirm?: () => void;
  onConfirmShare?: () => void;
}

/**
 * Pure presentational view covering disabled (gated), wallet-disconnected,
 * loading, empty, error, stale, expired, ready preview, confirm dialog, and
 * receipt states.
 */
export function PrivateClaimPresentationView({
  state,
  nowMs = 0,
  onPreparePreview,
  onRefreshPreview,
  onOpenConfirm,
  onCancelConfirm,
  onConfirmShare,
}: PrivateClaimPresentationViewProps) {
  if (state.phase === 'disabled') {
    return (
      <Wrapper>
        <div style={cardStyle} role="status" data-private-claim-gate="disabled">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '8px',
              flexWrap: 'wrap',
            }}
          >
            <strong style={{ fontSize: '15px' }}>Private-Claim Presentation</strong>
            <span style={badgeStyle('#64748b')}>Disabled — Review Gate</span>
          </div>
          <p style={{ margin: 0, fontSize: '13px', color: 'var(--text-secondary, #475569)' }}>
            {state.reasonMessage}
          </p>
        </div>
      </Wrapper>
    );
  }

  if (state.phase === 'wallet-disconnected') {
    return (
      <Wrapper>
        <div style={cardStyle} role="status" data-private-claim-gate="enabled">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '8px',
              flexWrap: 'wrap',
            }}
          >
            <strong style={{ fontSize: '15px' }}>Private-Claim Presentation</strong>
            <span style={badgeStyle('#b45309')}>Wallet disconnected</span>
          </div>
          <p style={{ margin: 0, fontSize: '13px', color: 'var(--text-secondary, #475569)' }}>
            Connect a compatible Stellar wallet to preview what a private reputation claim proves
            and discloses before sharing.
          </p>
        </div>
      </Wrapper>
    );
  }

  if (state.phase === 'loading') {
    return (
      <Wrapper>
        <div style={cardStyle} role="status" aria-busy="true">
          <strong>Preparing private-claim preview…</strong>
          <p style={{ margin: 0, fontSize: '13px', color: 'var(--text-secondary, #475569)' }}>
            Computing public signal disclosure and expiry window locally without uploading private
            credentials.
          </p>
        </div>
      </Wrapper>
    );
  }

  if (state.phase === 'error') {
    return (
      <Wrapper>
        <div
          style={{ ...cardStyle, border: '1px solid #fca5a5', background: '#fef2f2' }}
          role="alert"
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '8px',
              flexWrap: 'wrap',
            }}
          >
            <strong style={{ color: '#991b1b' }}>Unable to prepare private claim</strong>
            <span style={badgeStyle('#b91c1c')}>Error code: {state.code}</span>
          </div>
          <p style={{ margin: 0, fontSize: '13px', color: '#7f1d1d' }}>{state.message}</p>
          {state.retryable && onPreparePreview && (
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button type="button" style={buttonStyle} onClick={onPreparePreview}>
                Retry preview
              </button>
            </div>
          )}
        </div>
      </Wrapper>
    );
  }

  if (state.phase === 'empty') {
    return (
      <Wrapper>
        <div style={cardStyle} role="status">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '8px',
              flexWrap: 'wrap',
            }}
          >
            <strong style={{ fontSize: '15px' }}>Private-Claim Presentation</strong>
            <span style={badgeStyle('#4338ca')}>Ready to preview</span>
          </div>
          <p style={{ margin: 0, fontSize: '13px', color: 'var(--text-secondary, #475569)' }}>
            No active private claim preview yet. Generate a local preview to inspect the exact claim
            statement, public signals, and expiry before anything is shared.
          </p>
          {onPreparePreview && (
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button type="button" style={primaryButtonStyle} onClick={onPreparePreview}>
                Preview private claim
              </button>
            </div>
          )}
        </div>
      </Wrapper>
    );
  }

  const { preview, confirmOpen, sharing, shareError, receipt } = state;
  const expired = isClaimExpired(preview, nowMs);
  const ttlLabel = formatTtlRemaining(preview.expiresAtMs, nowMs);
  const shareBlocked = expired || preview.stale || sharing;

  return (
    <Wrapper>
      <div style={cardStyle} data-private-claim-gate="enabled">
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '8px',
            flexWrap: 'wrap',
          }}
        >
          <div>
            <strong style={{ fontSize: '15px' }}>Private-Claim Presentation Preview</strong>
            <div style={{ fontSize: '12px', color: 'var(--text-secondary, #475569)' }}>
              Statement: <code>{preview.statementId}</code> · Verifier: {preview.verifierLabel}
            </div>
          </div>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            <span style={badgeStyle(expired ? '#b91c1c' : '#0f766e')}>
              {expired ? 'Expired' : ttlLabel}
            </span>
            {preview.stale && <span style={badgeStyle('#b45309')}>Stale snapshot</span>}
          </div>
        </div>

        {preview.stale && (
          <div
            role="status"
            style={{
              padding: '10px 12px',
              borderRadius: '10px',
              background: '#fffbeb',
              border: '1px solid #fcd34d',
              fontSize: '13px',
              color: '#92400e',
            }}
          >
            This claim preview is based on an older snapshot and may be stale. Refresh the preview
            before sharing.
          </div>
        )}

        {expired && (
          <div
            role="alert"
            style={{
              padding: '10px 12px',
              borderRadius: '10px',
              background: '#fef2f2',
              border: '1px solid #fca5a5',
              fontSize: '13px',
              color: '#991b1b',
            }}
          >
            This claim expired at {new Date(preview.expiresAtMs).toISOString()}. Refresh to generate
            a fresh claim before sharing.
          </div>
        )}

        {shareError && (
          <div
            role="alert"
            style={{
              padding: '10px 12px',
              borderRadius: '10px',
              background: '#fef2f2',
              border: '1px solid #fca5a5',
              fontSize: '13px',
              color: '#991b1b',
            }}
          >
            {shareError}
          </div>
        )}

        {/* What the user proves */}
        <div
          style={{
            padding: '12px',
            borderRadius: '10px',
            background: 'var(--surface-muted, #f8fafc)',
            border: '1px solid var(--border, #e2e8f0)',
            display: 'grid',
            gap: '6px',
          }}
        >
          <strong style={{ fontSize: '13px' }}>What you prove</strong>
          <p style={{ margin: 0, fontSize: '13px', color: 'var(--text-primary, #0f172a)' }}>
            {preview.statementSummary}
          </p>
          <div style={{ fontSize: '12px', color: 'var(--text-secondary, #475569)' }}>
            Expires at: <code>{new Date(preview.expiresAtMs).toISOString()}</code> · Context:{' '}
            <code>{preview.verifierContextId}</code>
          </div>
        </div>

        {/* Public signals disclosed vs kept private */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(240px, 100%), 1fr))',
            gap: '12px',
          }}
        >
          <div
            style={{
              padding: '12px',
              borderRadius: '10px',
              border: '1px solid var(--border, #e2e8f0)',
              display: 'grid',
              gap: '8px',
            }}
          >
            <strong style={{ fontSize: '13px' }}>
              Exact public signals disclosed ({preview.publicSignals.length})
            </strong>
            <ul style={{ margin: 0, paddingLeft: '16px', display: 'grid', gap: '6px' }}>
              {preview.publicSignals.map((sig) => (
                <li key={sig.key} style={{ fontSize: '12px' }}>
                  <strong>{sig.label}</strong> (<code>{sig.key}</code>):{' '}
                  <code style={{ wordBreak: 'break-all' }}>{sig.value}</code>
                  <div style={{ color: 'var(--text-secondary, #475569)' }}>{sig.purpose}</div>
                </li>
              ))}
            </ul>
          </div>

          <div
            style={{
              padding: '12px',
              borderRadius: '10px',
              border: '1px solid var(--border, #e2e8f0)',
              display: 'grid',
              gap: '8px',
            }}
          >
            <strong style={{ fontSize: '13px' }}>Kept private (never disclosed)</strong>
            <ul style={{ margin: 0, paddingLeft: '16px', display: 'grid', gap: '6px' }}>
              {preview.keptPrivate.map((item) => (
                <li
                  key={item}
                  style={{ fontSize: '12px', color: 'var(--text-secondary, #475569)' }}
                >
                  {item}
                </li>
              ))}
            </ul>
          </div>
        </div>

        {receipt && (
          <div
            role="status"
            style={{
              padding: '10px 12px',
              borderRadius: '10px',
              background: '#ecfdf5',
              border: '1px solid #6ee7b7',
              fontSize: '13px',
              color: '#065f46',
            }}
          >
            Claim shared safely. Receipt <code>{receipt.shareId}</code> · Disclosed{' '}
            {receipt.disclosedSignalKeys.length} public signals · Valid until{' '}
            <code>{new Date(receipt.expiresAtMs).toISOString()}</code>.
          </div>
        )}

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          {onRefreshPreview && (
            <button type="button" style={buttonStyle} onClick={onRefreshPreview} disabled={sharing}>
              Refresh preview
            </button>
          )}
          {onOpenConfirm && (
            <button
              type="button"
              style={shareBlocked ? disabledButtonStyle : primaryButtonStyle}
              disabled={shareBlocked}
              onClick={onOpenConfirm}
            >
              Review and share claim
            </button>
          )}
        </div>
      </div>

      {confirmOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="private-claim-confirm-title"
          style={{
            ...cardStyle,
            border: '1px solid #4338ca',
            background: '#eef2ff',
          }}
        >
          <strong id="private-claim-confirm-title" style={{ fontSize: '14px' }}>
            Confirm private-claim disclosure
          </strong>
          <p style={{ margin: 0, fontSize: '13px', color: '#1e1b4b' }}>
            Only the {preview.publicSignals.length} public signals listed above will be shared with{' '}
            <strong>{preview.verifierLabel}</strong> for context{' '}
            <code>{preview.verifierContextId}</code> until{' '}
            <code>{new Date(preview.expiresAtMs).toISOString()}</code>. Your address, exact score,
            and private agreement terms stay in this browser.
          </p>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {onCancelConfirm && (
              <button
                type="button"
                style={buttonStyle}
                onClick={onCancelConfirm}
                disabled={sharing}
              >
                Cancel
              </button>
            )}
            {onConfirmShare && (
              <button
                type="button"
                style={sharing ? disabledButtonStyle : primaryButtonStyle}
                disabled={sharing}
                onClick={onConfirmShare}
              >
                {sharing ? 'Sharing claim…' : 'Confirm and share'}
              </button>
            )}
          </div>
        </div>
      )}
    </Wrapper>
  );
}

/**
 * Stateful, gated private-claim presentation panel.
 * Remains disabled until both feature flag and crypto/privacy review gate pass.
 */
export default function PrivateClaimPresentationPanel({
  walletAddress,
  gateOverride,
  transport: injectedTransport,
  now = Date.now,
}: PrivateClaimPresentationPanelProps) {
  const gate = gateOverride ?? resolvePrivateClaimFeatureGate(publicEnv ?? {});
  const [transport] = useState<PrivateClaimTransport>(
    () => injectedTransport ?? createFixturePrivateClaimTransport(),
  );
  const [currentNowMs, setCurrentNowMs] = useState<number>(() => now());
  const [asyncState, setAsyncState] = useState<
    Exclude<PrivateClaimViewState, { phase: 'disabled' } | { phase: 'wallet-disconnected' }>
  >(() => ({ phase: 'empty', actorAddress: walletAddress ?? '' }));

  const derivedState: PrivateClaimViewState = !gate.enabled
    ? { phase: 'disabled', reasonMessage: gate.message }
    : !walletAddress
      ? { phase: 'wallet-disconnected' }
      : asyncState.actorAddress === walletAddress
        ? asyncState
        : { phase: 'empty', actorAddress: walletAddress };

  const loadPreview = useCallback(async () => {
    if (!gate.enabled || !walletAddress) return;
    const tick = now();
    setCurrentNowMs(tick);
    setAsyncState({ phase: 'loading', actorAddress: walletAddress });
    try {
      const preview = await transport.preparePreview({
        actorAddress: walletAddress,
        nowMs: tick,
      });
      if (!preview) {
        setAsyncState({ phase: 'empty', actorAddress: walletAddress });
        return;
      }
      assertNoPrivateDisclosure(preview, 'preview');
      setAsyncState({
        phase: 'ready',
        actorAddress: walletAddress,
        preview,
        confirmOpen: false,
        sharing: false,
        shareError: null,
        receipt: null,
      });
    } catch (err) {
      const typed =
        err instanceof PrivateClaimError
          ? err
          : new PrivateClaimError(
              'SERVER',
              'Unexpected error preparing private-claim preview.',
              true,
            );
      setAsyncState({
        phase: 'error',
        actorAddress: walletAddress,
        code: typed.code,
        message: typed.message,
        retryable: typed.retryable,
      });
    }
  }, [gate.enabled, now, transport, walletAddress]);

  const handleConfirmShare = useCallback(async () => {
    if (!gate.enabled || !walletAddress) return;
    if (asyncState.phase !== 'ready' || asyncState.actorAddress !== walletAddress) return;
    const currentNow = now();
    setCurrentNowMs(currentNow);
    if (isClaimExpired(asyncState.preview, currentNow)) {
      setAsyncState({
        ...asyncState,
        confirmOpen: false,
        shareError: 'Claim expired before sharing. Refresh to generate a fresh claim.',
      });
      return;
    }
    if (asyncState.preview.stale) {
      setAsyncState({
        ...asyncState,
        confirmOpen: false,
        shareError: 'Claim snapshot is stale. Refresh before sharing.',
      });
      return;
    }

    setAsyncState({ ...asyncState, sharing: true, shareError: null });
    try {
      assertNoPrivateDisclosure(asyncState.preview.publicSignals, 'share.publicSignals');
      const receipt = await transport.shareClaim({
        actorAddress: asyncState.actorAddress,
        claimId: asyncState.preview.claimId,
        verifierContextId: asyncState.preview.verifierContextId,
        publicSignals: asyncState.preview.publicSignals,
        expiresAtMs: asyncState.preview.expiresAtMs,
        nowMs: currentNow,
      });
      setAsyncState((prev) =>
        prev.phase === 'ready'
          ? { ...prev, confirmOpen: false, sharing: false, shareError: null, receipt }
          : prev,
      );
    } catch (err) {
      const message =
        err instanceof PrivateClaimError
          ? err.message
          : 'Failed to share private claim. You can retry safely.';
      setAsyncState((prev) =>
        prev.phase === 'ready'
          ? { ...prev, confirmOpen: false, sharing: false, shareError: message }
          : prev,
      );
    }
  }, [asyncState, gate.enabled, now, transport, walletAddress]);

  return (
    <PrivateClaimPresentationView
      state={derivedState}
      nowMs={currentNowMs}
      onPreparePreview={loadPreview}
      onRefreshPreview={loadPreview}
      onOpenConfirm={() =>
        setAsyncState((prev) => (prev.phase === 'ready' ? { ...prev, confirmOpen: true } : prev))
      }
      onCancelConfirm={() =>
        setAsyncState((prev) => (prev.phase === 'ready' ? { ...prev, confirmOpen: false } : prev))
      }
      onConfirmShare={handleConfirmShare}
    />
  );
}
