import React, { useEffect, useId, useMemo, useReducer, useRef, useState } from 'react';
import {
  SellerAgreementApiError,
  type SellerAgreementTransport,
  type SellerAuthContext,
  type SellerFieldKey,
  type SellerInvitationSummary,
  type SupportedCurrency,
} from './sellerAgreementTypes';
import {
  INVITATION_EXPIRY_OPTIONS,
  SUPPORTED_CURRENCIES,
  buildSellerCanonicalIntent,
  buildSellerShareUrl,
  computeClientTermsHash,
  deriveInvitationStatus,
  formatMinorAmount,
  formValuesFromPactRecord,
  toRedactedSellerDiagnostic,
  truncateSellerAddress,
  validateSellerAgreementForm,
} from './sellerAgreementValidation';
import {
  createInitialSellerState,
  sellerWorkflowReducer,
  type SellerRetryRequest,
} from './sellerAgreementWorkflow';
import './SellerAgreementPanel.css';

export interface SellerAgreementPanelProps {
  readonly walletAddress: string | null;
  readonly supportedNetwork?: boolean;
  readonly networkLabel?: string;
  readonly networkPassphrase?: string;
  readonly authToken?: string | null;
  readonly sessionEpoch?: number;
  readonly requireAuthToken?: boolean;
  readonly transport: SellerAgreementTransport;
  readonly shareOrigin?: string;
  readonly initialPactId?: string | null;
  readonly onConnectWallet?: () => void;
  readonly onAuthenticateWallet?: () => Promise<void> | void;
  readonly onDiagnostic?: (event: ReturnType<typeof toRedactedSellerDiagnostic>) => void;
  readonly now?: () => number;
}

function formatUtcDisplay(iso: string | null | undefined): string {
  if (!iso) return 'Not set';
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return `${new Date(parsed).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

function resolveShareOrigin(explicitOrigin?: string): string {
  if (explicitOrigin) return explicitOrigin;
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return 'https://pactum.app';
}

export function SellerAgreementPanel({
  walletAddress,
  supportedNetwork = true,
  networkLabel = 'Stellar Testnet',
  networkPassphrase = 'Test SDF Network ; September 2015',
  authToken = null,
  sessionEpoch = 1,
  requireAuthToken = true,
  transport,
  shareOrigin,
  initialPactId = null,
  onConnectWallet,
  onAuthenticateWallet,
  onDiagnostic,
  now = Date.now,
}: SellerAgreementPanelProps): React.ReactElement {
  const [state, dispatch] = useReducer(
    sellerWorkflowReducer,
    {
      walletAddress,
      supportedNetwork,
      hasAuthToken: Boolean(authToken),
      sessionEpoch,
      requireAuthToken,
      nowMs: now(),
    },
    createInitialSellerState,
  );

  const [loadPactIdInput, setLoadPactIdInput] = useState(initialPactId ?? '');
  const [intentConsentChecked, setIntentConsentChecked] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [authInFlight, setAuthInFlight] = useState(false);
  const [compareFrom, setCompareFrom] = useState<number>(1);
  const [compareTo, setCompareTo] = useState<number>(2);
  const [comparisonSummary, setComparisonSummary] = useState<string | null>(null);

  const headingId = useId();
  const gateHintId = useId();
  const sessionRef = useRef({
    walletAddress,
    supportedNetwork,
    authToken,
    sessionEpoch,
  });

  useEffect(() => {
    sessionRef.current = {
      walletAddress,
      supportedNetwork,
      authToken,
      sessionEpoch,
    };
  }, [walletAddress, supportedNetwork, authToken, sessionEpoch]);

  useEffect(() => {
    dispatch({
      type: 'WALLET_SYNC',
      walletAddress,
      supportedNetwork,
      hasAuthToken: Boolean(authToken),
      sessionEpoch,
      requireAuthToken,
    });
  }, [walletAddress, supportedNetwork, authToken, sessionEpoch, requireAuthToken]);

  const localValidation = useMemo(
    () => validateSellerAgreementForm(state.form, state.walletAddress, now()),
    [state.form, state.walletAddress, now],
  );

  useEffect(() => {
    let active = true;
    if (!localValidation.ok) {
      dispatch({ type: 'SET_PREVIEW_DIGEST', digest: null });
      return () => {
        active = false;
      };
    }
    computeClientTermsHash(localValidation.validated.terms)
      .then((digest) => {
        if (active) dispatch({ type: 'SET_PREVIEW_DIGEST', digest });
      })
      .catch(() => {
        if (active) dispatch({ type: 'SET_PREVIEW_DIGEST', digest: null });
      });
    return () => {
      active = false;
    };
  }, [localValidation]);

  useEffect(() => {
    if (initialPactId && walletAddress && supportedNetwork && (!requireAuthToken || authToken)) {
      void handleLoadExistingPact(initialPactId);
    }
    // Load only when initialPactId mounts or auth becomes ready
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPactId]);

  const authContext = (): SellerAuthContext => ({
    address: sessionRef.current.walletAddress ?? '',
    authToken: sessionRef.current.authToken ?? null,
    networkPassphrase,
    sessionEpoch: sessionRef.current.sessionEpoch,
  });

  const emitDiagnostic = (action: string, ok: boolean, code: string, pactId?: string | null, version?: number | null) => {
    onDiagnostic?.(toRedactedSellerDiagnostic({ action, ok, code, pactId, version }));
  };

  const getBlockingReason = (): string | null => {
    if (!state.walletAddress) return 'Connect your seller Stellar wallet to create or share an agreement.';
    if (!state.supportedNetwork) return 'Switch your wallet to Stellar Testnet or Standalone network.';
    if (requireAuthToken && !state.hasAuthToken) {
      return 'Authenticate your wallet session before saving or issuing share links.';
    }
    if (state.status === 'loading' || state.status === 'submitting') {
      return 'An agreement request is currently in progress.';
    }
    return null;
  };

  const blockingReason = getBlockingReason();
  const canEdit = Boolean(state.walletAddress && state.supportedNetwork && (!requireAuthToken || state.hasAuthToken));
  const isBusy = state.status === 'loading' || state.status === 'submitting';
  const isFrozen = Boolean(state.draft && state.draft.status !== 'draft');

  const handleFieldChange = (field: SellerFieldKey, value: string | number) => {
    dispatch({ type: 'UPDATE_FIELD', field, value });
  };

  async function handleLoadExistingPact(targetId: string) {
    const trimmed = targetId.trim();
    if (!trimmed) {
      dispatch({
        type: 'SET_FIELD_ERRORS',
        errors: { form: 'Enter a pact ID to load an existing draft.' },
        message: 'Enter a pact ID to load.',
      });
      return;
    }
    if (blockingReason) return;

    dispatch({ type: 'START_LOADING', message: `Loading agreement ${trimmed}…` });
    const ctx = authContext();
    try {
      const [pact, versions, invitations] = await Promise.all([
        transport.getPact(trimmed, ctx),
        transport.listVersions(trimmed, ctx),
        transport.listInvitations(trimmed, ctx),
      ]);
      if (sessionRef.current.sessionEpoch !== ctx.sessionEpoch) {
        throw new SellerAgreementApiError(
          'ACCOUNT_CHANGED',
          'Wallet session changed while loading the agreement.',
        );
      }
      dispatch({
        type: 'LOADED_PACT',
        pact,
        versions,
        invitations,
        resetForm: formValuesFromPactRecord(pact),
        message: `Loaded agreement v${pact.currentVersion} (${pact.status}).`,
      });
      emitDiagnostic('load_pact', true, 'OK', pact.id, pact.currentVersion);
    } catch (error) {
      const err =
        error instanceof SellerAgreementApiError
          ? error
          : new SellerAgreementApiError('UNAVAILABLE', 'Failed to load agreement.', { retryable: true });
      dispatch({
        type: 'REQUEST_FAILED',
        code: err.code,
        message: err.message,
        retryable: err.retryable,
      });
      emitDiagnostic('load_pact', false, err.code, trimmed, null);
    }
  }

  async function openIntentModal(
    action: 'CREATE_DRAFT' | 'UPDATE_DRAFT' | 'ISSUE_SHARE_LINK' | 'REVOKE_SHARE_LINK',
    targetInvitationId: string | null = null,
  ) {
    if (blockingReason) return;
    let validatedTerms: ReturnType<typeof validateSellerAgreementForm>;
    const formValidation = validateSellerAgreementForm(state.form, state.walletAddress, now());
    if (formValidation.ok) {
      validatedTerms = formValidation;
    } else if (action === 'REVOKE_SHARE_LINK' && state.draft) {
      const draftValues = formValuesFromPactRecord(state.draft);
      validatedTerms = {
        ok: true,
        validated: {
          terms: state.draft.terms,
          amountMinorBigInt: BigInt(state.draft.terms.amountMinor),
          formattedAmount: formatMinorAmount(state.draft.terms.amountMinor, state.draft.terms.currency),
          dueAtIso: state.draft.terms.dueAt,
          reviewAtIso:
            typeof state.draft.terms.metadata?.reviewAt === 'string'
              ? state.draft.terms.metadata.reviewAt
              : state.draft.terms.dueAt,
          resolver: state.draft.resolver,
          intendedBuyer: draftValues.intendedBuyer || null,
          invitationExpirySeconds: state.form.invitationExpirySeconds,
        },
      };
    } else {
      dispatch({ type: 'SET_FIELD_ERRORS', errors: formValidation.errors });
      return;
    }

    const termsHash =
      state.draft && action === 'ISSUE_SHARE_LINK'
        ? state.draft.termsHash
        : state.draft && action === 'REVOKE_SHARE_LINK'
          ? state.draft.termsHash
          : await computeClientTermsHash(validatedTerms.validated.terms);

    const warnings: string[] = [];
    if (action === 'CREATE_DRAFT' || action === 'UPDATE_DRAFT') {
      warnings.push('Public deliverable summaries are visible to invited counterparties; keep confidential attachments off-chain.');
    }
    if (action === 'UPDATE_DRAFT' && state.invitations.some((inv) => !inv.revokedAt && !inv.acceptedAt)) {
      warnings.push('Saving a new draft version pins a new terms hash; existing share links from older versions will become outdated.');
    }
    if (action === 'ISSUE_SHARE_LINK') {
      warnings.push('The full share link secret token is shown once after creation and stored only in the URL fragment.');
    }
    if (action === 'REVOKE_SHARE_LINK') {
      warnings.push('Revoking this share link immediately blocks any buyer from inspecting or accepting it.');
    }

    const intent = await buildSellerCanonicalIntent({
      action,
      signerAddress: state.walletAddress ?? '',
      networkLabel,
      pactId: state.draft?.id ?? null,
      pactVersion: state.draft?.currentVersion ?? 1,
      validated: validatedTerms.validated,
      termsHash,
      invitationId: targetInvitationId,
      expiresInSeconds:
        action === 'ISSUE_SHARE_LINK' ? validatedTerms.validated.invitationExpirySeconds : null,
      warnings,
    });

    setIntentConsentChecked(false);
    dispatch({
      type: 'OPEN_CONFIRMATION',
      pending: {
        intent,
        validated: validatedTerms.validated,
        capturedEpoch: sessionRef.current.sessionEpoch,
        capturedAddress: sessionRef.current.walletAddress ?? '',
        targetInvitationId,
      },
    });
  }

  async function executeRequest(req: SellerRetryRequest, capturedEpoch?: number, capturedAddress?: string) {
    if (
      (capturedEpoch !== undefined && sessionRef.current.sessionEpoch !== capturedEpoch) ||
      (capturedAddress && sessionRef.current.walletAddress !== capturedAddress) ||
      !sessionRef.current.walletAddress
    ) {
      dispatch({
        type: 'REQUEST_FAILED',
        code: !sessionRef.current.walletAddress ? 'WALLET_REQUIRED' : 'ACCOUNT_CHANGED',
        message: 'Wallet account or session changed before confirmation completed. Nothing was sent.',
        retryable: false,
      });
      return;
    }
    if (!sessionRef.current.supportedNetwork) {
      dispatch({
        type: 'REQUEST_FAILED',
        code: 'WRONG_NETWORK',
        message: 'Wallet switched to an unsupported network. Nothing was sent.',
        retryable: false,
      });
      return;
    }

    dispatch({ type: 'START_SUBMIT' });
    const ctx = authContext();
    const { intent, validated, targetInvitationId } = req;

    try {
      if (intent.action === 'CREATE_DRAFT') {
        const pact = await transport.createDraft(
          { terms: validated.terms, resolver: validated.resolver },
          ctx,
        );
        const [versions, invitations] = await Promise.all([
          transport.listVersions(pact.id, ctx),
          transport.listInvitations(pact.id, ctx),
        ]);
        dispatch({
          type: 'DRAFT_SAVED',
          pact,
          versions,
          invitations,
          message: `Agreement draft created (v${pact.currentVersion}). Preview terms and create a revocable share link when ready.`,
        });
        setLoadPactIdInput(pact.id);
        emitDiagnostic('create_draft', true, 'OK', pact.id, pact.currentVersion);
        return;
      }

      if (intent.action === 'UPDATE_DRAFT' && state.draft) {
        let updated = await transport.updateDraft(
          {
            pactId: state.draft.id,
            expectedVersion: state.draft.currentVersion,
            terms: validated.terms,
          },
          ctx,
        );
        if (validated.resolver && updated.resolver !== validated.resolver) {
          updated = await transport.updateResolver(
            { pactId: updated.id, newAddress: validated.resolver },
            ctx,
          );
        }
        const [versions, invitations] = await Promise.all([
          transport.listVersions(updated.id, ctx),
          transport.listInvitations(updated.id, ctx),
        ]);
        dispatch({
          type: 'DRAFT_SAVED',
          pact: updated,
          versions,
          invitations,
          message: `Saved draft revision v${updated.currentVersion} (${updated.termsHash.slice(0, 12)}…).`,
        });
        emitDiagnostic('update_draft', true, 'OK', updated.id, updated.currentVersion);
        return;
      }

      if (intent.action === 'ISSUE_SHARE_LINK' && state.draft) {
        const issued = await transport.createInvitation(
          {
            pactId: state.draft.id,
            expiresInSeconds: validated.invitationExpirySeconds,
            intendedBuyer: validated.intendedBuyer,
          },
          ctx,
        );
        const invitations = await transport.listInvitations(state.draft.id, ctx);
        dispatch({
          type: 'INVITATION_ISSUED',
          issued,
          invitations,
          message: `Created revocable share link pinned to v${issued.invitation.version}. Copy it now before leaving.`,
        });
        emitDiagnostic('issue_share_link', true, 'OK', state.draft.id, issued.invitation.version);
        return;
      }

      if (intent.action === 'REVOKE_SHARE_LINK' && state.draft && targetInvitationId) {
        const revoked = await transport.revokeInvitation(
          { pactId: state.draft.id, invitationId: targetInvitationId },
          ctx,
        );
        const invitations = await transport.listInvitations(state.draft.id, ctx);
        dispatch({
          type: 'INVITATION_REVOKED',
          revoked,
          invitations,
          message: `Revoked share link ${revoked.tokenPrefix}…. Buyers can no longer open or accept it.`,
        });
        emitDiagnostic('revoke_share_link', true, 'OK', state.draft.id, state.draft.currentVersion);
      }
    } catch (error) {
      const err =
        error instanceof SellerAgreementApiError
          ? error
          : new SellerAgreementApiError('UNAVAILABLE', 'Request failed unexpectedly. Retry is safe.', {
              retryable: true,
            });
      dispatch({
        type: 'REQUEST_FAILED',
        code: err.code,
        message: err.message,
        retryable: err.retryable,
        failedRequest: req,
      });
      emitDiagnostic(intent.action.toLowerCase(), false, err.code, state.draft?.id ?? null, state.draft?.currentVersion ?? null);
    }
  }

  async function handleConfirmModal() {
    if (!state.pendingConfirmation || !intentConsentChecked) return;
    const { intent, validated, capturedEpoch, capturedAddress, targetInvitationId } =
      state.pendingConfirmation;
    await executeRequest(
      { label: intent.actionLabel, intent, validated, targetInvitationId },
      capturedEpoch,
      capturedAddress,
    );
  }

  async function handleRetryFailed() {
    if (!state.lastFailedRequest) return;
    await executeRequest(state.lastFailedRequest);
  }

  async function handleRefreshStale(preserveFormEdits: boolean) {
    if (!state.draft || blockingReason) return;
    dispatch({ type: 'START_LOADING', message: 'Refreshing latest draft from server…' });
    const ctx = authContext();
    try {
      const [pact, versions, invitations] = await Promise.all([
        transport.getPact(state.draft.id, ctx),
        transport.listVersions(state.draft.id, ctx),
        transport.listInvitations(state.draft.id, ctx),
      ]);
      dispatch({
        type: 'LOADED_PACT',
        pact,
        versions,
        invitations,
        resetForm: preserveFormEdits ? state.form : formValuesFromPactRecord(pact),
        preserveDirty: preserveFormEdits,
        message: preserveFormEdits
          ? `Synced server version v${pact.currentVersion} while preserving your unsaved form changes.`
          : `Synced latest server version v${pact.currentVersion}.`,
      });
      emitDiagnostic('refresh_draft', true, 'OK', pact.id, pact.currentVersion);
    } catch (error) {
      const err =
        error instanceof SellerAgreementApiError
          ? error
          : new SellerAgreementApiError('UNAVAILABLE', 'Could not refresh draft.', { retryable: true });
      dispatch({
        type: 'REQUEST_FAILED',
        code: err.code,
        message: err.message,
        retryable: err.retryable,
      });
    }
  }

  async function handleCopyShareUrl(invitation: SellerInvitationSummary, rawToken: string) {
    setCopyError(null);
    const shareUrl = buildSellerShareUrl(
      resolveShareOrigin(shareOrigin),
      invitation.pactId,
      invitation.termsHash,
      rawToken,
    );
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
        dispatch({ type: 'MARK_COPIED', invitationId: invitation.id });
        return;
      }
      throw new Error('Clipboard API unavailable');
    } catch {
      setCopyError('Automatic clipboard copy was unavailable in this browser. Copy the link below manually.');
    }
  }

  async function handleCompareVersions() {
    if (!state.draft || blockingReason) return;
    setComparisonSummary(null);
    try {
      const result = await transport.compareVersions(
        { pactId: state.draft.id, fromVersion: compareFrom, toVersion: compareTo },
        authContext(),
      );
      setComparisonSummary(
        result.identical
          ? `v${result.fromVersion} and v${result.toVersion} are identical.`
          : result.materialChange
            ? `v${result.fromVersion} → v${result.toVersion} contains material financial/deadline changes (${result.changes.map((c) => c.field).join(', ') || 'parties'}).`
            : `v${result.fromVersion} → v${result.toVersion} changed wording only (${result.changes.map((c) => c.field).join(', ')}).`,
      );
    } catch (error) {
      setComparisonSummary(
        error instanceof SellerAgreementApiError ? error.message : 'Unable to compare versions right now.',
      );
    }
  }

  async function handleAuthenticateClick() {
    if (!onAuthenticateWallet) return;
    setAuthInFlight(true);
    try {
      await onAuthenticateWallet();
    } finally {
      setAuthInFlight(false);
    }
  }

  const lastShareUrl = useMemo(() => {
    if (!state.lastCreatedInvitation) return null;
    const { invitation, token } = state.lastCreatedInvitation;
    return buildSellerShareUrl(
      resolveShareOrigin(shareOrigin),
      invitation.pactId,
      invitation.termsHash,
      token,
    );
  }, [state.lastCreatedInvitation, shareOrigin]);

  const previewTerms = localValidation.ok ? localValidation.validated : null;

  return (
    <section
      className="sap"
      aria-labelledby={headingId}
      data-testid="seller-agreement-panel"
      data-status={state.status}
    >
      <header className="sap-header">
        <div>
          <h2 id={headingId}>Seller Agreement Creation &amp; Sharing</h2>
          <p className="sap-muted">
            Define deliverable terms, payment schedule, and parties; preview canonical digests and issue a revocable buyer share link.
          </p>
        </div>
        <div className="sap-actions">
          <input
            aria-label="Existing pact ID"
            className="sap-input"
            style={{ width: '180px' }}
            placeholder="Load Pact ID…"
            value={loadPactIdInput}
            onChange={(event) => setLoadPactIdInput(event.target.value)}
            disabled={!canEdit || isBusy}
          />
          <button
            type="button"
            className="sap-btn"
            onClick={() => void handleLoadExistingPact(loadPactIdInput)}
            disabled={!canEdit || isBusy}
          >
            Load draft
          </button>
          {state.draft && (
            <button
              type="button"
              className="sap-btn"
              onClick={() => dispatch({ type: 'RESET_NEW_DRAFT', nowMs: now() })}
              disabled={isBusy}
            >
              New draft
            </button>
          )}
        </div>
      </header>

      {/* Live operational state banners */}
      {state.status === 'wallet_disconnected' && (
        <div className="sap-banner sap-banner--warning" role="alert">
          <div>
            <strong>Wallet disconnected.</strong> Connect your Stellar seller wallet to create drafts and issue share links.
          </div>
          {onConnectWallet && (
            <button type="button" className="sap-btn sap-btn--primary" onClick={onConnectWallet}>
              Connect Wallet
            </button>
          )}
        </div>
      )}

      {state.status === 'wrong_network' && (
        <div className="sap-banner sap-banner--warning" role="alert">
          <div>
            <strong>Wrong network.</strong> Switch your wallet to Stellar Testnet or Standalone before creating agreements.
          </div>
        </div>
      )}

      {state.status === 'auth_required' && (
        <div className="sap-banner sap-banner--warning" role="alert">
          <div>
            <strong>Session authentication required.</strong> Sign a wallet challenge to save drafts and manage share links.
          </div>
          {onAuthenticateWallet && (
            <button
              type="button"
              className="sap-btn sap-btn--primary"
              onClick={() => void handleAuthenticateClick()}
              disabled={authInFlight}
            >
              {authInFlight ? 'Signing in…' : 'Authenticate Seller Session'}
            </button>
          )}
        </div>
      )}

      {state.status === 'account_changed' && (
        <div className="sap-banner sap-banner--warning" role="alert">
          <div>
            <strong>Account changed.</strong>{' '}
            {state.errorMessage ?? 'Previous seller agreement view was cleared. Review terms carefully before continuing.'}
          </div>
        </div>
      )}

      {(state.status === 'loading' || state.status === 'submitting') && (
        <div className="sap-banner sap-banner--info" role="status" aria-live="polite">
          <span>{state.statusMessage ?? 'Working…'}</span>
        </div>
      )}

      {state.status === 'stale' && (
        <div className="sap-banner sap-banner--warning" role="alert" data-testid="seller-stale-banner">
          <div>
            <strong>Draft is out of date ({state.errorCode ?? 'STALE_VERSION'}).</strong>{' '}
            {state.errorMessage ?? 'A newer draft version exists on the server. Refresh to see the latest state.'}
          </div>
          <div className="sap-actions">
            <button
              type="button"
              className="sap-btn"
              onClick={() => void handleRefreshStale(true)}
              disabled={isBusy}
            >
              Refresh &amp; keep my edits
            </button>
            <button
              type="button"
              className="sap-btn sap-btn--primary"
              onClick={() => void handleRefreshStale(false)}
              disabled={isBusy}
            >
              Reload server version
            </button>
          </div>
        </div>
      )}

      {state.status === 'rejected' && state.errorMessage && (
        <div className="sap-banner sap-banner--danger" role="alert" data-testid="seller-error-banner">
          <div>
            <strong>Request not completed{state.errorCode ? ` (${state.errorCode})` : ''}.</strong>{' '}
            {state.errorMessage}
          </div>
          <div className="sap-actions">
            {state.retryable && state.lastFailedRequest && (
              <button
                type="button"
                className="sap-btn sap-btn--primary"
                onClick={() => void handleRetryFailed()}
                disabled={isBusy}
              >
                Retry
              </button>
            )}
            <button
              type="button"
              className="sap-btn"
              onClick={() => dispatch({ type: 'DISMISS_STATUS' })}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {state.statusMessage && state.status !== 'loading' && state.status !== 'submitting' && (
        <div className="sap-banner sap-banner--success" role="status" aria-live="polite">
          <span>{state.statusMessage}</span>
        </div>
      )}

      {isFrozen && state.draft && (
        <div className="sap-banner sap-banner--info" role="status">
          <span>
            Agreement <span className="sap-code">{state.draft.id}</span> is <strong>{state.draft.status}</strong> (v
            {state.draft.acceptedVersion ?? state.draft.currentVersion}). Terms and parties are now immutable.
          </span>
        </div>
      )}

      <div className="sap-layout">
        {/* Left column: Deliverable, amount, schedule, parties */}
        <div className="sap-col">
          <form
            className="sap-card"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void openIntentModal(state.draft ? 'UPDATE_DRAFT' : 'CREATE_DRAFT');
            }}
          >
            <div className="sap-header">
              <div>
                <h3>1. Agreement Terms &amp; Parties</h3>
                <p className="sap-muted">
                  Only public deliverable summaries and cryptographic digests are stored or shared in links.
                </p>
              </div>
              {state.draft && (
                <span className="sap-badge">
                  v{state.draft.currentVersion} · {state.draft.status}
                </span>
              )}
            </div>

            {state.fieldErrors.form && (
              <p className="sap-error-text" role="alert">
                {state.fieldErrors.form}
              </p>
            )}

            <div className="sap-field-grid">
              <div className="sap-field sap-field--full">
                <label className="sap-label" htmlFor="seller-pact-title">
                  Deliverable title
                </label>
                <input
                  id="seller-pact-title"
                  className="sap-input"
                  type="text"
                  maxLength={200}
                  value={state.form.title}
                  onChange={(event) => handleFieldChange('title', event.target.value)}
                  placeholder="e.g. Responsive web application milestone 1"
                  aria-invalid={Boolean(state.fieldErrors.title)}
                  aria-describedby={state.fieldErrors.title ? 'err-title' : undefined}
                  disabled={isFrozen || isBusy}
                />
                {state.fieldErrors.title && (
                  <span id="err-title" className="sap-error-text" role="alert">
                    {state.fieldErrors.title}
                  </span>
                )}
              </div>

              <div className="sap-field sap-field--full">
                <label className="sap-label" htmlFor="seller-pact-description">
                  Deliverable scope &amp; acceptance summary
                </label>
                <textarea
                  id="seller-pact-description"
                  className="sap-textarea"
                  maxLength={4000}
                  value={state.form.description}
                  onChange={(event) => handleFieldChange('description', event.target.value)}
                  placeholder="Describe what must be delivered and how completion will be reviewed."
                  aria-invalid={Boolean(state.fieldErrors.description)}
                  aria-describedby={state.fieldErrors.description ? 'err-desc' : 'hint-desc'}
                  disabled={isFrozen || isBusy}
                />
                <span id="hint-desc" className="sap-hint">
                  Keep confidential contracts, passwords, and Stellar secret keys (`S...`) out of this field.
                </span>
                {state.fieldErrors.description && (
                  <span id="err-desc" className="sap-error-text" role="alert">
                    {state.fieldErrors.description}
                  </span>
                )}
              </div>

              <div className="sap-field">
                <label className="sap-label" htmlFor="seller-pact-amount">
                  Amount
                </label>
                <input
                  id="seller-pact-amount"
                  className="sap-input"
                  type="text"
                  inputMode="decimal"
                  value={state.form.amount}
                  onChange={(event) => handleFieldChange('amount', event.target.value)}
                  placeholder="250.00"
                  aria-invalid={Boolean(state.fieldErrors.amount)}
                  aria-describedby={state.fieldErrors.amount ? 'err-amount' : undefined}
                  disabled={isFrozen || isBusy}
                />
                {state.fieldErrors.amount && (
                  <span id="err-amount" className="sap-error-text" role="alert">
                    {state.fieldErrors.amount}
                  </span>
                )}
              </div>

              <div className="sap-field">
                <label className="sap-label" htmlFor="seller-pact-currency">
                  Asset
                </label>
                <select
                  id="seller-pact-currency"
                  className="sap-select"
                  value={state.form.currency}
                  onChange={(event) =>
                    handleFieldChange('currency', event.target.value as SupportedCurrency)
                  }
                  disabled={isFrozen || isBusy}
                >
                  {SUPPORTED_CURRENCIES.map((asset) => (
                    <option key={asset.code} value={asset.code}>
                      {asset.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sap-field">
                <label className="sap-label" htmlFor="seller-pact-due-at">
                  Delivery due date
                </label>
                <input
                  id="seller-pact-due-at"
                  className="sap-input"
                  type="datetime-local"
                  value={state.form.dueAtInput}
                  onChange={(event) => handleFieldChange('dueAtInput', event.target.value)}
                  aria-invalid={Boolean(state.fieldErrors.dueAtInput)}
                  aria-describedby={state.fieldErrors.dueAtInput ? 'err-due' : undefined}
                  disabled={isFrozen || isBusy}
                />
                {state.fieldErrors.dueAtInput && (
                  <span id="err-due" className="sap-error-text" role="alert">
                    {state.fieldErrors.dueAtInput}
                  </span>
                )}
              </div>

              <div className="sap-field">
                <label className="sap-label" htmlFor="seller-pact-review-at">
                  Buyer review deadline
                </label>
                <input
                  id="seller-pact-review-at"
                  className="sap-input"
                  type="datetime-local"
                  value={state.form.reviewAtInput}
                  onChange={(event) => handleFieldChange('reviewAtInput', event.target.value)}
                  aria-invalid={Boolean(state.fieldErrors.reviewAtInput)}
                  aria-describedby={state.fieldErrors.reviewAtInput ? 'err-review' : undefined}
                  disabled={isFrozen || isBusy}
                />
                {state.fieldErrors.reviewAtInput && (
                  <span id="err-review" className="sap-error-text" role="alert">
                    {state.fieldErrors.reviewAtInput}
                  </span>
                )}
              </div>

              <div className="sap-field sap-field--full">
                <label className="sap-label" htmlFor="seller-pact-intended-buyer">
                  Intended buyer address (optional — locks share link to one buyer)
                </label>
                <input
                  id="seller-pact-intended-buyer"
                  className="sap-input sap-code"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  value={state.form.intendedBuyer}
                  onChange={(event) => handleFieldChange('intendedBuyer', event.target.value)}
                  placeholder="G... (leave blank to allow any invited buyer)"
                  aria-invalid={Boolean(state.fieldErrors.intendedBuyer)}
                  aria-describedby={state.fieldErrors.intendedBuyer ? 'err-buyer' : undefined}
                  disabled={isFrozen || isBusy}
                />
                {state.fieldErrors.intendedBuyer && (
                  <span id="err-buyer" className="sap-error-text" role="alert">
                    {state.fieldErrors.intendedBuyer}
                  </span>
                )}
              </div>

              <div className="sap-field sap-field--full">
                <label className="sap-label" htmlFor="seller-pact-resolver">
                  Dispute resolver address (optional — independent Stellar G... account)
                </label>
                <input
                  id="seller-pact-resolver"
                  className="sap-input sap-code"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  value={state.form.resolver}
                  onChange={(event) => handleFieldChange('resolver', event.target.value)}
                  placeholder="G... (optional third-party resolver)"
                  aria-invalid={Boolean(state.fieldErrors.resolver)}
                  aria-describedby={state.fieldErrors.resolver ? 'err-resolver' : undefined}
                  disabled={isFrozen || isBusy}
                />
                {state.fieldErrors.resolver && (
                  <span id="err-resolver" className="sap-error-text" role="alert">
                    {state.fieldErrors.resolver}
                  </span>
                )}
              </div>
            </div>

            <div className="sap-actions">
              <button
                type="submit"
                id="seller-save-draft-btn"
                className="sap-btn sap-btn--primary"
                disabled={Boolean(blockingReason) || isFrozen || isBusy}
                aria-describedby={blockingReason ? gateHintId : undefined}
              >
                {state.draft ? 'Review & Save New Version' : 'Review & Create Draft'}
              </button>
              {blockingReason && (
                <span id={gateHintId} className="sap-hint">
                  {blockingReason}
                </span>
              )}
            </div>
          </form>
        </div>

        {/* Right column: Terms preview + revocable share links */}
        <div className="sap-col">
          <section className="sap-card" aria-label="Canonical terms preview" data-testid="terms-preview-card">
            <div className="sap-header">
              <div>
                <h3>2. Accepted Terms Preview</h3>
                <p className="sap-muted">
                  Matches the exact `pact-terms.v1` payload pinned when the buyer opens your link.
                </p>
              </div>
              {state.draft && !state.dirty && (
                <span className="sap-badge sap-badge--active">Pinned v{state.draft.currentVersion}</span>
              )}
              {state.draft && state.dirty && (
                <span className="sap-badge sap-badge--expired">Unsaved changes</span>
              )}
            </div>

            {!previewTerms && !state.draft ? (
              <p className="sap-muted" data-testid="terms-preview-empty">
                Complete valid deliverable, amount, due/review dates, and party details to preview canonical terms and generate a digest.
              </p>
            ) : (
              <dl className="sap-dl">
                <div className="sap-dl-row">
                  <dt>Seller</dt>
                  <dd className="sap-code">{truncateSellerAddress(state.draft?.seller ?? state.walletAddress)}</dd>
                </div>
                <div className="sap-dl-row">
                  <dt>Intended buyer</dt>
                  <dd className="sap-code">
                    {truncateSellerAddress(previewTerms?.intendedBuyer ?? state.draft?.buyer)}
                  </dd>
                </div>
                <div className="sap-dl-row">
                  <dt>Resolver</dt>
                  <dd className="sap-code">
                    {truncateSellerAddress(previewTerms?.resolver ?? state.draft?.resolver)}
                  </dd>
                </div>
                <div className="sap-dl-row">
                  <dt>Deliverable</dt>
                  <dd>{previewTerms?.terms.title ?? state.draft?.terms.title}</dd>
                </div>
                <div className="sap-dl-row">
                  <dt>Amount</dt>
                  <dd>
                    {previewTerms
                      ? `${previewTerms.formattedAmount} (${previewTerms.amountMinorBigInt.toString()} minor units)`
                      : state.draft
                        ? formatMinorAmount(state.draft.terms.amountMinor, state.draft.terms.currency)
                        : '—'}
                  </dd>
                </div>
                <div className="sap-dl-row">
                  <dt>Delivery due</dt>
                  <dd>{formatUtcDisplay(previewTerms?.dueAtIso ?? state.draft?.terms.dueAt)}</dd>
                </div>
                <div className="sap-dl-row">
                  <dt>Review deadline</dt>
                  <dd>
                    {formatUtcDisplay(
                      previewTerms?.reviewAtIso ??
                        (typeof state.draft?.terms.metadata?.reviewAt === 'string'
                          ? state.draft.terms.metadata.reviewAt
                          : null),
                    )}
                  </dd>
                </div>
                <div className="sap-dl-row">
                  <dt>Terms digest</dt>
                  <dd className="sap-code" data-testid="terms-preview-digest">
                    {state.dirty
                      ? state.previewDigest ?? 'Computing…'
                      : state.draft?.termsHash ?? state.previewDigest ?? '—'}
                  </dd>
                </div>
              </dl>
            )}

            {state.versions.length > 1 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', paddingTop: '4px' }}>
                <div className="sap-actions">
                  <label htmlFor="compare-from" className="sap-hint">
                    Compare v
                  </label>
                  <select
                    id="compare-from"
                    className="sap-select"
                    style={{ width: '80px', minHeight: '36px' }}
                    value={compareFrom}
                    onChange={(event) => setCompareFrom(Number(event.target.value))}
                  >
                    {state.versions.map((v) => (
                      <option key={v.version} value={v.version}>
                        v{v.version}
                      </option>
                    ))}
                  </select>
                  <span className="sap-hint">to</span>
                  <select
                    id="compare-to"
                    aria-label="Compare to version"
                    className="sap-select"
                    style={{ width: '80px', minHeight: '36px' }}
                    value={compareTo}
                    onChange={(event) => setCompareTo(Number(event.target.value))}
                  >
                    {state.versions.map((v) => (
                      <option key={v.version} value={v.version}>
                        v{v.version}
                      </option>
                    ))}
                  </select>
                  <button type="button" className="sap-btn" onClick={() => void handleCompareVersions()}>
                    Compare
                  </button>
                </div>
                {comparisonSummary && <p className="sap-hint">{comparisonSummary}</p>}
              </div>
            )}
          </section>

          <section className="sap-card" aria-label="Revocable share links" data-testid="share-links-card">
            <h3>3. Revocable Share Link</h3>
            <p className="sap-muted">
              Generate a high-entropy invitation pinned to the saved terms digest. Unaccepted links can be revoked at any time.
            </p>

            <div className="sap-field">
              <label className="sap-label" htmlFor="seller-pact-expiry">
                Link expiry
              </label>
              <select
                id="seller-pact-expiry"
                className="sap-select"
                value={state.form.invitationExpirySeconds}
                onChange={(event) =>
                  handleFieldChange('invitationExpirySeconds', Number(event.target.value))
                }
                disabled={isFrozen || isBusy}
              >
                {INVITATION_EXPIRY_OPTIONS.map((opt) => (
                  <option key={opt.seconds} value={opt.seconds}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="sap-actions">
              <button
                type="button"
                id="seller-issue-link-btn"
                className="sap-btn sap-btn--primary"
                disabled={Boolean(blockingReason) || !state.draft || state.dirty || isFrozen || isBusy}
                onClick={() => void openIntentModal('ISSUE_SHARE_LINK')}
              >
                Create Share Link
              </button>
              {state.draft && state.dirty && (
                <span className="sap-hint">Save your draft edits before creating a share link.</span>
              )}
            </div>

            {state.lastCreatedInvitation && lastShareUrl && (
              <div className="sap-share-box" data-testid="issued-share-link-box">
                <strong>One-time share link ready (v{state.lastCreatedInvitation.invitation.version})</strong>
                <p className="sap-hint">
                  For security, the backend returns the full secret token only once. Copy this link now:
                </p>
                <code className="sap-code" data-testid="issued-share-url">
                  {lastShareUrl}
                </code>
                <div className="sap-actions">
                  <button
                    type="button"
                    id="seller-copy-link-btn"
                    className="sap-btn"
                    onClick={() =>
                      void handleCopyShareUrl(
                        state.lastCreatedInvitation!.invitation,
                        state.lastCreatedInvitation!.token,
                      )
                    }
                  >
                    {state.copiedInvitationId === state.lastCreatedInvitation.invitation.id
                      ? 'Copied link'
                      : 'Copy share link'}
                  </button>
                </div>
                {copyError && (
                  <p className="sap-error-text" role="alert">
                    {copyError}
                  </p>
                )}
              </div>
            )}

            {state.invitations.length === 0 ? (
              <p className="sap-muted" data-testid="invitations-empty">
                {state.draft
                  ? 'No share links issued for this draft yet.'
                  : 'Create a draft first to issue revocable share links.'}
              </p>
            ) : (
              <ul className="sap-list" aria-label="Issued share links">
                {state.invitations.map((inv) => {
                  const lifecycle = deriveInvitationStatus(inv, state.draft, now());
                  const canRevoke =
                    lifecycle !== 'accepted' && lifecycle !== 'revoked' && !blockingReason && !isBusy;
                  const revealedToken = state.revealedTokens[inv.id];
                  return (
                    <li key={inv.id} className="sap-invite-item" data-testid={`invitation-row-${inv.id}`}>
                      <div className="sap-header">
                        <span className="sap-code">
                          Token {inv.tokenPrefix}… · v{inv.version}
                        </span>
                        <span className={`sap-badge sap-badge--${lifecycle}`}>
                          {lifecycle === 'parties_changed' ? 'Outdated version/parties' : lifecycle}
                        </span>
                      </div>
                      <p className="sap-hint">
                        Expires {formatUtcDisplay(inv.expiresAt)}
                        {inv.intendedBuyer
                          ? ` · Buyer ${truncateSellerAddress(inv.intendedBuyer)}`
                          : ' · Open to invited buyer'}
                      </p>
                      <div className="sap-actions">
                        {revealedToken && lifecycle === 'active' && (
                          <button
                            type="button"
                            className="sap-btn"
                            onClick={() => void handleCopyShareUrl(inv, revealedToken)}
                          >
                            {state.copiedInvitationId === inv.id ? 'Copied link' : 'Copy link'}
                          </button>
                        )}
                        {canRevoke && (
                          <button
                            type="button"
                            className="sap-btn sap-btn--danger"
                            onClick={() => void openIntentModal('REVOKE_SHARE_LINK', inv.id)}
                          >
                            Revoke link
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      </div>

      {/* Explicit Canonical Intent Review Modal before creating/updating/sharing/revoking */}
      {state.status === 'previewing_intent' && state.pendingConfirmation && (
        <div
          className="sap-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="sap-intent-modal-title"
          data-testid="seller-intent-dialog"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              dispatch({ type: 'CANCEL_CONFIRMATION' });
            }
          }}
        >
          <div className="sap-modal">
            <h3 id="sap-intent-modal-title">{state.pendingConfirmation.intent.actionLabel}</h3>
            <p className="sap-muted">
              Verify the canonical details and digest below before confirming this action with your seller wallet.
            </p>
            <dl className="sap-dl">
              <div className="sap-dl-row">
                <dt>Signer</dt>
                <dd className="sap-code">{state.pendingConfirmation.intent.signerAddress}</dd>
              </div>
              <div className="sap-dl-row">
                <dt>Network</dt>
                <dd>{state.pendingConfirmation.intent.networkLabel}</dd>
              </div>
              <div className="sap-dl-row">
                <dt>Amount</dt>
                <dd>{state.pendingConfirmation.intent.amountFormatted}</dd>
              </div>
              <div className="sap-dl-row">
                <dt>Delivery due</dt>
                <dd>{formatUtcDisplay(state.pendingConfirmation.intent.dueAtIso)}</dd>
              </div>
              <div className="sap-dl-row">
                <dt>Review deadline</dt>
                <dd>{formatUtcDisplay(state.pendingConfirmation.intent.reviewAtIso)}</dd>
              </div>
              <div className="sap-dl-row">
                <dt>Terms digest</dt>
                <dd className="sap-code">{state.pendingConfirmation.intent.termsHash}</dd>
              </div>
              <div className="sap-dl-row">
                <dt>Intent digest</dt>
                <dd className="sap-code">{state.pendingConfirmation.intent.intentDigest}</dd>
              </div>
            </dl>

            {state.pendingConfirmation.intent.warnings.length > 0 && (
              <ul className="sap-hint" style={{ paddingLeft: '18px', margin: 0 }}>
                {state.pendingConfirmation.intent.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            )}

            <label className="sap-consent-row">
              <input
                type="checkbox"
                checked={intentConsentChecked}
                onChange={(event) => setIntentConsentChecked(event.target.checked)}
              />
              <span>
                I confirm the terms summary, amount, deadlines, and canonical digest match what I want to sign/publish.
              </span>
            </label>

            <div className="sap-actions">
              <button
                type="button"
                id="seller-confirm-intent-btn"
                className="sap-btn sap-btn--primary"
                disabled={!intentConsentChecked}
                onClick={() => void handleConfirmModal()}
              >
                Confirm &amp; Execute
              </button>
              <button
                type="button"
                id="seller-cancel-intent-btn"
                className="sap-btn"
                onClick={() => dispatch({ type: 'CANCEL_CONFIRMATION' })}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

export default SellerAgreementPanel;
