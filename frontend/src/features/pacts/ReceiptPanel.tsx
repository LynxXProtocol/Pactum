import { useEffect, useMemo, useReducer, useRef } from 'react';
import type { ReactNode } from 'react';
import { createHttpReceiptTransport, type ReceiptTransport } from './receiptApi';
import {
  downloadReceipt,
  type ReceiptDownloadResult,
  type ReceiptExportFormat,
} from './receiptExport';
import {
  explorerUrl,
  formatReceiptAmount,
  formatReceiptDateTime,
  getReceiptStatusMeta,
  shortHash,
  truncateAddress,
} from './receiptFormat';
import type { PaymentReceipt } from './receiptTypes';
import {
  initialState,
  receiptReducer,
  type ReceiptExportState,
  type ReceiptViewState,
} from './receiptWorkflow';

export interface ReceiptPanelProps {
  pactId: string;
  /** Connected buyer or seller address; null when the wallet is disconnected. */
  viewerAddress: string | null;
  /** Injectable transport for tests/fixtures; defaults to authenticated HTTP. */
  transport?: ReceiptTransport;
  onConnectWallet?: () => void;
  /** Injectable download for tests/fixtures; defaults to the browser download. */
  exporter?: (receipt: PaymentReceipt, format: ReceiptExportFormat) => ReceiptDownloadResult;
}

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

const TONE_COLORS = {
  success: '#15803d',
  progress: '#4338ca',
  neutral: '#475569',
  attention: '#b45309',
} as const;

const Wrapper = ({ children }: { children: ReactNode }) => (
  <section
    aria-label="Payment receipt"
    style={{ display: 'grid', gap: '14px', width: '100%', maxWidth: '100%', minWidth: 0 }}
  >
    {children}
  </section>
);

export interface ReceiptViewProps {
  state: ReceiptViewState;
  onRetryLoad?: () => void;
  onRefresh?: () => void;
  onConnectWallet?: () => void;
  onExport?: (format: ReceiptExportFormat) => void;
  onDismissNotice?: () => void;
}

function explorerReferenceText(receipt: PaymentReceipt): ReactNode {
  if (!receipt.explorerRef) {
    return <span>No public transaction reference yet.</span>;
  }
  const { transactionHash, ledger } = receipt.explorerRef;
  const href = explorerUrl(receipt.network, transactionHash);
  const ledgerText = ledger ? ` · Ledger ${ledger}` : '';
  if (!href) {
    return (
      <span>
        <code>{transactionHash}</code>
        {ledgerText} (no explorer link for this network)
      </span>
    );
  }
  return (
    <span>
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        style={{ color: '#4f46e5', fontWeight: 700, overflowWrap: 'anywhere' }}
      >
        View on Stellar Expert: {shortHash(transactionHash)}
      </a>
      {ledgerText}
    </span>
  );
}

function amountLine(value: string, decimals: number, code: string): string {
  return `${formatReceiptAmount(value, decimals)} ${code}`;
}

function ExportStateBlock({
  exportState,
  receipt,
  onExport,
}: {
  exportState: ReceiptExportState;
  receipt: PaymentReceipt;
  onExport?: (format: ReceiptExportFormat) => void;
}) {
  if (exportState.status === 'exporting') {
    return (
      <div role="status" aria-live="polite" style={{ fontSize: '13px' }}>
        Preparing {exportState.format === 'csv' ? 'CSV' : 'JSON'} export…
      </div>
    );
  }
  if (exportState.status === 'error') {
    return (
      <div role="alert" style={{ color: '#b91c1c', fontSize: '13px' }}>
        Export failed: {exportState.message ?? 'Could not export the receipt.'}
        {exportState.retryable && (
          <button
            type="button"
            style={{ ...buttonStyle, marginLeft: '8px', padding: '5px 10px' }}
            onClick={() => onExport?.(exportState.format ?? 'json')}
          >
            Try export again
          </button>
        )}
      </div>
    );
  }
  if (receipt.stale) {
    return (
      <p style={{ margin: 0, fontSize: '12px', color: '#92400e' }}>
        Refresh the stale receipt before exporting.
      </p>
    );
  }
  return null;
}

/**
 * Presentational view with explicit wallet-disconnected, loading, empty,
 * error, stale, ready and export states. Exported separately so each state can
 * be rendered deterministically without a browser.
 */
export function ReceiptView({
  state,
  onRetryLoad,
  onRefresh,
  onConnectWallet,
  onExport,
  onDismissNotice,
}: ReceiptViewProps) {
  if (state.phase === 'wallet_disconnected') {
    return (
      <Wrapper>
        <div style={cardStyle} role="status" aria-live="polite">
          <h3 style={{ margin: 0 }}>Payment receipt</h3>
          <p style={{ margin: 0, color: 'var(--text-secondary, #475569)' }}>
            Connect a wallet to view the private payment receipt for pact #{state.pactId}.
          </p>
          {onConnectWallet && (
            <div>
              <button type="button" style={primaryButtonStyle} onClick={onConnectWallet}>
                Connect wallet
              </button>
            </div>
          )}
        </div>
      </Wrapper>
    );
  }

  if (state.phase === 'loading') {
    return (
      <Wrapper>
        <div style={cardStyle} role="status" aria-live="polite" aria-busy="true">
          <h3 style={{ margin: 0 }}>Payment receipt</h3>
          <p style={{ margin: 0 }}>Loading payment receipt…</p>
        </div>
      </Wrapper>
    );
  }

  if (state.phase === 'error') {
    return (
      <Wrapper>
        <div style={cardStyle} role="alert">
          <h3 style={{ margin: 0 }}>Could not load payment receipt</h3>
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

  const { receipt, refreshing, refreshError, export: exportState, notice, pactId } = state;
  const isExporting = exportState.status === 'exporting';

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
            <h3 style={{ margin: 0 }}>Payment receipt · Pact #{pactId}</h3>
            <p style={{ margin: '4px 0 0', fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>
              Private evidence and agreement terms are never shown or exported.
            </p>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            {receipt && (
              <span style={badgeStyle('#475569')}>
                {receipt.network} · {receipt.receiptVersion}
              </span>
            )}
            <button
              type="button"
              style={refreshing ? disabledButtonStyle : buttonStyle}
              onClick={onRefresh}
              disabled={refreshing}
              aria-label="Refresh payment receipt"
            >
              {refreshing ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
        </div>

        {receipt?.stale && (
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
            This receipt may be stale. Refresh before you rely on the outcome or export it.
          </div>
        )}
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

        {!receipt ? (
          <div role="status" style={{ padding: '10px 12px', background: '#f8fafc', borderRadius: '10px' }}>
            <strong>No receipt available yet.</strong>
            <div style={{ fontSize: '13px', color: 'var(--text-secondary, #475569)' }}>
              A receipt appears after this pact has a recorded payment event. Refresh to check again.
            </div>
          </div>
        ) : (
          <ReceiptDetails
            receipt={receipt}
            exportState={exportState}
            isExporting={isExporting}
            onExport={onExport}
          />
        )}
      </div>
    </Wrapper>
  );
}

function ReceiptDetails({
  receipt,
  exportState,
  isExporting,
  onExport,
}: {
  receipt: PaymentReceipt;
  exportState: ReceiptExportState;
  isExporting: boolean;
  onExport?: (format: ReceiptExportFormat) => void;
}) {
  const meta = getReceiptStatusMeta(receipt);
  const color = TONE_COLORS[meta.tone];
  const settledPaid =
    receipt.outcome === 'paid' ||
    receipt.outcome === 'late_paid' ||
    receipt.outcome === 'split_resolved';
  const refundsBuyer =
    receipt.outcome === 'refunded' ||
    receipt.outcome === 'cancelled' ||
    receipt.outcome === 'split_resolved';
  const unsettled =
    !settledPaid && !refundsBuyer;
  const code = receipt.asset.code;
  const exportDisabled = isExporting || receipt.stale === true;

  return (
    <>
      <div
        role="status"
        aria-live="polite"
        style={{
          display: 'grid',
          gap: '6px',
          padding: '12px',
          borderRadius: '10px',
          border: `1px solid ${color}55`,
          background: `${color}0d`,
          overflowWrap: 'anywhere',
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
          <span style={badgeStyle(color)}>{meta.label}</span>
          <span style={{ fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>
            Receipt <code>{receipt.receiptId}</code>
          </span>
        </div>
        <div style={{ fontSize: '13px' }}>{meta.description}</div>
        <div style={{ fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>
          Issued {formatReceiptDateTime(receipt.issuedAt)} · Buyer {truncateAddress(receipt.buyer)} ·
          Seller {truncateAddress(receipt.seller)}
        </div>
      </div>

      <dl
        aria-label="Receipt amounts and fees"
        style={{
          margin: 0,
          display: 'grid',
          gap: '10px',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))',
        }}
      >
        <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          <dt style={{ fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>Gross amount</dt>
          <dd style={{ margin: 0, fontWeight: 700 }}>
            {amountLine(receipt.amounts.gross, receipt.decimals, code)}
          </dd>
        </div>
        <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          <dt style={{ fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>
            Protocol &amp; network fee
          </dt>
          <dd style={{ margin: 0, fontWeight: 700 }}>
            {amountLine(receipt.amounts.fee, receipt.decimals, code)}
          </dd>
        </div>
        <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          <dt style={{ fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>Seller payout</dt>
          <dd style={{ margin: 0, fontWeight: 700 }}>
            {settledPaid
              ? amountLine(receipt.amounts.net, receipt.decimals, code)
              : receipt.outcome === 'refunded' || receipt.outcome === 'cancelled'
                ? 'Nothing paid to seller'
                : 'Not settled yet'}
          </dd>
        </div>
        {refundsBuyer && (
          <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            <dt style={{ fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>
              Refund to buyer
            </dt>
            <dd style={{ margin: 0, fontWeight: 700 }}>
              {amountLine(receipt.amounts.refund ?? '0', receipt.decimals, code)}
            </dd>
          </div>
        )}
      </dl>

      {unsettled && (
        <p style={{ margin: 0, fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>
          Amounts show the agreed escrow. Payout and fee settlement are not final until the outcome
          is settled and confirmed.
        </p>
      )}

      <div style={{ display: 'grid', gap: '6px', fontSize: '13px', overflowWrap: 'anywhere' }}>
        <div>
          <strong>Explorer reference: </strong>
          {explorerReferenceText(receipt)}
        </div>
        {receipt.deliveryConfirmation && (
          <div style={{ fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>
            Delivery confirmation receipt: <code>{receipt.deliveryConfirmation.receiptId}</code> ·
            Revision <code>{receipt.deliveryConfirmation.revisionId}</code> ·{' '}
            {formatReceiptDateTime(receipt.deliveryConfirmation.confirmedAt)}
          </div>
        )}
        <div style={{ fontSize: '12px', color: '#4f46e5' }}>
          Private delivery evidence and agreement terms stay behind authenticated access and are
          excluded from exports.
        </div>
      </div>

      <div
        style={{
          display: 'grid',
          gap: '8px',
          borderTop: '1px solid var(--border, #e2e8f0)',
          paddingTop: '12px',
        }}
      >
        <h4 style={{ margin: 0 }}>Export receipt</h4>
        <p style={{ margin: 0, fontSize: '12px', color: 'var(--text-secondary, #64748b)' }}>
          Download a JSON or CSV record with amounts, fees, outcome and the public explorer
          reference. No private evidence, private terms or signing material is included.
        </p>
        <ExportStateBlock exportState={exportState} receipt={receipt} onExport={onExport} />
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
          <button
            type="button"
            style={exportDisabled ? disabledButtonStyle : primaryButtonStyle}
            onClick={() => onExport?.('json')}
            disabled={exportDisabled}
          >
            Export JSON
          </button>
          <button
            type="button"
            style={exportDisabled ? disabledButtonStyle : buttonStyle}
            onClick={() => onExport?.('csv')}
            disabled={exportDisabled}
          >
            Export CSV
          </button>
        </div>
      </div>
    </>
  );
}

function defaultExporter(
  receipt: PaymentReceipt,
  format: ReceiptExportFormat,
): ReceiptDownloadResult {
  return downloadReceipt(receipt, format);
}

/**
 * Controller wiring the HTTP/fixture receipt transport into the pure workflow
 * state and private-safe export.
 */
export default function ReceiptPanel({
  pactId,
  viewerAddress,
  transport,
  onConnectWallet,
  exporter = defaultExporter,
}: ReceiptPanelProps) {
  const transportImpl = useMemo(() => transport ?? createHttpReceiptTransport(), [transport]);
  const [state, dispatch] = useReducer(receiptReducer, initialState(pactId, viewerAddress));
  const loadAbortRef = useRef<AbortController | null>(null);

  const load = () => {
    if (!viewerAddress) {
      dispatch({ type: 'WALLET_DISCONNECTED' });
      return;
    }
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    dispatch({ type: 'LOAD_STARTED', viewerAddress });
    transportImpl
      .fetchReceipt(pactId, viewerAddress, controller.signal)
      .then((receipt) => {
        if (!controller.signal.aborted) dispatch({ type: 'LOAD_SUCCEEDED', receipt });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) dispatch({ type: 'LOAD_FAILED', error });
      });
  };

  useEffect(() => {
    if (!viewerAddress) {
      dispatch({ type: 'WALLET_DISCONNECTED' });
      return;
    }
    load();
    return () => loadAbortRef.current?.abort();
  }, [pactId, viewerAddress, transportImpl]);

  useEffect(() => {
    if (!viewerAddress) dispatch({ type: 'WALLET_DISCONNECTED' });
  }, [viewerAddress]);

  const handleExport = (format: ReceiptExportFormat) => {
    if (state.phase !== 'ready' || !state.receipt) return;
    if (state.receipt.stale) return;
    const receipt = state.receipt;
    dispatch({ type: 'EXPORT_STARTED', format });
    Promise.resolve()
      .then(() => exporter(receipt, format))
      .then((result) => {
        dispatch({ type: 'EXPORT_SUCCEEDED', format, fileName: result.fileName });
      })
      .catch((error: unknown) => {
        dispatch({ type: 'EXPORT_FAILED', format, error });
      });
  };

  return (
    <ReceiptView
      state={state}
      onRetryLoad={load}
      onRefresh={load}
      onConnectWallet={onConnectWallet}
      onExport={handleExport}
      onDismissNotice={() => dispatch({ type: 'DISMISS_NOTICE' })}
    />
  );
}

export { amountLine };
export type { ReceiptExportState, PaymentReceipt };
