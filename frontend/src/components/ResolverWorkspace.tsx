import React, { useMemo, useState } from 'react';
import { ShieldCheck, FileText, Scale, CheckCircle2, AlertTriangle, Lock, History } from 'lucide-react';
import { useWallet } from '../context/WalletContext';
import {
  appendResolverAuditEntry,
  buildResolutionSigningPreview,
  formatMinorAsset,
  validateAllocation,
  validateResolverAuthorization,
  type ResolutionSigningPreview,
  type ResolverAuditEntry,
  type ResolverCase,
} from '../lib/resolverWorkspace';

export interface ResolverWorkspaceProps {
  cases: readonly ResolverCase[];
  onSignResolution?: (
    preview: ResolutionSigningPreview,
  ) => Promise<{ txHash: string }>;
}

export const ResolverWorkspace: React.FC<ResolverWorkspaceProps> = ({
  cases,
  onSignResolution,
}) => {
  const { address, isConnected } = useWallet();
  const [selectedPactId, setSelectedPactId] = useState<string>(cases[0]?.pactId ?? '');
  const activeCase = useMemo(
    () => cases.find((c) => c.pactId === selectedPactId) ?? cases[0] ?? null,
    [cases, selectedPactId],
  );

  const [sellerAmountInput, setSellerAmountInput] = useState<string>(
    activeCase ? String(activeCase.escrowAmountMinor) : '0',
  );
  const [buyerRefundInput, setBuyerRefundInput] = useState<string>('0');
  const [rationale, setRationale] = useState<string>('');
  const [explicitConfirm, setExplicitConfirm] = useState<boolean>(false);
  const [evidenceReviewed, setEvidenceReviewed] = useState<boolean>(false);
  const [isSigning, setIsSigning] = useState<boolean>(false);
  const [signError, setSignError] = useState<string | null>(null);
  const [signedTxHash, setSignedTxHash] = useState<string | null>(null);
  const [auditTrace, setAuditTrace] = useState<ResolverAuditEntry[]>(() =>
    activeCase
      ? [
          {
            id: 'audit-init',
            timestamp: activeCase.disputeOpenedAt,
            actorAddress: activeCase.disputeOpenedBy === 'buyer' ? activeCase.buyerAddress : activeCase.sellerAddress,
            action: 'CASE_OPENED',
            details: `Dispute opened by ${activeCase.disputeOpenedBy}: ${activeCase.disputeReason}`,
          },
        ]
      : [],
  );

  if (!activeCase) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
        No disputed cases are currently assigned for resolver review.
      </div>
    );
  }

  const sellerAmountMinor = Number(sellerAmountInput);
  const buyerRefundMinor = Number(buyerRefundInput);

  const allocation = validateAllocation(
    activeCase.escrowAmountMinor,
    Number.isFinite(sellerAmountMinor) ? sellerAmountMinor : -1,
    Number.isFinite(buyerRefundMinor) ? buyerRefundMinor : -1,
  );
  const authCheck = validateResolverAuthorization(activeCase, address);

  const preview: ResolutionSigningPreview | null = (() => {
    if (!allocation.valid || !authCheck.authorized || rationale.trim().length < 10) {
      return null;
    }
    try {
      return buildResolutionSigningPreview({
        caseItem: activeCase,
        connectedAddress: address,
        sellerAmountMinor,
        buyerRefundMinor,
        rationale,
      });
    } catch {
      return null;
    }
  })();

  const applyPreset = (sellerShareMinor: number) => {
    const buyerShareMinor = activeCase.escrowAmountMinor - sellerShareMinor;
    setSellerAmountInput(String(sellerShareMinor));
    setBuyerRefundInput(String(buyerShareMinor));
    setSignedTxHash(null);
    setSignError(null);
    setAuditTrace((prev) =>
      appendResolverAuditEntry(prev, {
        actorAddress: address ?? 'unconnected',
        action: 'ALLOCATION_VALIDATED',
        details: `Proposed split: Seller ${formatMinorAsset(sellerShareMinor, activeCase.decimals, activeCase.asset)}, Buyer ${formatMinorAsset(buyerShareMinor, activeCase.decimals, activeCase.asset)}`,
      }),
    );
  };

  const handleMarkEvidenceReviewed = (checked: boolean) => {
    setEvidenceReviewed(checked);
    if (checked) {
      setAuditTrace((prev) =>
        appendResolverAuditEntry(prev, {
          actorAddress: address ?? 'unconnected',
          action: 'EVIDENCE_REVIEWED',
          details: `Reviewed ${activeCase.evidence.length} immutable evidence artifact(s) for ${activeCase.pactId}.`,
        }),
      );
    }
  };

  const handleSignSubmit = async () => {
    setSignError(null);
    if (!preview || !explicitConfirm || !evidenceReviewed) {
      setSignError(
        'Review immutable evidence, validate allocation, enter rationale, and confirm the recipient preview before signing.',
      );
      return;
    }

    setIsSigning(true);
    try {
      const result = onSignResolution
        ? await onSignResolution(preview)
        : { txHash: `sim-${Date.now().toString(16)}` };
      setSignedTxHash(result.txHash);
      setAuditTrace((prev) =>
        appendResolverAuditEntry(prev, {
          actorAddress: activeCase.resolverAddress,
          action: 'SIGNED_AND_SUBMITTED',
          details: preview.previewSummary,
          recipients: preview.recipients,
          txHash: result.txHash,
        }),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to sign resolution.';
      setSignError(message);
      setAuditTrace((prev) =>
        appendResolverAuditEntry(prev, {
          actorAddress: address ?? 'unconnected',
          action: 'SIGNING_REJECTED',
          details: message,
        }),
      );
    } finally {
      setIsSigning(false);
    }
  };

  return (
    <div className="space-y-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-indigo-600">
            <Scale className="h-4 w-4" />
            Constrained Resolver Review &amp; Signing Workspace
          </div>
          <h2 className="mt-1 text-xl font-bold text-slate-900">
            {activeCase.title} ({activeCase.pactId})
          </h2>
        </div>
        {cases.length > 1 && (
          <select
            aria-label="Select disputed case"
            value={activeCase.pactId}
            onChange={(e) => setSelectedPactId(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800"
          >
            {cases.map((c) => (
              <option key={c.pactId} value={c.pactId}>
                {c.pactId} — {c.title}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* Authorization Banner */}
      <div
        className={`flex items-start gap-3 rounded-xl border p-4 text-sm ${
          authCheck.authorized
            ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
            : 'border-amber-200 bg-amber-50 text-amber-900'
        }`}
      >
        {authCheck.authorized ? (
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
        ) : (
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
        )}
        <div>
          <div className="font-semibold">
            {authCheck.authorized
              ? 'Designated Resolver Authenticated'
              : 'Resolver Signing Gated'}
          </div>
          <div className="mt-0.5">
            {authCheck.authorized
              ? `Connected as designated resolver ${activeCase.resolverAddress}.`
              : authCheck.reason}
          </div>
        </div>
      </div>

      {/* 1. Immutable Agreement & Evidence */}
      <section className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <Lock className="h-4 w-4 text-slate-500" />
            Immutable Agreement &amp; Evidence
          </h3>
          <span className="rounded-full bg-slate-200 px-2.5 py-0.5 text-xs font-medium text-slate-700">
            Read-Only
          </span>
        </div>

        <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
          <div>
            <dt className="font-medium text-slate-500">Locked Escrow</dt>
            <dd className="font-mono font-semibold text-slate-900">
              {formatMinorAsset(activeCase.escrowAmountMinor, activeCase.decimals, activeCase.asset)}
            </dd>
          </div>
          <div>
            <dt className="font-medium text-slate-500">Agreement Terms Hash</dt>
            <dd className="truncate font-mono text-slate-800">{activeCase.termsHash}</dd>
          </div>
          <div>
            <dt className="font-medium text-slate-500">Seller (Payee)</dt>
            <dd className="truncate font-mono text-slate-800">{activeCase.sellerAddress}</dd>
          </div>
          <div>
            <dt className="font-medium text-slate-500">Buyer (Refund Target)</dt>
            <dd className="truncate font-mono text-slate-800">{activeCase.buyerAddress}</dd>
          </div>
        </dl>

        <p className="rounded-lg border border-slate-200 bg-white p-3 text-xs text-slate-700">
          <strong className="text-slate-900">Terms:</strong> {activeCase.termsSummary}
        </p>

        <div className="space-y-2">
          <div className="text-xs font-semibold text-slate-700">
            Submitted Evidence ({activeCase.evidence.length})
          </div>
          {activeCase.evidence.map((ev) => (
            <div
              key={ev.id}
              className="flex flex-col gap-1 rounded-lg border border-slate-200 bg-white p-3 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-semibold text-slate-900">
                  <FileText className="h-3.5 w-3.5 text-indigo-500" />
                  {ev.kind} ({ev.role})
                </span>
                <span className="font-mono text-[11px] text-slate-500">{ev.submittedAt}</span>
              </div>
              <p className="text-slate-700">{ev.summary}</p>
              <div className="truncate font-mono text-[11px] text-slate-500">
                Ref: {ev.reference} • SHA-256: {ev.sha256}
              </div>
            </div>
          ))}
        </div>

        <label className="flex items-center gap-2 pt-1 text-xs font-medium text-slate-800">
          <input
            type="checkbox"
            checked={evidenceReviewed}
            onChange={(e) => handleMarkEvidenceReviewed(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300 text-indigo-600"
          />
          I have reviewed the immutable agreement terms and all attached evidence.
        </label>
      </section>

      {/* 2. Allocation Validation */}
      <section className="space-y-4 rounded-xl border border-slate-200 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900">Allocation &amp; Conservation Check</h3>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => applyPreset(activeCase.escrowAmountMinor)}
              className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              100% Seller
            </button>
            <button
              type="button"
              onClick={() => applyPreset(Math.floor(activeCase.escrowAmountMinor / 2))}
              className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              50 / 50 Split
            </button>
            <button
              type="button"
              onClick={() => applyPreset(0)}
              className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              100% Buyer Refund
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="resolver-seller-amount"
              className="block text-xs font-medium text-slate-700"
            >
              Seller Payout (minor units)
            </label>
            <input
              id="resolver-seller-amount"
              type="number"
              min={0}
              max={activeCase.escrowAmountMinor}
              value={sellerAmountInput}
              onChange={(e) => {
                setSellerAmountInput(e.target.value);
                setSignedTxHash(null);
              }}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
            />
          </div>
          <div>
            <label
              htmlFor="resolver-buyer-refund"
              className="block text-xs font-medium text-slate-700"
            >
              Buyer Refund (minor units)
            </label>
            <input
              id="resolver-buyer-refund"
              type="number"
              min={0}
              max={activeCase.escrowAmountMinor}
              value={buyerRefundInput}
              onChange={(e) => {
                setBuyerRefundInput(e.target.value);
                setSignedTxHash(null);
              }}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
            />
          </div>
        </div>

        {!allocation.valid ? (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800">
            {allocation.error}
          </div>
        ) : (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
            Conservation verified ({allocation.resolutionKind}):{' '}
            {formatMinorAsset(sellerAmountMinor, activeCase.decimals, activeCase.asset)} to Seller +{' '}
            {formatMinorAsset(buyerRefundMinor, activeCase.decimals, activeCase.asset)} to Buyer ={' '}
            {formatMinorAsset(activeCase.escrowAmountMinor, activeCase.decimals, activeCase.asset)}.
          </div>
        )}

        <div>
          <label htmlFor="resolver-rationale" className="block text-xs font-medium text-slate-700">
            Resolution Rationale (recorded in audit trace)
          </label>
          <textarea
            id="resolver-rationale"
            rows={2}
            value={rationale}
            onChange={(e) => setRationale(e.target.value)}
            placeholder="Summarize the evidence basis for this allocation (min 10 characters)..."
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
          />
        </div>
      </section>

      {/* 3. Explicit Signing & Recipient/Amount Preview */}
      <section className="space-y-3 rounded-xl border border-indigo-200 bg-indigo-50/50 p-4">
        <h3 className="text-sm font-bold text-slate-900">
          Explicit Signing — Recipient &amp; Amount Preview
        </h3>
        {preview ? (
          <div className="space-y-2 rounded-lg border border-indigo-200 bg-white p-3 text-xs">
            {preview.recipients.map((r) => (
              <div key={r.role} className="flex items-center justify-between gap-2">
                <div>
                  <span className="font-semibold uppercase text-slate-700">{r.role}:</span>{' '}
                  <span className="font-mono text-slate-600">{r.address}</span>
                </div>
                <div className="font-mono font-bold text-slate-900">{r.formattedAmount}</div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-slate-600">
            Connect as the designated resolver, validate a balanced allocation, and enter a
            rationale to generate the signing preview.
          </p>
        )}

        <label className="flex items-center gap-2 text-xs font-medium text-slate-800">
          <input
            type="checkbox"
            checked={explicitConfirm}
            onChange={(e) => setExplicitConfirm(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300 text-indigo-600"
          />
          I confirm the exact recipient addresses and settlement amounts above and authorize
          signing.
        </label>

        {signError && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
            {signError}
          </div>
        )}

        {signedTxHash && (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            Resolution signed and recorded. Transaction hash:{' '}
            <span className="font-mono">{signedTxHash}</span>
          </div>
        )}

        <button
          type="button"
          disabled={
            !isConnected ||
            !authCheck.authorized ||
            !preview ||
            !evidenceReviewed ||
            !explicitConfirm ||
            isSigning
          }
          onClick={handleSignSubmit}
          className="inline-flex items-center justify-center rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-300"
        >
          {isSigning ? 'Awaiting Resolver Signature...' : 'Sign & Submit Resolution'}
        </button>
      </section>

      {/* 4. Audit Trace */}
      <section className="space-y-2 rounded-xl border border-slate-200 p-4">
        <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
          <History className="h-4 w-4 text-slate-500" />
          Resolver Audit Trace
        </h3>
        <ul className="space-y-2">
          {auditTrace.map((entry) => (
            <li
              key={entry.id}
              className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-900">{entry.action}</span>
                <span className="font-mono text-[11px] text-slate-500">{entry.timestamp}</span>
              </div>
              <div className="mt-0.5 text-slate-700">{entry.details}</div>
              <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                Actor: {entry.actorAddress}
                {entry.txHash ? ` • Tx: ${entry.txHash}` : ''}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
};

export default ResolverWorkspace;
