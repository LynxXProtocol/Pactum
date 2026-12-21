import { useCallback, useEffect, useReducer, useRef } from 'react';
import type { ReactNode } from 'react';
import {
  ALL_PUBLIC_FIELDS,
  DEFAULT_PRIVACY_SETTINGS,
  PUBLIC_FIELD_DESCRIPTIONS,
  PUBLIC_FIELD_LABELS,
  type ProfilePrivacySettings,
  type ProfileVisibility,
  type PublicProfileField,
} from './profilePrivacyTypes';
import {
  createHttpProfilePrivacyTransport,
  type ProfilePrivacyTransport,
} from './profilePrivacyApi';

// ---------------------------------------------------------------------------
// State machine
// ---------------------------------------------------------------------------

type Phase =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready'; saved: ProfilePrivacySettings; draft: ProfilePrivacySettings; saving: boolean; saveError: string | null }
  | { kind: 'error'; message: string; retryable: boolean }
  | { kind: 'disconnected' };

type Action =
  | { type: 'LOAD' }
  | { type: 'LOADED'; settings: ProfilePrivacySettings }
  | { type: 'LOAD_ERROR'; message: string; retryable: boolean }
  | { type: 'SET_VISIBILITY'; visibility: ProfileVisibility }
  | { type: 'TOGGLE_FIELD'; field: PublicProfileField }
  | { type: 'SAVE' }
  | { type: 'SAVED' }
  | { type: 'SAVE_ERROR'; message: string }
  | { type: 'REVOKE' }
  | { type: 'DISCONNECT' };

function reducer(state: Phase, action: Action): Phase {
  switch (action.type) {
    case 'LOAD':
      return { kind: 'loading' };
    case 'LOADED':
      return {
        kind: 'ready',
        saved: action.settings,
        draft: { ...action.settings, publicFields: [...action.settings.publicFields] },
        saving: false,
        saveError: null,
      };
    case 'LOAD_ERROR':
      return { kind: 'error', message: action.message, retryable: action.retryable };
    case 'DISCONNECT':
      return { kind: 'disconnected' };

    case 'SET_VISIBILITY': {
      if (state.kind !== 'ready') return state;
      const draft = { ...state.draft, visibility: action.visibility };
      if (action.visibility === 'private') draft.publicFields = [];
      return { ...state, draft, saveError: null };
    }
    case 'TOGGLE_FIELD': {
      if (state.kind !== 'ready') return state;
      const fields = state.draft.publicFields.includes(action.field)
        ? state.draft.publicFields.filter((f) => f !== action.field)
        : [...state.draft.publicFields, action.field];
      return { ...state, draft: { ...state.draft, publicFields: fields }, saveError: null };
    }
    case 'SAVE':
      if (state.kind !== 'ready') return state;
      return { ...state, saving: true, saveError: null };
    case 'SAVED':
      if (state.kind !== 'ready') return state;
      return { ...state, saved: { ...state.draft, publicFields: [...state.draft.publicFields] }, saving: false };
    case 'SAVE_ERROR':
      if (state.kind !== 'ready') return state;
      return { ...state, saving: false, saveError: action.message };
    case 'REVOKE': {
      if (state.kind !== 'ready') return state;
      const revoked: ProfilePrivacySettings = { visibility: 'private', publicFields: [] };
      return { ...state, draft: revoked, saveError: null };
    }
    default:
      return state;
  }
}

// ---------------------------------------------------------------------------
// Styles (matches SellerProfilePanel patterns)
// ---------------------------------------------------------------------------

const cardStyle: React.CSSProperties = {
  background: 'var(--surface, #ffffff)',
  border: '1px solid var(--border, #e2e8f0)',
  borderRadius: '14px',
  padding: '16px',
  display: 'grid',
  gap: '12px',
  minWidth: 0,
};

const headingStyle: React.CSSProperties = {
  margin: 0,
  fontSize: '15px',
  fontWeight: 700,
  color: 'var(--text-primary, #0f172a)',
};

const labelStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: '8px',
  fontSize: '13px',
  color: 'var(--text-primary, #0f172a)',
  cursor: 'pointer',
};

const descriptionStyle: React.CSSProperties = {
  margin: 0,
  fontSize: '12px',
  color: 'var(--text-secondary, #64748b)',
};

const buttonStyle: React.CSSProperties = {
  padding: '9px 14px',
  borderRadius: '9px',
  border: '1px solid var(--border, #cbd5e1)',
  background: 'var(--surface, #ffffff)',
  color: 'var(--text-primary, #0f172a)',
  fontWeight: 700,
  fontSize: '13px',
  cursor: 'pointer',
};

const primaryButtonStyle: React.CSSProperties = {
  ...buttonStyle,
  border: 'none',
  background: 'linear-gradient(135deg, #1e1b4b, #4338ca)',
  color: '#ffffff',
};

const dangerButtonStyle: React.CSSProperties = {
  ...buttonStyle,
  border: '1px solid #ef4444',
  color: '#ef4444',
};

const bannerStyle = (bg: string, border: string, text: string): React.CSSProperties => ({
  padding: '10px 12px',
  borderRadius: '10px',
  background: bg,
  border: `1px solid ${border}`,
  color: text,
  fontSize: '13px',
  display: 'flex',
  alignItems: 'flex-start',
  gap: '8px',
});

const statusBadge = (variant: 'public' | 'private'): React.CSSProperties => {
  const color = variant === 'public' ? '#16a34a' : '#64748b';
  return {
    display: 'inline-flex',
    alignItems: 'center',
    padding: '2px 8px',
    borderRadius: '999px',
    fontSize: '11px',
    fontWeight: 700,
    background: `${color}1a`,
    color,
    border: `1px solid ${color}55`,
  };
};

// ---------------------------------------------------------------------------
// Presentational view (exported for testing without side effects)
// ---------------------------------------------------------------------------

export interface ProfilePrivacyViewProps {
  state: Phase;
  onSetVisibility?: (v: ProfileVisibility) => void;
  onToggleField?: (f: PublicProfileField) => void;
  onSave?: () => void;
  onRevoke?: () => void;
  onRetry?: () => void;
}

export function ProfilePrivacyView({
  state,
  onSetVisibility,
  onToggleField,
  onSave,
  onRevoke,
  onRetry,
}: ProfilePrivacyViewProps): ReactNode {
  if (state.kind === 'disconnected') {
    return (
      <div style={cardStyle} role="region" aria-label="Profile privacy settings">
        <h3 style={headingStyle}>Profile privacy</h3>
        <div style={bannerStyle('#fef9c3', '#fde047', '#854d0e')} role="alert">
          <span aria-hidden="true">&#9888;</span>
          <span>Connect your wallet to manage privacy settings.</span>
        </div>
      </div>
    );
  }

  if (state.kind === 'loading' || state.kind === 'idle') {
    return (
      <div style={cardStyle} role="region" aria-label="Profile privacy settings">
        <h3 style={headingStyle}>Profile privacy</h3>
        <p style={descriptionStyle} aria-live="polite">Loading privacy settings…</p>
      </div>
    );
  }

  if (state.kind === 'error') {
    return (
      <div style={cardStyle} role="region" aria-label="Profile privacy settings">
        <h3 style={headingStyle}>Profile privacy</h3>
        <div style={bannerStyle('#fef2f2', '#fecaca', '#991b1b')} role="alert">
          <span aria-hidden="true">&#9888;</span>
          <span>{state.message}</span>
        </div>
        {state.retryable && onRetry && (
          <button type="button" style={buttonStyle} onClick={onRetry}>Retry</button>
        )}
      </div>
    );
  }

  // kind === 'ready'
  const { draft, saved, saving, saveError } = state;
  const isPublic = draft.visibility === 'public';
  const hasChanges =
    draft.visibility !== saved.visibility ||
    JSON.stringify([...draft.publicFields].sort()) !== JSON.stringify([...saved.publicFields].sort());

  return (
    <div style={cardStyle} role="region" aria-label="Profile privacy settings">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h3 style={headingStyle}>Profile privacy</h3>
        <span style={statusBadge(draft.visibility)} role="status">
          {isPublic ? '● Public' : '○ Private'}
        </span>
      </div>

      {/* Visibility toggle */}
      <fieldset style={{ border: 'none', margin: 0, padding: 0, display: 'grid', gap: '6px' }}>
        <legend style={{ ...descriptionStyle, fontWeight: 600, marginBottom: '4px' }}>
          Profile visibility
        </legend>
        <label style={labelStyle}>
          <input
            type="radio"
            name="profile-visibility"
            value="private"
            checked={!isPublic}
            onChange={() => onSetVisibility?.('private')}
            disabled={saving}
          />
          <span>
            <strong>Private</strong> — only you can see your profile.
          </span>
        </label>
        <label style={labelStyle}>
          <input
            type="radio"
            name="profile-visibility"
            value="public"
            checked={isPublic}
            onChange={() => onSetVisibility?.('public')}
            disabled={saving}
          />
          <span>
            <strong>Public</strong> — selected fields are visible to anyone.
          </span>
        </label>
      </fieldset>

      {/* Public field preview */}
      {isPublic && (
        <fieldset style={{ border: 'none', margin: 0, padding: 0, display: 'grid', gap: '8px' }}>
          <legend style={{ ...descriptionStyle, fontWeight: 600, marginBottom: '4px' }}>
            Public fields — these will be visible to everyone
          </legend>
          {ALL_PUBLIC_FIELDS.map((field) => (
            <label key={field} style={labelStyle}>
              <input
                type="checkbox"
                checked={draft.publicFields.includes(field)}
                onChange={() => onToggleField?.(field)}
                disabled={saving}
              />
              <span>
                <strong>{PUBLIC_FIELD_LABELS[field]}</strong>
                <br />
                <span style={descriptionStyle}>{PUBLIC_FIELD_DESCRIPTIONS[field]}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}

      {/* On-chain permanence warning */}
      {isPublic && draft.publicFields.length > 0 && (
        <div style={bannerStyle('#eff6ff', '#bfdbfe', '#1e40af')} role="note">
          <span aria-hidden="true">&#9432;</span>
          <span>
            <strong>On-chain permanence:</strong> once published, aggregate statistics derived
            from on-chain pact data may have been observed by third parties and cannot be fully
            retracted. Revoking hides your profile from the UI but does not erase historical
            observations.
          </span>
        </div>
      )}

      {/* Revocation notice for currently-public profiles */}
      {saved.visibility === 'public' && (
        <div style={bannerStyle('#faf5ff', '#e9d5ff', '#6b21a8')} role="note">
          <span aria-hidden="true">&#8634;</span>
          <span>
            <strong>Revocation:</strong> you can switch back to private at any time.
            Your profile will be hidden from the directory immediately, but previously
            published snapshots may have been cached by external parties.
          </span>
        </div>
      )}

      {/* Save error */}
      {saveError && (
        <div style={bannerStyle('#fef2f2', '#fecaca', '#991b1b')} role="alert">
          <span aria-hidden="true">&#9888;</span>
          <span>{saveError}</span>
        </div>
      )}

      {/* Actions */}
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        <button
          type="button"
          style={primaryButtonStyle}
          onClick={onSave}
          disabled={saving || !hasChanges}
          aria-busy={saving}
        >
          {saving ? 'Saving…' : 'Save changes'}
        </button>
        {saved.visibility === 'public' && (
          <button
            type="button"
            style={dangerButtonStyle}
            onClick={onRevoke}
            disabled={saving}
          >
            Revoke public profile
          </button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Connected container
// ---------------------------------------------------------------------------

export interface ProfilePrivacyPanelProps {
  address: string | null;
  transport?: ProfilePrivacyTransport;
}

export function ProfilePrivacyPanel({
  address,
  transport,
}: ProfilePrivacyPanelProps): ReactNode {
  const [state, dispatch] = useReducer(reducer, { kind: 'idle' } as Phase);
  const transportRef = useRef(transport ?? createHttpProfilePrivacyTransport());
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(() => {
    if (!address) {
      dispatch({ type: 'DISCONNECT' });
      return;
    }
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    dispatch({ type: 'LOAD' });
    transportRef.current
      .load(address, ctrl.signal)
      .then((settings) => {
        if (!ctrl.signal.aborted) dispatch({ type: 'LOADED', settings });
      })
      .catch((err) => {
        if (!ctrl.signal.aborted) {
          dispatch({
            type: 'LOAD_ERROR',
            message: err?.message ?? 'Failed to load privacy settings',
            retryable: err?.retryable ?? true,
          });
        }
      });
  }, [address]);

  useEffect(() => {
    load();
    return () => abortRef.current?.abort();
  }, [load]);

  const save = useCallback(() => {
    if (state.kind !== 'ready' || !address) return;
    dispatch({ type: 'SAVE' });
    transportRef.current
      .save(address, state.draft)
      .then(() => dispatch({ type: 'SAVED' }))
      .catch((err) => dispatch({ type: 'SAVE_ERROR', message: err?.message ?? 'Save failed' }));
  }, [state, address]);

  return (
    <ProfilePrivacyView
      state={state}
      onSetVisibility={(v) => dispatch({ type: 'SET_VISIBILITY', visibility: v })}
      onToggleField={(f) => dispatch({ type: 'TOGGLE_FIELD', field: f })}
      onSave={save}
      onRevoke={() => dispatch({ type: 'REVOKE' })}
      onRetry={load}
    />
  );
}
