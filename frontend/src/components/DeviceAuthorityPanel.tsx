import React, { useMemo, useState } from 'react';
import { ShieldCheck, ShieldAlert, Smartphone, KeyRound, Trash2, RefreshCw, Plus } from 'lucide-react';
import { useWallet } from '../context/WalletContext';
import { truncateAddress } from '../lib/wallet';

/**
 * PACT-057 device authority & recovery panel.
 *
 * Minimal end-to-end surface for the enrollment/recovery flow: it shows the
 * account's credentials and their authority status, exposes the enroll / revoke /
 * recover actions, and renders the applied authority changes (the visible audit
 * trail). All cryptography and enforcement live in `@pactum/wallet`; this panel
 * only drives the WalletContext surface and never touches key material.
 */

const cardStyle: React.CSSProperties = {
  background: '#fff',
  border: '1px solid #e2e8f0',
  borderRadius: '14px',
  padding: '18px 20px',
  display: 'flex',
  flexDirection: 'column',
  gap: '14px',
};

const rowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '12px',
  padding: '10px 12px',
  border: '1px solid #eef2f7',
  borderRadius: '10px',
  background: '#fbfcfe',
};

const btnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  border: '1px solid #cbd5e1',
  background: '#fff',
  color: '#0f172a',
  borderRadius: '9px',
  padding: '7px 12px',
  fontSize: '12.5px',
  fontWeight: 600,
  cursor: 'pointer',
};

const inputStyle: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  border: '1px solid #cbd5e1',
  borderRadius: '9px',
  padding: '8px 10px',
  fontSize: '13px',
  outline: 'none',
};

const readinessMeta: Record<
  string,
  { label: string; color: string; bg: string; icon: React.ReactNode }
> = {
  protected: {
    label: 'Protected — losing one device is recoverable',
    color: '#15803d',
    bg: '#f0fdf4',
    icon: <ShieldCheck size={14} />,
  },
  'at-risk': {
    label: 'At risk — a single lost device would strand this account',
    color: '#b45309',
    bg: '#fffbeb',
    icon: <ShieldAlert size={14} />,
  },
  uninitialized: {
    label: 'No device enrolled yet',
    color: '#475569',
    bg: '#f8fafc',
    icon: <KeyRound size={14} />,
  },
};

function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 6)}…${id.slice(-4)}` : id;
}

export const DeviceAuthorityPanel: React.FC = () => {
  const {
    address,
    isConnected,
    authority,
    recoveryReadiness,
    authorityChanges,
    authorityError,
    refreshAuthority,
    enrollDevice,
    revokeDevice,
    recoverAccount,
  } = useWallet();

  const [label, setLabel] = useState('');
  const [recoveryLabel, setRecoveryLabel] = useState('');
  const [lost, setLost] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const credentials = authority?.credentials ?? [];
  const activeCredentials = useMemo(
    () => credentials.filter((c) => c.status === 'active'),
    [credentials],
  );
  const readiness = recoveryReadiness ? readinessMeta[recoveryReadiness.status] : null;

  if (!isConnected || !address) {
    return (
      <div style={cardStyle}>
        <div style={{ fontWeight: 700, color: '#0f172a' }}>Device Authority & Recovery</div>
        <div style={{ fontSize: '13px', color: '#64748b' }}>
          Connect a wallet to enroll a backup device and set up account recovery.
        </div>
      </div>
    );
  }

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };

  const handleEnroll = () =>
    run(async () => {
      await enrollDevice(label.trim() || (activeCredentials.length === 0 ? 'Primary device' : 'Backup device'));
      setLabel('');
    });

  const handleRevoke = (credentialId: string) => run(() => revokeDevice(credentialId));

  const handleRecover = () =>
    run(async () => {
      await recoverAccount(lost, recoveryLabel.trim() || 'Replacement device');
      setLost([]);
      setRecoveryLabel('');
    });

  const toggleLost = (credentialId: string) =>
    setLost((prev) =>
      prev.includes(credentialId) ? prev.filter((id) => id !== credentialId) : [...prev, credentialId],
    );

  const survivors = activeCredentials.filter((c) => !lost.includes(c.id));
  const canRecover = lost.length > 0 && survivors.length > 0;

  return (
    <div style={cardStyle}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <KeyRound size={16} color="#0f172a" />
          <span style={{ fontWeight: 700, color: '#0f172a' }}>Device Authority & Recovery</span>
        </div>
        <button
          style={{ ...btnStyle, opacity: busy ? 0.6 : 1 }}
          onClick={() => run(refreshAuthority)}
          disabled={busy}
        >
          <RefreshCw size={13} /> Refresh
        </button>
      </div>

      {readiness && recoveryReadiness && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            background: readiness.bg,
            color: readiness.color,
            border: `1px solid ${readiness.color}22`,
            borderRadius: '10px',
            padding: '9px 12px',
            fontSize: '12.5px',
            fontWeight: 600,
          }}
        >
          {readiness.icon}
          <span>{readiness.label}</span>
          <span style={{ marginLeft: 'auto', fontWeight: 700 }}>
            {recoveryReadiness.activeCredentials} active / {recoveryReadiness.totalCredentials} total
          </span>
        </div>
      )}

      {authorityError && (
        <div
          role="alert"
          style={{
            background: '#fef2f2',
            color: '#b91c1c',
            border: '1px solid #fecaca',
            borderRadius: '10px',
            padding: '9px 12px',
            fontSize: '12.5px',
          }}
        >
          {authorityError}
        </div>
      )}

      {/* Credentials */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <div style={{ fontSize: '11px', fontWeight: 700, letterSpacing: '0.04em', color: '#94a3b8', textTransform: 'uppercase' }}>
          Enrolled devices
        </div>
        {credentials.length === 0 && (
          <div style={{ fontSize: '13px', color: '#64748b' }}>
            No devices enrolled. Enroll your first device to bootstrap authority.
          </div>
        )}
        {credentials.map((credential) => {
          const isActive = credential.status === 'active';
          const canRevoke = isActive && activeCredentials.length > 1;
          return (
            <div key={credential.id} style={rowStyle}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                <Smartphone size={15} color={isActive ? '#0f172a' : '#94a3b8'} />
                <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                  <span style={{ fontSize: '13px', fontWeight: 600, color: '#0f172a' }}>
                    {credential.label}{' '}
                    <span style={{ color: '#94a3b8', fontWeight: 500 }}>({credential.role})</span>
                  </span>
                  <span style={{ fontSize: '11px', color: '#94a3b8', fontFamily: 'monospace' }}>
                    {shortId(credential.id)}
                  </span>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span
                  style={{
                    fontSize: '11px',
                    fontWeight: 700,
                    padding: '2px 8px',
                    borderRadius: '100px',
                    background: isActive ? '#f0fdf4' : '#fef2f2',
                    color: isActive ? '#15803d' : '#b91c1c',
                    border: `1px solid ${isActive ? '#bbf7d0' : '#fecaca'}`,
                    textTransform: 'capitalize',
                  }}
                >
                  {credential.status}
                </span>
                {isActive && (
                  <button
                    style={{ ...btnStyle, opacity: canRevoke && !busy ? 1 : 0.5 }}
                    disabled={!canRevoke || busy}
                    title={
                      canRevoke
                        ? 'Revoke this device (authorized by another active device)'
                        : 'Cannot revoke the last active device'
                    }
                    onClick={() => handleRevoke(credential.id)}
                  >
                    <Trash2 size={13} /> Revoke
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Enroll */}
      <div style={{ display: 'flex', gap: '8px' }}>
        <input
          style={inputStyle}
          placeholder={activeCredentials.length === 0 ? 'Device label (e.g. Work laptop)' : 'New device label (e.g. Phone)'}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          disabled={busy}
        />
        <button style={{ ...btnStyle, opacity: busy ? 0.6 : 1 }} onClick={handleEnroll} disabled={busy}>
          <Plus size={13} /> {activeCredentials.length === 0 ? 'Enroll device' : 'Add backup device'}
        </button>
      </div>

      {/* Recovery */}
      <div
        style={{
          borderTop: '1px dashed #e2e8f0',
          paddingTop: '12px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        }}
      >
        <div style={{ fontSize: '11px', fontWeight: 700, letterSpacing: '0.04em', color: '#94a3b8', textTransform: 'uppercase' }}>
          Recover account
        </div>
        <div style={{ fontSize: '12.5px', color: '#64748b' }}>
          Mark the lost device(s), then enroll a replacement using a surviving device. Lost credentials are
          revoked as part of recovery.
        </div>
        {activeCredentials.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
            {activeCredentials.map((credential) => (
              <label
                key={credential.id}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  fontSize: '12.5px',
                  border: '1px solid #e2e8f0',
                  borderRadius: '8px',
                  padding: '5px 9px',
                  cursor: 'pointer',
                  background: lost.includes(credential.id) ? '#fef2f2' : '#fff',
                }}
              >
                <input
                  type="checkbox"
                  checked={lost.includes(credential.id)}
                  onChange={() => toggleLost(credential.id)}
                  disabled={busy}
                />
                {credential.label}
              </label>
            ))}
          </div>
        )}
        <div style={{ display: 'flex', gap: '8px' }}>
          <input
            style={inputStyle}
            placeholder="Replacement device label"
            value={recoveryLabel}
            onChange={(e) => setRecoveryLabel(e.target.value)}
            disabled={busy}
          />
          <button
            style={{ ...btnStyle, opacity: canRecover && !busy ? 1 : 0.5 }}
            disabled={!canRecover || busy}
            title={canRecover ? 'Revoke lost devices and enroll a replacement' : 'Mark at least one lost device; a survivor must remain'}
            onClick={handleRecover}
          >
            <ShieldCheck size={13} /> Recover
          </button>
        </div>
      </div>

      {/* Visible audit trail */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <div style={{ fontSize: '11px', fontWeight: 700, letterSpacing: '0.04em', color: '#94a3b8', textTransform: 'uppercase' }}>
          Authority changes
        </div>
        {authorityChanges.length === 0 ? (
          <div style={{ fontSize: '12.5px', color: '#94a3b8' }}>No authority changes yet this session.</div>
        ) : (
          authorityChanges.map((change) => (
            <div
              key={`${change.seq}-${change.hash}`}
              style={{ display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '12px', color: '#334155' }}
            >
              <span style={{ fontWeight: 600 }}>
                #{change.seq} · {change.type} · v{change.authorityVersion}
              </span>
              <span style={{ color: '#64748b' }}>{change.detail}</span>
              <span style={{ fontFamily: 'monospace', fontSize: '10.5px', color: '#94a3b8' }}>
                {truncateAddress(change.account)} · {new Date(change.timestamp).toLocaleString()}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
};

export default DeviceAuthorityPanel;
