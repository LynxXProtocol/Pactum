import { useEffect, useId, useMemo, useReducer, useRef, useState } from 'react';
import type { ChangeEvent, ReactNode } from 'react';
import type { AccessibleErrorItem } from './agreementAccessibility';
import { AccessibleErrorSummary, useDialogFocusManagement } from './AgreementA11yPrimitives';
import type {
  DeliveryRevision,
  DeliverySubmission,
  UploadableFile,
} from './types';
import {
  createHttpDeliveryTransport,
  idempotencyKey,
  validateUploadFile,
  type DeliveryTransport,
} from './deliveryApi';
import {
  deliveryReducer,
  initialState,
  isDraftRevision,
  toSelectedFile,
  toUploadableFile,
  type DeliveryViewState,
} from './deliveryWorkflow';

export interface SellerDeliveryPanelProps {
  pactId: string;
  sellerAddress: string | null;
  /** Injectable transport for tests/fixtures; defaults to authenticated HTTP. */
  transport?: DeliveryTransport;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTime(value: string | undefined | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

function truncateAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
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

const Wrapper = ({ children }: { children: ReactNode }) => (
  <section
    aria-label="Seller proof of delivery"
    style={{ display: 'grid', gap: '14px', width: '100%', maxWidth: '100%', minWidth: 0 }}
  >
    {children}
  </section>
);

export interface SellerDeliveryViewProps {
  state: DeliveryViewState;
  onRetryLoad?: () => void;
  onRefresh?: () => void;
  onFileChange?: (file: File | null) => void;
  onUpload?: () => void;
  onSelectRevision?: (revisionId: string) => void;
  onOpenConfirm?: (revisionId: string) => void;
  onCancelConfirm?: () => void;
  onConfirm?: () => void;
  onDismissNotice?: () => void;
  onOpenEvidence?: (revision: DeliveryRevision) => void;
  localError?: string | null;
}

/**
 * Presentational view with explicit states for wallet-disconnected, loading,
 * empty, error, stale, upload progress, revision history and submission
 * confirmation. Exported separately so each state can be tested without a DOM.
 */
export function SellerDeliveryView({
  state,
  onRetryLoad,
  onRefresh,
  onFileChange,
  onUpload,
  onSelectRevision,
  onOpenConfirm,
  onCancelConfirm,
  onConfirm,
  onDismissNotice,
  onOpenEvidence,
  localError,
}: SellerDeliveryViewProps) {
  const fileErrorId = useId();
  const confirmDialogRef = useRef<HTMLDivElement>(null);
  const confirmHeadingRef = useRef<HTMLHeadingElement>(null);
  const isConfirmOpen =
    state.phase === 'ready' &&
    (state.confirm.status === 'dialog' || state.confirm.status === 'confirming');
  const isConfirming = state.phase === 'ready' && state.confirm.status === 'confirming';

  const { onKeyDown: handleConfirmDialogKeyDown } = useDialogFocusManagement({
    open: isConfirmOpen,
    containerRef: confirmDialogRef,
    initialFocusRef: confirmHeadingRef,
    onEscape: onCancelConfirm,
    escapeDisabled: isConfirming,
  });

  if (state.phase === 'wallet_disconnected') {
    return (
      <Wrapper>
        <div style={cardStyle} role="status" aria-live="polite">
          <h3 style={{ margin: 0 }}>Proof of delivery</h3>
          <p style={{ margin: 0, color: 'var(--text-secondary, #475569)' }}>
            Connect the seller wallet to upload proof of delivery for pact #{state.pactId}.
          </p>
        </div>
      </Wrapper>
    );
  }

  if (state.phase === 'loading') {
    return (
      <Wrapper>
        <div style={cardStyle} role="status" aria-live="polite" aria-busy="true">
          <h3 style={{ margin: 0 }}>Proof of delivery</h3>
          <p style={{ margin: 0 }}>Loading proof of delivery…</p>
        </div>
      </Wrapper>
    );
  }

  if (state.phase === 'error') {
    return (
      <Wrapper>
        <div style={cardStyle} role="alert">
          <h3 style={{ margin: 0 }}>Could not load proof of delivery</h3>
          <p style={{ margin: 0 }}>{state.message}</p>
          <p style={{ margin: 0, fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>
            Error code: {state.code}
          </p>
          {state.retryable && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              <button type="button" style={primaryButtonStyle} onClick={onRetryLoad}>
                Retry
              </button>
            </div>
          )}
        </div>
      </Wrapper>
    );
  }

  const {
    submission,
    selectedRevisionId,
    upload,
    confirm,
    refreshing,
    refreshError,
    notice,
    sellerAddress,
    pactId,
  } = state;
  const selectedRevision =
    submission?.revisions.find((r) => r.id === selectedRevisionId) ?? null;
  const canConfirmDraft = isDraftRevision(submission, selectedRevisionId);
  const isSubmitted = submission?.status === 'submitted' || submission?.status === 'accepted';
  const history = submission ? [...submission.revisions].reverse() : [];
  const fileErrorMessage =
    localError ?? (upload.status === 'error' ? (upload.message ?? 'Upload failed.') : null);
  const errorSummaryItems: AccessibleErrorItem[] = [];
  if (refreshError) {
    errorSummaryItems.push({ id: 'delivery-refresh-error', label: 'Refresh', message: refreshError });
  }
  if (fileErrorMessage) {
    errorSummaryItems.push({
      id: 'delivery-file-error',
      fieldId: 'delivery-evidence-file',
      label: 'Evidence file',
      message: fileErrorMessage,
    });
  }
  if (confirm.status === 'error') {
    errorSummaryItems.push({
      id: 'delivery-confirm-error',
      label: 'Confirmation',
      message: confirm.message ?? 'Confirmation failed.',
    });
  }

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
            <h3 style={{ margin: 0 }}>Proof of delivery · Pact #{pactId}</h3>
            <p style={{ margin: '4px 0 0', fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>
              Seller {truncateAddress(sellerAddress)} · private evidence stays behind authenticated
              access.
            </p>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            {submission && (
              <span
                style={badgeStyle(
                  submission.status === 'submitted' || submission.status === 'accepted'
                    ? '#15803d'
                    : '#b45309',
                )}
              >
                <span aria-hidden="true">
                  {submission.status === 'submitted' || submission.status === 'accepted'
                    ? '✓ '
                    : submission.status === 'changes_requested'
                      ? '▲ '
                      : '○ '}
                </span>
                {submission.status === 'changes_requested'
                  ? 'Changes requested'
                  : submission.status === 'submitted' || submission.status === 'accepted'
                    ? 'Submitted'
                    : 'Draft'}
              </span>
            )}
            <button
              type="button"
              style={buttonStyle}
              onClick={onRefresh}
              disabled={refreshing}
              aria-label="Refresh proof of delivery"
            >
              {refreshing ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
        </div>

        {submission?.stale && (
          <div
            role="status"
            aria-live="polite"
            style={{
              padding: '10px 12px',
              borderRadius: '10px',
              border: '1px solid #fde68a',
              background: '#fffbeb',
              color: '#92400e',
              fontSize: '13px',
            }}
          >
            This proof of delivery may be stale. Refresh before you confirm a revision.
          </div>
        )}
        <AccessibleErrorSummary items={errorSummaryItems} autoFocus={false} />
        {refreshError && (
          <div role="alert" style={{ color: '#b91c1c', fontSize: '13px' }}>
            Refresh failed: {refreshError}
          </div>
        )}
        {notice && (
          <div
            role="status"
            aria-live="polite"
            style={{
              display: 'flex',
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
            <button
              type="button"
              onClick={onDismissNotice}
              style={{ ...buttonStyle, padding: '4px 8px' }}
              aria-label="Dismiss notice"
            >
              Dismiss
            </button>
          </div>
        )}

        {!submission && (
          <div role="status" style={{ padding: '10px 12px', background: '#f8fafc', borderRadius: '10px' }}>
            <strong>No proof of delivery yet.</strong>
            <div style={{ fontSize: '13px', color: 'var(--text-secondary, #475569)' }}>
              Upload the first revision. It stays a draft until you explicitly confirm it.
            </div>
          </div>
        )}

        {isSubmitted && submission?.confirmationReceipt && (
          <div
            role="status"
            style={{
              border: '1px solid #86efac',
              background: '#f0fdf4',
              borderRadius: '10px',
              padding: '12px',
              fontSize: '13px',
              color: '#14532d',
              overflowWrap: 'anywhere',
            }}
          >
            <strong>Submission confirmed</strong>
            <div>Receipt: {submission.confirmationReceipt.receiptId}</div>
            <div>Revision: {submission.confirmationReceipt.revisionId}</div>
            <div>Confirmed: {formatTime(submission.confirmationReceipt.confirmedAt)}</div>
          </div>
        )}

        {/* Upload form */}
        <div style={{ display: 'grid', gap: '8px', borderTop: '1px solid var(--border, #e2e8f0)', paddingTop: '12px' }}>
          <label htmlFor="delivery-evidence-file" style={{ fontWeight: 700, fontSize: '13px' }}>
            {submission ? 'Upload a new revision' : 'Upload evidence'}
          </label>
          <input
            id="delivery-evidence-file"
            type="file"
            accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.zip,application/pdf,image/png,image/jpeg,image/webp,text/plain,application/zip"
            disabled={upload.status === 'uploading'}
            aria-invalid={fileErrorMessage ? 'true' : undefined}
            aria-describedby={fileErrorMessage ? fileErrorId : undefined}
            onChange={(event: ChangeEvent<HTMLInputElement>) =>
              onFileChange?.(event.target.files?.[0] ?? null)
            }
            style={{ maxWidth: '100%' }}
          />
          <p style={{ margin: 0, fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>
            Max 25 MB. Files are private: they are never exposed through a public link.
          </p>
          {upload.file && (
            <div style={{ fontSize: '13px' }} role="status">
              Selected: <strong>{upload.file.name}</strong> ({formatBytes(upload.file.size)})
            </div>
          )}
          {localError && (
            <div id={fileErrorId} role="alert" style={{ color: '#b91c1c', fontSize: '13px' }}>
              {localError}
            </div>
          )}
          {upload.status === 'error' && (
            <div
              id={localError ? undefined : fileErrorId}
              role="alert"
              style={{ color: '#b91c1c', fontSize: '13px' }}
            >
              {upload.message ?? 'Upload failed.'}
            </div>
          )}
          {upload.status === 'uploading' && (
            <div aria-live="polite">
              <div style={{ fontSize: '12px', fontWeight: 700 }} id="delivery-upload-label">
                Uploading revision… {upload.progress ?? 0}%
              </div>
              <div
                role="progressbar"
                aria-labelledby="delivery-upload-label"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={upload.progress ?? 0}
                style={{
                  height: '8px',
                  borderRadius: '999px',
                  background: '#e2e8f0',
                  overflow: 'hidden',
                  marginTop: '4px',
                }}
              >
                <div
                  style={{
                    width: `${upload.progress ?? 0}%`,
                    height: '100%',
                    background: '#4338ca',
                    transition: 'width 120ms linear',
                  }}
                />
              </div>
            </div>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
            <button
              type="button"
              style={primaryButtonStyle}
              onClick={onUpload}
              disabled={upload.status === 'uploading' || !upload.file}
            >
              {upload.status === 'uploading'
                ? 'Uploading…'
                : upload.status === 'error'
                  ? 'Retry upload'
                  : 'Upload revision draft'}
            </button>
          </div>
          <div style={{ fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>
            A revision upload is saved as a draft. It is not submitted until you confirm it below.
          </div>
        </div>
      </div>

      {/* Revision history */}
      {submission && (
        <div style={cardStyle}>
          <h4 style={{ margin: 0 }}>Revision history ({submission.revisions.length})</h4>
          {history.length === 0 ? (
            <p style={{ margin: 0 }}>No revisions yet.</p>
          ) : (
            <ol
              style={{
                listStyle: 'none',
                margin: 0,
                padding: 0,
                display: 'grid',
                gap: '10px',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(240px, 100%), 1fr))',
              }}
            >
              {history.map((revision) => {
                const selected = revision.id === selectedRevisionId;
                return (
                  <li
                    key={revision.id}
                    style={{
                      border: selected ? '2px solid #4338ca' : '1px solid var(--border, #e2e8f0)',
                      borderRadius: '10px',
                      padding: '12px',
                      display: 'grid',
                      gap: '6px',
                      minWidth: 0,
                      overflowWrap: 'anywhere',
                    }}
                  >
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
                      <strong>Revision #{revision.number}</strong>
                      <span
                        style={badgeStyle(
                          revision.status === 'draft'
                            ? '#b45309'
                            : revision.status === 'submitted'
                              ? '#15803d'
                              : '#475569',
                        )}
                      >
                        {revision.status}
                      </span>
                      {selected && <span style={badgeStyle('#4338ca')}>selected</span>}
                    </div>
                    <div style={{ fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>
                      {formatTime(revision.createdAt)} · {truncateAddress(revision.createdBy)}
                    </div>
                    <div style={{ fontSize: '13px' }}>{revision.note || 'No note'}</div>
                    <div style={{ fontSize: '12px' }}>
                      {revision.evidence.fileName} · {formatBytes(revision.evidence.sizeBytes)}
                    </div>
                    <div style={{ fontSize: '11px', color: '#475569' }}>
                      Evidence id: <code>{revision.evidence.evidenceId}</code>
                    </div>
                    <div style={{ fontSize: '11px', color: '#4f46e5' }}>
                      Private evidence — authenticated access only
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                      <button
                        type="button"
                        style={{ ...buttonStyle, padding: '6px 10px' }}
                        onClick={() => onSelectRevision?.(revision.id)}
                        disabled={selected}
                      >
                        {selected ? 'Selected' : 'Select revision'}
                      </button>
                      <button
                        type="button"
                        style={{ ...buttonStyle, padding: '6px 10px' }}
                        onClick={() => onOpenEvidence?.(revision)}
                      >
                        View private evidence
                      </button>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}

          {/* Explicit submission confirmation */}
          {canConfirmDraft && selectedRevision && (
            <div
              style={{
                display: 'grid',
                gap: '8px',
                borderTop: '1px solid var(--border, #e2e8f0)',
                paddingTop: '12px',
              }}
            >
              <div style={{ fontSize: '13px' }}>
                Selected draft: <strong>Revision #{selectedRevision.number}</strong> ·{' '}
                {selectedRevision.evidence.fileName}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                <button
                  type="button"
                  style={primaryButtonStyle}
                  onClick={() => onOpenConfirm?.(selectedRevision.id)}
                >
                  Review and confirm submission
                </button>
              </div>
            </div>
          )}
          {confirm.status === 'error' && (
            <div role="alert" style={{ color: '#b91c1c', fontSize: '13px' }}>
              {confirm.message ?? 'Confirmation failed.'}
              {confirm.retryable && confirm.revisionId && (
                <button
                  type="button"
                  style={{ ...buttonStyle, marginLeft: '8px', padding: '5px 10px' }}
                  onClick={() => onOpenConfirm?.(confirm.revisionId!)}
                >
                  Try confirmation again
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Confirmation dialog */}
      {(confirm.status === 'dialog' || confirm.status === 'confirming') && selectedRevision && (
        <div
          ref={confirmDialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="delivery-confirm-title"
          onKeyDown={handleConfirmDialogKeyDown}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1000,
            background: 'rgba(2, 6, 23, 0.6)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
          }}
        >
          <div
            style={{
              ...cardStyle,
              width: 'min(440px, 100%)',
              maxHeight: '90vh',
              overflowY: 'auto',
              boxShadow: '0 24px 60px rgba(0,0,0,0.25)',
            }}
          >
            <h3
              id="delivery-confirm-title"
              ref={confirmHeadingRef}
              tabIndex={-1}
              style={{ margin: 0 }}
            >
              Confirm proof of delivery submission
            </h3>
            <p style={{ margin: 0, fontSize: '13px' }}>
              You are about to submit <strong>Revision #{selectedRevision.number}</strong> with{' '}
              <strong>{selectedRevision.evidence.fileName}</strong> ({formatBytes(selectedRevision.evidence.sizeBytes)}).
            </p>
            <p style={{ margin: 0, fontSize: '13px', color: '#92400e', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '8px', padding: '10px' }}>
              After you confirm, this revision is submitted to the counterparty and cannot be edited. Upload a new revision to correct it.
            </p>
            <p style={{ margin: 0, fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>
              Evidence stays private and is available only through authenticated access.
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', justifyContent: 'flex-end' }}>
              <button
                type="button"
                style={buttonStyle}
                onClick={onCancelConfirm}
                disabled={confirm.status === 'confirming'}
              >
                Cancel
              </button>
              <button
                type="button"
                style={{ ...primaryButtonStyle, opacity: confirm.status === 'confirming' ? 0.65 : 1 }}
                onClick={onConfirm}
                disabled={confirm.status === 'confirming'}
              >
                {confirm.status === 'confirming' ? 'Confirming…' : 'Confirm and submit'}
              </button>
            </div>
          </div>
        </div>
      )}
    </Wrapper>
  );
}

/**
 * Controller wiring the HTTP/fixture transport into the pure workflow state.
 */
export default function SellerDeliveryPanel({
  pactId,
  sellerAddress,
  transport,
}: SellerDeliveryPanelProps) {
  const transportImpl = useMemo(() => transport ?? createHttpDeliveryTransport(), [transport]);
  const [state, dispatch] = useReducer(deliveryReducer, initialState(pactId, sellerAddress));
  const pendingFileRef = useRef<UploadableFile | null>(null);
  const uploadKeyRef = useRef<string | null>(null);
  const confirmKeyRef = useRef<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const loadAbortRef = useRef<AbortController | null>(null);

  const load = () => {
    if (!sellerAddress) {
      dispatch({ type: 'WALLET_DISCONNECTED' });
      return;
    }
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    dispatch({ type: 'LOAD_STARTED', sellerAddress });
    transportImpl
      .fetchSubmission(pactId, sellerAddress, controller.signal)
      .then((submission) => {
        if (!controller.signal.aborted) dispatch({ type: 'LOAD_SUCCEEDED', submission });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) dispatch({ type: 'LOAD_FAILED', error });
      });
  };

  useEffect(() => {
    pendingFileRef.current = null;
    uploadKeyRef.current = null;
    confirmKeyRef.current = null;
    setLocalError(null);
    if (!sellerAddress) {
      dispatch({ type: 'WALLET_DISCONNECTED' });
      return;
    }
    load();
    return () => loadAbortRef.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pactId, sellerAddress, transportImpl]);

  useEffect(() => {
    // Clear the busy state if the wallet disconnects mid-session.
    if (!sellerAddress) dispatch({ type: 'WALLET_DISCONNECTED' });
  }, [sellerAddress]);

  const handleFileChange = (file: File | null) => {
    setLocalError(null);
    if (!file) return;
    const validation = validateUploadFile(file);
    if (!validation.ok) {
      pendingFileRef.current = null;
      dispatch({ type: 'FILE_INVALID', message: validation.message });
      setLocalError(validation.message);
      return;
    }
    const selected = toSelectedFile(file);
    const body: Blob = file as Blob;
    pendingFileRef.current = { ...selected, body };
    uploadKeyRef.current = null;
    dispatch({ type: 'FILE_SELECTED', file: selected });
  };

  const handleUpload = () => {
    if (state.phase !== 'ready' || !sellerAddress) return;
    const file = pendingFileRef.current;
    if (!file) {
      const message = 'Choose a file to upload.';
      setLocalError(message);
      dispatch({ type: 'FILE_INVALID', message });
      return;
    }
    setLocalError(null);
    const key = uploadKeyRef.current ?? idempotencyKey('delivery-revision');
    uploadKeyRef.current = key;
    dispatch({ type: 'UPLOAD_STARTED', file: toSelectedFile(file) });
    transportImpl
      .uploadRevision(
        {
          pactId,
          sellerAddress,
          file: toUploadableFile(file),
          note: '',
          idempotencyKey: key,
        },
        (percent) => dispatch({ type: 'UPLOAD_PROGRESS', percent }),
      )
      .then((submission) => {
        pendingFileRef.current = null;
        uploadKeyRef.current = null;
        dispatch({ type: 'UPLOAD_SUCCEEDED', submission });
      })
      .catch((error: unknown) => dispatch({ type: 'UPLOAD_FAILED', error }));
  };

  const handleConfirm = () => {
    if (state.phase !== 'ready' || !sellerAddress) return;
    const revisionId =
      state.confirm.status === 'dialog' || state.confirm.status === 'confirming'
        ? state.confirm.revisionId
        : null;
    if (!revisionId) return;
    const key = confirmKeyRef.current ?? idempotencyKey('delivery-confirm');
    confirmKeyRef.current = key;
    dispatch({ type: 'CONFIRM_STARTED', revisionId });
    transportImpl
      .confirmSubmission({ pactId, sellerAddress, revisionId, idempotencyKey: key })
      .then((submission) => {
        confirmKeyRef.current = null;
        dispatch({ type: 'CONFIRM_SUCCEEDED', submission });
      })
      .catch((error: unknown) => dispatch({ type: 'CONFIRM_FAILED', error }));
  };

  const handleOpenEvidence = (revision: DeliveryRevision) => {
    if (!sellerAddress) return;
    transportImpl
      .openPrivateEvidence({
        pactId,
        revisionId: revision.id,
        evidenceId: revision.evidence.evidenceId,
        sellerAddress,
      })
      .then((blob) => {
        // Local object URL only: it is created in this browser tab and never
        // stored, shared or rendered as a public evidence link.
        const localUrl = URL.createObjectURL(blob);
        window.open(localUrl, '_blank', 'noopener,noreferrer');
        window.setTimeout(() => URL.revokeObjectURL(localUrl), 60_000);
      })
      .catch((error: unknown) => {
        setLocalError(error instanceof Error ? error.message : 'Could not open private evidence.');
      });
  };

  return (
    <SellerDeliveryView
      state={state}
      localError={localError}
      onRetryLoad={load}
      onRefresh={load}
      onFileChange={handleFileChange}
      onUpload={handleUpload}
      onSelectRevision={(revisionId) => dispatch({ type: 'REVISION_SELECTED', revisionId })}
      onOpenConfirm={(revisionId) => {
        confirmKeyRef.current = null;
        dispatch({ type: 'CONFIRM_OPENED', revisionId });
      }}
      onCancelConfirm={() => dispatch({ type: 'CONFIRM_CANCELLED' })}
      onConfirm={handleConfirm}
      onDismissNotice={() => dispatch({ type: 'DISMISS_NOTICE' })}
      onOpenEvidence={handleOpenEvidence}
    />
  );
}

export { formatBytes, formatTime, truncateAddress };
export type { DeliverySubmission };
