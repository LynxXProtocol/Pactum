/**
 * Accessible transaction preview dialog + promise gate (PACT-105 / #447).
 *
 * Every money action shows this dialog — signer, network, token, amounts,
 * destination and warnings — before the wallet is asked to approve anything.
 * Blocked/stale/disconnected/error previews render their reason and keep the
 * confirm button disabled; they can only be dismissed.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatPreviewAmount, type TransactionPreview } from '../../../lib/transactionPreview';

const STATUS_TEXT: Readonly<Record<TransactionPreview['status'], string>> = {
  ready: 'Review this action before your wallet asks for approval.',
  blocked: 'This action was blocked before wallet approval. Nothing was sent.',
  'wallet-disconnected': 'Wallet disconnected. Connect your wallet to approve this action.',
  loading: 'Preparing your transaction preview…',
  empty: 'No transaction to preview yet.',
  error: 'The transaction preview could not be prepared. Nothing was sent.',
  stale: 'This preview is stale. Rebuild the transaction to review fresh details.',
};

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'minmax(96px, 140px) 1fr',
        gap: '6px 12px',
        padding: '8px 0',
        borderBottom: '1px solid rgba(148, 163, 184, 0.25)',
      }}
    >
      <dt style={{ fontWeight: 600, opacity: 0.75 }}>{label}</dt>
      <dd style={{ margin: 0, overflowWrap: 'anywhere', minWidth: 0 }}>{children}</dd>
    </div>
  );
}

/** Inline preview summary (same fields as the dialog) for embedded flows. */
export function TransactionPreviewSummary({ preview }: { preview: TransactionPreview }) {
  return (
    <section
      aria-label={`Transaction preview: ${preview.actionLabel}`}
      data-testid="transaction-preview"
      data-status={preview.status}
    >
      <p role={preview.canConfirm ? 'status' : 'alert'} aria-live="polite">
        {STATUS_TEXT[preview.status]}
      </p>
      <dl style={{ margin: 0 }}>
        <Row label="Signer">{preview.signerAddress ?? 'Wallet disconnected'}</Row>
        <Row label="Network">{preview.networkLabel}</Row>
        <Row label="Token">
          {preview.token
            ? `${preview.token.code} (${preview.token.assetId})${preview.token.supported ? '' : ' — unrecognized'}`
            : 'No token transfer'}
        </Row>
        {preview.amounts.length > 0 ? (
          preview.amounts.map((amount) => (
            <Row key={amount.label} label={amount.label}>
              {amount.formatted} {preview.token?.code ?? ''}
              <span style={{ opacity: 0.65 }}> ({amount.amountRaw} base units)</span>
            </Row>
          ))
        ) : (
          <Row label="Amount">No funds move in this action</Row>
        )}
        <Row label={preview.destinationLabel}>{preview.destination ?? 'Not applicable'}</Row>
        {preview.contractId && <Row label="Contract">{preview.contractId}</Row>}
        {preview.functionName && <Row label="Function">{preview.functionName}</Row>}
        {preview.feeStroops && (
          <Row label="Network fee">
            {formatPreviewAmount(preview.feeStroops, 7)} XLM ({preview.feeStroops} stroops)
          </Row>
        )}
      </dl>
      {preview.warnings.length > 0 && (
        <ul aria-label="Warnings" style={{ margin: '12px 0 0', paddingLeft: '20px' }}>
          {preview.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      {preview.blockers.length > 0 && (
        <ul
          aria-label="Why this action is blocked"
          style={{ margin: '12px 0 0', paddingLeft: '20px', color: '#b91c1c' }}
        >
          {preview.blockers.map((blocker) => (
            <li key={`${blocker.code}-${blocker.message}`}>
              {blocker.message} <code>({blocker.code})</code>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export interface TransactionPreviewDialogProps {
  preview: TransactionPreview;
  onConfirm: () => void;
  onCancel: () => void;
}

export function TransactionPreviewDialog({
  preview,
  onConfirm,
  onCancel,
}: TransactionPreviewDialogProps) {
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    (preview.canConfirm ? confirmRef.current : cancelRef.current)?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel, preview.canConfirm]);

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1100,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
        background: 'rgba(2, 6, 23, 0.72)',
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="tx-preview-title"
        aria-describedby="tx-preview-status"
        data-testid="transaction-preview"
        data-status={preview.status}
        style={{
          background: 'var(--card-bg, #ffffff)',
          color: 'var(--text-primary, #0f172a)',
          borderRadius: '16px',
          width: '100%',
          maxWidth: 'min(560px, calc(100vw - 32px))',
          maxHeight: 'calc(100dvh - 32px)',
          overflowY: 'auto',
          padding: '20px',
          boxSizing: 'border-box',
        }}
      >
        <h2 id="tx-preview-title" style={{ margin: '0 0 4px', fontSize: '20px' }}>
          {preview.actionLabel}
        </h2>
        <div id="tx-preview-status">
          <TransactionPreviewSummary preview={preview} />
        </div>

        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '10px',
            justifyContent: 'flex-end',
            marginTop: '18px',
          }}
        >
          <button type="button" ref={cancelRef} onClick={onCancel}>
            {preview.canConfirm ? 'Cancel' : 'Close'}
          </button>
          <button
            type="button"
            ref={confirmRef}
            onClick={onConfirm}
            disabled={!preview.canConfirm}
            aria-disabled={!preview.canConfirm}
          >
            Confirm in wallet
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Promise gate for signing paths: `confirmTransactionPreview(preview)`
 * resolves true only when the user confirms a ready preview. Render
 * `transactionPreviewDialog` somewhere in the tree.
 */
export function useTransactionPreviewGate() {
  const [pending, setPending] = useState<{
    preview: TransactionPreview;
    resolve: (approved: boolean) => void;
  } | null>(null);

  const confirmTransactionPreview = useCallback(
    (preview: TransactionPreview) =>
      new Promise<boolean>((resolve) => {
        setPending((current) => {
          current?.resolve(false);
          return { preview, resolve };
        });
      }),
    [],
  );

  const settle = useCallback((approved: boolean) => {
    setPending((current) => {
      current?.resolve(approved);
      return null;
    });
  }, []);

  const transactionPreviewDialog = pending ? (
    <TransactionPreviewDialog
      preview={pending.preview}
      onConfirm={() => settle(true)}
      onCancel={() => settle(false)}
    />
  ) : null;

  return { confirmTransactionPreview, transactionPreviewDialog };
}
