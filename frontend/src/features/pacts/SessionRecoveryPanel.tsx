import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, ReactNode } from 'react';
import {
  authorizeProtectedAction,
  clearPrivateDataOnLogout,
  deleteSafeDraft,
  evaluateSession,
  listSafeDrafts,
  saveSafeDraft,
  SessionRecoveryError,
  type Reauthenticate,
  type RoleEligibilityChecker,
  type SafeDraftStep,
  type SafePactDraft,
  type SessionEvaluation,
  type SessionRole,
} from './sessionRecovery';

export interface SessionRecoveryPanelProps {
  /** Connected wallet address; null when disconnected. */
  viewerAddress: string | null;
  /** Current bearer token; null when not signed in. */
  authToken: string | null;
  /** Explicit user-triggered reauthentication (wallet prompt). */
  onReauthenticate?: Reauthenticate;
  onSetAuthSession?: (token: string, linkedAddresses?: string[]) => void;
  /** Clears wallet session/private data. Safe drafts remain owner-bound. */
  onLogout?: () => void;
  /** Server-side role recheck after reauthentication. */
  checkRoleEligibility?: RoleEligibilityChecker;
  /** Injectable storage for tests; defaults to window.localStorage. */
  storage?: Storage;
  /** Injectable session storage for tests; defaults to window.sessionStorage. */
  sessionStorage?: Storage;
  now?: () => number;
}

export interface SafeDraftFormValues {
  pactId: string;
  role: SessionRole;
  step: SafeDraftStep;
  counterparty: string;
  amount: string;
  asset: string;
  dueAt: string;
}

const EMPTY_FORM: SafeDraftFormValues = {
  pactId: '1',
  role: 'buyer',
  step: 'review',
  counterparty: '',
  amount: '',
  asset: '',
  dueAt: '',
};

const cardStyle = {
  background: 'var(--surface, #ffffff)',
  border: '1px solid var(--border, #e2e8f0)',
  borderRadius: '14px',
  padding: '16px',
  display: 'grid',
  gap: '12px',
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
  ...buttonStyle,
  opacity: 0.6,
  cursor: 'not-allowed',
};

const inputStyle = {
  width: '100%',
  minWidth: 0,
  boxSizing: 'border-box' as const,
  padding: '8px 10px',
  borderRadius: '9px',
  border: '1px solid var(--border, #cbd5e1)',
  background: 'var(--surface, #ffffff)',
  color: 'var(--text-primary, #0f172a)',
  fontSize: '13px',
};

const badgeStyle = (color: string) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  padding: '2px 8px',
  borderRadius: '999px',
  fontSize: '11px',
  fontWeight: 700,
  background: `${color}1a`,
  color,
  border: `1px solid ${color}55`,
});

function truncateAddress(address: string | null): string {
  if (!address) return '—';
  return address.length > 14 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

function formatDateTime(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString();
}

const Wrapper = ({ children }: { children: ReactNode }) => (
  <section
    aria-label="Session and safe drafts"
    style={{ display: 'grid', gap: '14px', width: '100%', maxWidth: '100%', minWidth: 0 }}
  >
    {children}
  </section>
);

export interface SessionRecoveryViewProps {
  viewerAddress: string | null;
  session: SessionEvaluation;
  drafts: SafePactDraft[];
  draftsLoading: boolean;
  draftsError: string | null;
  busy: 'reauth' | 'resume' | 'save' | null;
  notice: string | null;
  error: string | null;
  accountChangedFrom: string | null;
  canReauthenticate: boolean;
  form: SafeDraftFormValues;
  onFormChange?: (field: keyof SafeDraftFormValues, value: string) => void;
  onSaveDraft?: () => void;
  onResumeDraft?: (draft: SafePactDraft) => void;
  onDeleteDraft?: (draft: SafePactDraft) => void;
  onReauthenticate?: () => void;
  onLogout?: () => void;
  onDismissMessage?: () => void;
}

/**
 * Presentational view covering wallet-disconnected, loading, empty, expired,
 * invalid session, account-change, role-check/error and narrow-screen states.
 */
export function SessionRecoveryView({
  viewerAddress,
  session,
  drafts,
  draftsLoading,
  draftsError,
  busy,
  notice,
  error,
  accountChangedFrom,
  canReauthenticate,
  form,
  onFormChange,
  onSaveDraft,
  onResumeDraft,
  onDeleteDraft,
  onReauthenticate,
  onLogout,
  onDismissMessage,
}: SessionRecoveryViewProps) {
  const active = session.state === 'active';
  const busyLabel =
    busy === 'reauth'
      ? 'Signing in…'
      : busy === 'resume'
        ? 'Checking role…'
        : busy === 'save'
          ? 'Saving draft…'
          : null;

  return (
    <Wrapper>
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
          <div style={{ minWidth: 0 }}>
            <h3 style={{ margin: 0 }}>Session recovery &amp; safe drafts</h3>
            <p
              style={{
                margin: '4px 0 0',
                fontSize: '12px',
                color: 'var(--text-secondary, #64748b)',
              }}
            >
              Reauthenticate before protected actions and recheck your pact role. Private data is
              cleared on logout.
            </p>
          </div>
          {viewerAddress && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
              {active && <span style={badgeStyle('#15803d')}>Session active</span>}
              {onLogout && (
                <button
                  type="button"
                  style={busy ? disabledButtonStyle : buttonStyle}
                  onClick={onLogout}
                  disabled={Boolean(busy)}
                >
                  Log out and clear private data
                </button>
              )}
            </div>
          )}
        </div>

        {!viewerAddress && (
          <div role="status" aria-live="polite" style={{ fontSize: '13px' }}>
            <strong>Wallet disconnected.</strong> Connect a wallet to recover your session and safe
            drafts.
          </div>
        )}

        {viewerAddress && !active && (
          <div
            role={session.state === 'session_expired' || session.state === 'session_missing' ? 'status' : 'alert'}
            aria-live={session.state === 'session_expired' || session.state === 'session_missing' ? 'polite' : 'assertive'}
            style={{
              display: 'grid',
              gap: '8px',
              padding: '12px',
              borderRadius: '10px',
              border: '1px solid #fde68a',
              background: '#fffbeb',
              color: '#92400e',
              fontSize: '13px',
              overflowWrap: 'anywhere',
            }}
          >
            <strong>
              {session.state === 'session_expired'
                ? 'Session expired'
                : session.state === 'account_changed'
                  ? 'Account changed'
                  : session.state === 'session_missing'
                    ? 'Sign-in required'
                    : session.state === 'session_invalid'
                      ? 'Session invalid'
                      : 'Session unavailable'}
            </strong>
            <span>{session.message}</span>
            {session.state === 'session_expired' && session.expiresAt && (
              <span style={{ fontSize: '12px' }}>
                Expired at {formatDateTime(session.expiresAt * 1000)}.
              </span>
            )}
            {accountChangedFrom && (
              <span style={{ fontSize: '12px' }}>
                Drafts owned by the previous account stay hidden and are not shown for this account.
              </span>
            )}
            {canReauthenticate ? (
              <div>
                <button
                  type="button"
                  style={busy === 'reauth' ? disabledButtonStyle : primaryButtonStyle}
                  onClick={onReauthenticate}
                  disabled={Boolean(busy)}
                >
                  {busy === 'reauth' ? 'Signing in…' : 'Sign in again'}
                </button>
              </div>
            ) : (
              <span style={{ fontSize: '12px' }}>
                Wallet sign-in is not available in this view. Reconnect a supported wallet to
                continue.
              </span>
            )}
          </div>
        )}

        {active && (
          <div
            role="status"
            aria-live="polite"
            style={{
              padding: '10px 12px',
              borderRadius: '10px',
              border: '1px solid #bbf7d0',
              background: '#f0fdf4',
              color: '#166534',
              fontSize: '13px',
              overflowWrap: 'anywhere',
            }}
          >
            <strong>Signed in as {truncateAddress(session.address)}.</strong> Session expires{' '}
            {formatDateTime(session.expiresAt * 1000)}.
            {accountChangedFrom && (
              <div style={{ marginTop: '4px', color: '#92400e' }}>
                Wallet account changed. Drafts from the previous account remain hidden.
              </div>
            )}
          </div>
        )}

        {busyLabel && (
          <div role="status" aria-live="polite" style={{ fontSize: '13px' }}>
            {busyLabel}
          </div>
        )}

        {notice && (
          <div
            role="status"
            aria-live="polite"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '8px',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '10px 12px',
              borderRadius: '10px',
              border: '1px solid #bbf7d0',
              background: '#f0fdf4',
              color: '#166534',
              fontSize: '13px',
            }}
          >
            <span>{notice}</span>
            {onDismissMessage && (
              <button
                type="button"
                style={{ ...buttonStyle, padding: '4px 8px' }}
                onClick={onDismissMessage}
              >
                Dismiss
              </button>
            )}
          </div>
        )}
        {error && (
          <div
            role="alert"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '8px',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '10px 12px',
              borderRadius: '10px',
              border: '1px solid #fecaca',
              background: '#fef2f2',
              color: '#991b1b',
              fontSize: '13px',
            }}
          >
            <span>{error}</span>
            {onDismissMessage && (
              <button
                type="button"
                style={{ ...buttonStyle, padding: '4px 8px' }}
                onClick={onDismissMessage}
              >
                Dismiss
              </button>
            )}
          </div>
        )}
      </div>

      {viewerAddress && (
        <div style={cardStyle}>
          <div>
            <h4 style={{ margin: 0 }}>Safe local drafts</h4>
            <p
              style={{
                margin: '4px 0 0',
                fontSize: '12px',
                color: 'var(--text-secondary, #64748b)',
              }}
            >
              Only public workflow fields are saved here: pact ID, role, step, counterparty, amount,
              asset and due date. Terms, evidence, signatures, tokens and keys are never stored.
            </p>
          </div>

          {draftsLoading && (
            <div role="status" aria-live="polite" aria-busy="true" style={{ fontSize: '13px' }}>
              Loading saved drafts…
            </div>
          )}
          {draftsError && (
            <div role="alert" style={{ color: '#b91c1c', fontSize: '13px' }}>
              {draftsError}
            </div>
          )}
          {!draftsLoading && !draftsError && drafts.length === 0 && (
            <div
              role="status"
              aria-live="polite"
              style={{ padding: '10px 12px', background: '#f8fafc', borderRadius: '10px' }}
            >
              <strong>No safe drafts saved for this account.</strong>
              <div style={{ fontSize: '12px', color: 'var(--text-secondary, #475569)' }}>
                Save one below to keep public draft progress on this device.
              </div>
            </div>
          )}
          {drafts.length > 0 && (
            <ul
              aria-label="Saved safe drafts"
              style={{
                listStyle: 'none',
                margin: 0,
                padding: 0,
                display: 'grid',
                gap: '10px',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(240px, 100%), 1fr))',
              }}
            >
              {drafts.map((draft) => (
                <li
                  key={`${draft.ownerAddress}:${draft.pactId}`}
                  style={{
                    border: '1px solid var(--border, #e2e8f0)',
                    borderRadius: '10px',
                    padding: '12px',
                    display: 'grid',
                    gap: '6px',
                    minWidth: 0,
                    overflowWrap: 'anywhere',
                  }}
                >
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
                    <strong>Pact #{draft.pactId}</strong>
                    <span style={badgeStyle('#4338ca')}>{draft.role}</span>
                    <span style={badgeStyle('#475569')}>{draft.step}</span>
                  </div>
                  <div style={{ fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>
                    Owner {truncateAddress(draft.ownerAddress)} · saved{' '}
                    {formatDateTime(draft.updatedAt)}
                  </div>
                  <div style={{ fontSize: '13px' }}>
                    Counterparty {truncateAddress(draft.counterparty)}
                    {draft.amount || draft.asset ? (
                      <>
                        {' '}
                        · {draft.amount ?? '—'} {draft.asset ?? ''}
                      </>
                    ) : null}
                  </div>
                  <div style={{ fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>
                    Due {formatDateTime(draft.dueAt)}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                    <button
                      type="button"
                      style={busy === 'resume' ? disabledButtonStyle : primaryButtonStyle}
                      onClick={() => onResumeDraft?.(draft)}
                      disabled={Boolean(busy)}
                      aria-label={`Resume draft for pact ${draft.pactId}`}
                    >
                      {busy === 'resume' ? 'Checking role…' : 'Resume draft'}
                    </button>
                    {onDeleteDraft && (
                      <button
                        type="button"
                        style={{ ...buttonStyle, padding: '6px 10px' }}
                        onClick={() => onDeleteDraft(draft)}
                        disabled={Boolean(busy)}
                        aria-label={`Delete safe draft for pact ${draft.pactId}`}
                      >
                        Delete draft
                      </button>
                    )}
                  </div>
                  <div style={{ fontSize: '11px', color: '#4f46e5' }}>
                    Reauthentication and a fresh role check run before this draft is resumed.
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {viewerAddress && (
        <div style={cardStyle}>
          <div>
            <h4 style={{ margin: 0 }}>Save a safe draft</h4>
            <p
              style={{
                margin: '4px 0 0',
                fontSize: '12px',
                color: 'var(--text-secondary, #64748b)',
              }}
            >
              This form has no private terms or evidence fields. Saving is local to this browser and
              this account.
            </p>
          </div>
          <div
            style={{
              display: 'grid',
              gap: '10px',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(200px, 100%), 1fr))',
            }}
          >
            <label style={{ display: 'grid', gap: '4px', fontSize: '12px', fontWeight: 700 }}>
              Pact ID
              <input
                id="session-draft-pact-id"
                style={inputStyle}
                value={form.pactId}
                onChange={(event: ChangeEvent<HTMLInputElement>) =>
                  onFormChange?.('pactId', event.target.value)
                }
                disabled={Boolean(busy)}
                autoComplete="off"
              />
            </label>
            <label style={{ display: 'grid', gap: '4px', fontSize: '12px', fontWeight: 700 }}>
              Role
              <select
                id="session-draft-role"
                style={inputStyle}
                value={form.role}
                onChange={(event: ChangeEvent<HTMLSelectElement>) =>
                  onFormChange?.('role', event.target.value)
                }
                disabled={Boolean(busy)}
              >
                <option value="buyer">buyer</option>
                <option value="seller">seller</option>
                <option value="resolver">resolver</option>
              </select>
            </label>
            <label style={{ display: 'grid', gap: '4px', fontSize: '12px', fontWeight: 700 }}>
              Step
              <select
                id="session-draft-step"
                style={inputStyle}
                value={form.step}
                onChange={(event: ChangeEvent<HTMLSelectElement>) =>
                  onFormChange?.('step', event.target.value)
                }
                disabled={Boolean(busy)}
              >
                <option value="counterparty">counterparty</option>
                <option value="terms">terms</option>
                <option value="schedule">schedule</option>
                <option value="review">review</option>
              </select>
            </label>
            <label style={{ display: 'grid', gap: '4px', fontSize: '12px', fontWeight: 700 }}>
              Counterparty (public address, optional)
              <input
                id="session-draft-counterparty"
                style={inputStyle}
                value={form.counterparty}
                onChange={(event: ChangeEvent<HTMLInputElement>) =>
                  onFormChange?.('counterparty', event.target.value)
                }
                disabled={Boolean(busy)}
                placeholder="G..."
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label style={{ display: 'grid', gap: '4px', fontSize: '12px', fontWeight: 700 }}>
              Amount (optional)
              <input
                id="session-draft-amount"
                style={inputStyle}
                value={form.amount}
                onChange={(event: ChangeEvent<HTMLInputElement>) =>
                  onFormChange?.('amount', event.target.value)
                }
                disabled={Boolean(busy)}
                inputMode="decimal"
                placeholder="250.00"
              />
            </label>
            <label style={{ display: 'grid', gap: '4px', fontSize: '12px', fontWeight: 700 }}>
              Asset (optional)
              <input
                id="session-draft-asset"
                style={inputStyle}
                value={form.asset}
                onChange={(event: ChangeEvent<HTMLInputElement>) =>
                  onFormChange?.('asset', event.target.value)
                }
                disabled={Boolean(busy)}
                placeholder="XLM"
                autoComplete="off"
              />
            </label>
            <label style={{ display: 'grid', gap: '4px', fontSize: '12px', fontWeight: 700 }}>
              Due date (optional)
              <input
                id="session-draft-due-at"
                style={inputStyle}
                value={form.dueAt}
                onChange={(event: ChangeEvent<HTMLInputElement>) =>
                  onFormChange?.('dueAt', event.target.value)
                }
                disabled={Boolean(busy)}
                type="datetime-local"
              />
            </label>
          </div>
          <div>
            <button
              type="button"
              style={busy === 'save' ? disabledButtonStyle : primaryButtonStyle}
              onClick={onSaveDraft}
              disabled={Boolean(busy)}
            >
              {busy === 'save' ? 'Saving draft…' : 'Save safe draft'}
            </button>
          </div>
        </div>
      )}
    </Wrapper>
  );
}

function messageFromError(error: unknown, fallback: string): string {
  if (error instanceof SessionRecoveryError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

function resolveStorage(explicit?: Storage): Storage | undefined {
  if (explicit) return explicit;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : undefined;
  } catch {
    return undefined;
  }
}

function resolveSessionStorage(explicit?: Storage): Storage | undefined {
  if (explicit) return explicit;
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : undefined;
  } catch {
    return undefined;
  }
}

export default function SessionRecoveryPanel({
  viewerAddress,
  authToken,
  onReauthenticate,
  onSetAuthSession,
  onLogout,
  checkRoleEligibility,
  storage,
  sessionStorage: sessionStorageOverride,
  now = () => Date.now(),
}: SessionRecoveryPanelProps) {
  const storageImpl = useMemo(() => resolveStorage(storage), [storage]);
  const sessionStorageImpl = useMemo(
    () => resolveSessionStorage(sessionStorageOverride),
    [sessionStorageOverride],
  );
  const [effectiveToken, setEffectiveToken] = useState<string | null>(authToken);
  const [clock, setClock] = useState<number>(() => now());
  const [drafts, setDrafts] = useState<SafePactDraft[]>([]);
  const [draftsLoading, setDraftsLoading] = useState<boolean>(Boolean(viewerAddress));
  const [draftsError, setDraftsError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'reauth' | 'resume' | 'save' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [accountChangedFrom, setAccountChangedFrom] = useState<string | null>(null);
  const [form, setForm] = useState<SafeDraftFormValues>(EMPTY_FORM);
  const previousAddressRef = useRef<string | null>(null);

  useEffect(() => {
    setEffectiveToken(authToken);
  }, [authToken]);

  useEffect(() => {
    const timer = window.setInterval(() => setClock(now()), 15_000);
    return () => window.clearInterval(timer);
  }, [now]);

  const refreshDrafts = useCallback(
    (owner: string | null, announceError = true) => {
      if (!owner || !storageImpl) {
        setDrafts([]);
        setDraftsLoading(false);
        if (!storageImpl && owner) {
          if (announceError) setDraftsError('Local draft storage is not available in this browser.');
        } else {
          setDraftsError(null);
        }
        return;
      }
      setDraftsLoading(true);
      try {
        setDrafts(listSafeDrafts(storageImpl, owner));
        setDraftsError(null);
      } catch (cause) {
        setDrafts([]);
        setDraftsError(messageFromError(cause, 'Could not read local drafts.'));
      } finally {
        setDraftsLoading(false);
      }
    },
    [storageImpl],
  );

  useEffect(() => {
    const normalized = viewerAddress ? viewerAddress.trim().toUpperCase() : null;
    const previous = previousAddressRef.current;
    if (previous && normalized && previous !== normalized) {
      setAccountChangedFrom(previous);
    } else if (!normalized) {
      setAccountChangedFrom(null);
    }
    previousAddressRef.current = normalized;
    setError(null);
    setNotice(null);
    refreshDrafts(normalized);
  }, [viewerAddress, refreshDrafts]);

  const session = evaluateSession({
    address: viewerAddress,
    token: effectiveToken,
    nowSeconds: Math.floor(clock / 1000),
  });

  const handleReauthenticate = async () => {
    if (!viewerAddress || !onReauthenticate) {
      setError('Wallet sign-in is not available in this view.');
      return;
    }
    setBusy('reauth');
    setError(null);
    setNotice(null);
    try {
      const renewed = await onReauthenticate();
      if (!renewed?.token) {
        throw new Error('Sign-in did not complete. No protected action was run.');
      }
      const evaluated = evaluateSession({
        address: viewerAddress,
        token: renewed.token,
        nowSeconds: Math.floor(now() / 1000),
      });
      if (evaluated.state !== 'active') {
        throw new Error('Sign-in did not return a valid session for this account.');
      }
      setEffectiveToken(renewed.token);
      onSetAuthSession?.(renewed.token, renewed.linkedAddresses ? [...renewed.linkedAddresses] : []);
      setClock(now());
      setNotice('Session renewed. Role eligibility is checked again before each protected action.');
    } catch (cause) {
      setError(messageFromError(cause, 'Sign-in did not complete. No protected action was run.'));
    } finally {
      setBusy(null);
    }
  };

  const handleResumeDraft = async (draft: SafePactDraft) => {
    if (!viewerAddress) {
      setError('Connect a wallet before you resume a draft.');
      return;
    }
    if (!checkRoleEligibility) {
      setError('Role eligibility could not be checked. No protected action was run.');
      return;
    }
    setBusy('resume');
    setError(null);
    setNotice(null);
    try {
      const reauthenticate = onReauthenticate
        ? async () => {
            const renewed = await onReauthenticate();
            if (renewed?.token) {
              setEffectiveToken(renewed.token);
              onSetAuthSession?.(
                renewed.token,
                renewed.linkedAddresses ? [...renewed.linkedAddresses] : [],
              );
              setClock(now());
            }
            return renewed;
          }
        : undefined;
      const decision = await authorizeProtectedAction({
        action: 'resume-safe-draft',
        account: viewerAddress,
        token: effectiveToken,
        pactId: draft.pactId,
        requiredRole: draft.role,
        nowSeconds: Math.floor(now() / 1000),
        allowReauthenticate: true,
        reauthenticate,
        checkRoleEligibility,
      });
      if (!decision.allowed) {
        setError(decision.message);
        return;
      }
      setNotice(
        `Draft resumed for ${decision.role}${decision.reauthenticated ? ' after reauthentication' : ''}. Role eligibility was rechecked.`,
      );
    } catch (cause) {
      setError(messageFromError(cause, 'Could not resume the draft. No protected action was run.'));
    } finally {
      setBusy(null);
    }
  };

  const handleSaveDraft = () => {
    if (!viewerAddress) {
      setError('Connect a wallet before you save a draft.');
      return;
    }
    if (!storageImpl) {
      setError('Local draft storage is not available in this browser.');
      return;
    }
    setBusy('save');
    setError(null);
    setNotice(null);
    try {
      const saved = saveSafeDraft(
        storageImpl,
        {
          ownerAddress: viewerAddress,
          pactId: form.pactId.trim(),
          role: form.role,
          step: form.step,
          counterparty: form.counterparty.trim() || null,
          amount: form.amount.trim() || null,
          asset: form.asset.trim() || null,
          dueAt: form.dueAt.trim() || null,
        },
        now(),
      );
      refreshDrafts(viewerAddress);
      setNotice(`Safe draft for pact #${saved.pactId} saved on this device.`);
    } catch (cause) {
      setError(messageFromError(cause, 'Could not save the safe draft.'));
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteDraft = (draft: SafePactDraft) => {
    if (!storageImpl) return;
    setError(null);
    try {
      deleteSafeDraft(storageImpl, draft.ownerAddress, draft.pactId);
      refreshDrafts(viewerAddress);
      setNotice(`Safe draft for pact #${draft.pactId} removed from this device.`);
    } catch (cause) {
      setError(messageFromError(cause, 'Could not delete the safe draft.'));
    }
  };

  const handleLogout = () => {
    clearPrivateDataOnLogout(storageImpl, sessionStorageImpl);
    setEffectiveToken(null);
    setNotice(
      'Logged out. Private session data was cleared. Safe drafts stay on this device for their owner.',
    );
    setError(null);
    setAccountChangedFrom(null);
    previousAddressRef.current = null;
    onLogout?.();
  };

  const handleDismissMessage = () => {
    setNotice(null);
    setError(null);
  };

  return (
    <SessionRecoveryView
      viewerAddress={viewerAddress}
      session={session}
      drafts={drafts}
      draftsLoading={draftsLoading}
      draftsError={draftsError}
      busy={busy}
      notice={notice}
      error={error}
      accountChangedFrom={accountChangedFrom}
      canReauthenticate={Boolean(onReauthenticate)}
      form={form}
      onFormChange={(field, value) => setForm((current) => ({ ...current, [field]: value }))}
      onSaveDraft={handleSaveDraft}
      onResumeDraft={(draft) => {
        void handleResumeDraft(draft);
      }}
      onDeleteDraft={handleDeleteDraft}
      onReauthenticate={() => {
        void handleReauthenticate();
      }}
      onLogout={handleLogout}
      onDismissMessage={handleDismissMessage}
    />
  );
}

