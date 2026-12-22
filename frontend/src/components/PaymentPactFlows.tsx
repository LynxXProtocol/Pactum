import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  DAY_SECONDS,
  FIXTURE_NOW,
  FIXTURE_PACTS,
  FIXTURE_SELLER,
  FLOW_SCENARIOS,
  FLOW_SCREENS,
  LIFECYCLE_STEPS,
  actionLabel,
  applyPactAction,
  buildActionRequest,
  evaluateActionGate,
  formatAmount,
  isDisputeWindowOpen,
  progressIndex,
  resolveScenario,
  screenDateLabel,
  screensByRole,
  shortenAddress,
  toDiagnosticEvent,
} from '../lib/paymentPactFlow';
import type {
  FlowScenario,
  Pact,
  PactAction,
  PactPayload,
  PactRole,
  ScreenId,
} from '../lib/paymentPactFlow';
import './PaymentPactFlows.css';
import { parseLocalDateTime } from '../lib/deadlinePresentation';
import {
  buildTransactionPreview,
  DISPUTE_STAKE_AMOUNT_RAW,
  type MoneyAction,
} from '../lib/transactionPreview';
import { TransactionPreviewSummary } from '../features/pacts/components/TransactionPreviewDialog';
import { StatusBadge } from './StatusBadge';
import { resolveMobileFlowPaymentState } from '../lib/statusPresentation';

/** Decimal fixture amount -> exact atomic amount (7 decimals), no floats. */
function toAtomicAmount(decimal: string): string {
  const [whole, frac = ''] = decimal.split('.');
  return `${whole}${frac.padEnd(7, '0').slice(0, 7)}`.replace(/^0+(?=\d)/, '');
}

const PREVIEW_ACTIONS: Partial<Record<PactAction, MoneyAction>> = {
  create: 'create',
  accept: 'accept',
  fund: 'fund',
  submit: 'submit_delivery',
  approve: 'approve_release',
  refund: 'refund',
  dispute: 'dispute',
};

function toLocalDateTimeValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// Use local calendar fields so the default keeps the same instant when parsed back.
const DEFAULT_DELIVER_BY = toLocalDateTimeValue(new Date((FIXTURE_NOW + 5 * DAY_SECONDS) * 1000));

const SCENARIO_TONE: Record<FlowScenario, string> = {
  ready: 'ready',
  pending: 'pending',
  expired: 'expired',
  rejected: 'rejected',
  unavailable: 'unavailable',
  keyboard: 'keyboard',
};

interface Feedback {
  tone: 'success' | 'error';
  message: string;
  code: string;
}

function statusTone(status: Pact['status']): string {
  switch (status) {
    case 'Approved':
      return 'ok';
    case 'Refunded':
      return 'info';
    case 'Disputed':
      return 'purple';
    case 'Rejected':
    case 'Expired':
      return 'danger';
    case 'Submitted':
      return 'pending';
    case 'Funded':
      return 'ok';
    default:
      return 'info';
  }
}

function StatusChip({ status }: { status: Pact['status'] }) {
  const { paymentState } = resolveMobileFlowPaymentState(status);
  return (
    <StatusBadge
      status={paymentState}
      label={status}
      size="sm"
      className={`pact-chip tone-${statusTone(status)}`}
    />
  );
}

function initialScreen(role: PactRole, screenParam: string | null): ScreenId {
  const wanted = screenParam ?? '';
  if (wanted in FLOW_SCREENS) {
    const screen = FLOW_SCREENS[wanted as ScreenId];
    if (screen.role === role) return screen.id;
  }
  return role === 'seller' ? 'seller-accept' : 'buyer-create';
}

function parseInitialScenario(value: string | null): FlowScenario {
  const wanted = FLOW_SCENARIOS.find((item) => item.id === value);
  return wanted ? wanted.id : 'ready';
}

function fieldDateToSeconds(value: string): number {
  const parsed = parseLocalDateTime(value);
  return parsed ? Math.floor(parsed.getTime() / 1000) : Number.NaN;
}

export default function PaymentPactFlows() {
  const params = useMemo(
    () => (typeof window === 'undefined' ? null : new URLSearchParams(window.location.search)),
    [],
  );
  const initialRole: PactRole = params?.get('role') === 'seller' ? 'seller' : 'buyer';

  const [role, setRole] = useState<PactRole>(initialRole);
  const [screenId, setScreenId] = useState<ScreenId>(() =>
    initialScreen(initialRole, params?.get('screen') ?? null),
  );
  const [scenario, setScenario] = useState<FlowScenario>(() =>
    parseInitialScenario(params?.get('scenario') ?? null),
  );
  const [walletConnected, setWalletConnected] = useState<boolean>(
    () => params?.get('wallet') !== 'disconnected',
  );
  const [pactOverride, setPactOverride] = useState<Pact | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const [title, setTitle] = useState('Landing page illustration');
  const [termsSummary, setTermsSummary] = useState(
    'Three custom hero illustrations, two revision rounds, final PNG and SVG files.',
  );
  const [amount, setAmount] = useState('80.00');
  const [sellerAddress, setSellerAddress] = useState(FIXTURE_SELLER);
  const [deliverBy, setDeliverBy] = useState(DEFAULT_DELIVER_BY);
  const [submissionNote, setSubmissionNote] = useState(
    'Final illustration pack delivered with light and dark variants.',
  );
  const [evidenceRef, setEvidenceRef] = useState('fixture://delivery/illustration-pack-v1');
  const [disputeReason, setDisputeReason] = useState('');
  const [refundNote, setRefundNote] = useState('');

  const deviceRef = useRef<HTMLDivElement | null>(null);
  const screen = FLOW_SCREENS[screenId];
  const resolution = useMemo(
    () => resolveScenario(screen, scenario, { walletConnected }),
    [screen, scenario, walletConnected],
  );
  const activePact = pactOverride ?? resolution.pact;

  const gateRequest = useMemo(() => {
    if (!screen.action) return null;
    return buildActionRequest(screen, resolution);
  }, [screen, resolution]);
  const primaryGate = useMemo(
    () => (gateRequest ? evaluateActionGate(gateRequest) : null),
    [gateRequest],
  );

  const publishUrl = useCallback(
    (nextRole: PactRole, nextScreen: ScreenId, nextScenario: FlowScenario, nextWallet: boolean) => {
      if (typeof window === 'undefined') return;
      const next = new URLSearchParams();
      next.set('role', nextRole);
      next.set('screen', nextScreen);
      next.set('scenario', nextScenario);
      if (!nextWallet) next.set('wallet', 'disconnected');
      window.history.replaceState({}, '', `/design/payment-pacts?${next.toString()}`);
    },
    [],
  );

  const resetTransient = useCallback(() => {
    setFeedback(null);
    setPactOverride(null);
  }, []);

  const openScreen = useCallback(
    (nextId: ScreenId) => {
      const target = FLOW_SCREENS[nextId];
      resetTransient();
      setRole(target.role);
      setScreenId(target.id);
      setScenario('ready');
      publishUrl(target.role, target.id, 'ready', walletConnected);
    },
    [publishUrl, resetTransient, walletConnected],
  );

  const switchRole = useCallback(
    (nextRole: PactRole) => {
      if (nextRole === role) return;
      const nextScreen = nextRole === 'seller' ? 'seller-accept' : 'buyer-create';
      resetTransient();
      setRole(nextRole);
      setScreenId(nextScreen);
      setScenario('ready');
      publishUrl(nextRole, nextScreen, 'ready', walletConnected);
    },
    [publishUrl, resetTransient, role, walletConnected],
  );

  const chooseScenario = useCallback(
    (nextScenario: FlowScenario) => {
      if (nextScenario === 'keyboard' && !screen.hasForm) return;
      resetTransient();
      setScenario(nextScenario);
      publishUrl(role, screenId, nextScenario, walletConnected);
    },
    [publishUrl, resetTransient, role, screen.hasForm, screenId, walletConnected],
  );

  const toggleWallet = useCallback(() => {
    const next = !walletConnected;
    resetTransient();
    setWalletConnected(next);
    publishUrl(role, screenId, scenario, next);
  }, [publishUrl, resetTransient, role, scenario, screenId, walletConnected]);

  // Keep the focused field visible above the simulated keyboard and action bar.
  useEffect(() => {
    if (!resolution.keyboardOpen) return;
    const target = deviceRef.current?.querySelector<HTMLElement>('[data-autofocus]');
    target?.focus();
    target?.scrollIntoView({ block: 'center' });
  }, [resolution.keyboardOpen, screenId]);

  const buildPayload = useCallback(
    (action: PactAction): PactPayload => {
      switch (action) {
        case 'create':
          return {
            title,
            termsSummary,
            amount,
            seller: sellerAddress,
            deliverBy: fieldDateToSeconds(deliverBy),
          };
        case 'submit':
          return { note: submissionNote, evidenceRef };
        case 'dispute':
          return { reason: disputeReason };
        case 'refund':
          return { reason: refundNote };
        default:
          return {};
      }
    },
    [amount, deliverBy, disputeReason, evidenceRef, refundNote, sellerAddress, submissionNote, termsSummary, title],
  );

  const runAction = useCallback(
    (action: PactAction) => {
      if (!screen.action && action !== 'reject') return;
      const payload = buildPayload(action);
      const request = {
        ...buildActionRequest(screen, resolution, payload),
        action,
      };
      const result = applyPactAction(request);
      const event = toDiagnosticEvent(action, role, result);
      // Diagnostic events carry only IDs, statuses and codes — never terms or addresses.
      console.info('[payment-pacts-flow]', event);

      if (!result.ok) {
        setFeedback({ tone: 'error', message: result.message, code: result.code });
        return;
      }

      setPactOverride(result.pact);
      setFeedback({ tone: 'success', message: result.message, code: result.code });
      if (result.nextScreen) {
        const target = FLOW_SCREENS[result.nextScreen];
        setRole(target.role);
        setScreenId(target.id);
        setScenario('ready');
        publishUrl(target.role, target.id, 'ready', walletConnected);
      }
    },
    [buildPayload, publishUrl, resolution, role, screen, walletConnected],
  );

  const retryService = useCallback(() => {
    resetTransient();
    setScenario('ready');
    publishUrl(role, screenId, 'ready', walletConnected);
  }, [publishUrl, resetTransient, role, screenId, walletConnected]);

  const expiredMessage = useMemo(() => {
    if (screen.id === 'buyer-create') {
      return 'The previous offer expired. Create a new offer to continue.';
    }
    switch (activePact.status) {
      case 'Created':
        return 'The acceptance deadline has passed. Ask the buyer to create a new offer.';
      case 'Accepted':
        return 'The funding deadline has passed. The offer can no longer be funded.';
      case 'Funded':
        return 'The delivery deadline has passed. The buyer can now refund the escrow or open a dispute.';
      case 'Submitted':
        return 'The 7-day dispute window has closed. The buyer can still approve the delivery.';
      default:
        return 'This pact is closed.';
    }
  }, [activePact.status, screen.id]);

  const steps = LIFECYCLE_STEPS;
  const currentStep = progressIndex(activePact.status);
  const terminal = ['Approved', 'Refunded', 'Disputed', 'Rejected'].includes(activePact.status);

  const renderFormFields = () => {
    if (screen.action === 'create') {
      return (
        <div className="pact-form">
          <div className="pact-field">
            <label className="pact-label" htmlFor="pact-title">
              Pact title
            </label>
            <input
              id="pact-title"
              className="pact-input"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              autoComplete="off"
              data-autofocus
            />
          </div>
          <div className="pact-field">
            <label className="pact-label" htmlFor="pact-terms">
              Public delivery summary
            </label>
            <textarea
              id="pact-terms"
              className="pact-textarea"
              rows={3}
              value={termsSummary}
              onChange={(event) => setTermsSummary(event.target.value)}
            />
            <p className="pact-help">Only this summary and its hash are public. Private files stay off-chain.</p>
          </div>
          <div className="pact-field-row">
            <div className="pact-field">
              <label className="pact-label" htmlFor="pact-amount">
                Amount (XLM)
              </label>
              <input
                id="pact-amount"
                className="pact-input"
                inputMode="decimal"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
              />
            </div>
            <div className="pact-field">
              <label className="pact-label" htmlFor="pact-deliver-by">
                Deliver by (your local time)
              </label>
              <input
                id="pact-deliver-by"
                className="pact-input"
                type="datetime-local"
                value={deliverBy}
                onChange={(event) => setDeliverBy(event.target.value)}
              />
            </div>
            <p className="pact-hint">The deadline is saved as a UTC timestamp. Each participant sees it in their own local timezone, with the timezone name shown.</p>
          </div>
          <div className="pact-field">
            <label className="pact-label" htmlFor="pact-seller">
              Seller address
            </label>
            <input
              id="pact-seller"
              className="pact-input pact-mono"
              value={sellerAddress}
              onChange={(event) => setSellerAddress(event.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        </div>
      );
    }

    if (screen.action === 'submit') {
      return (
        <div className="pact-form">
          <div className="pact-field">
            <label className="pact-label" htmlFor="pact-note">
              Delivery note
            </label>
            <textarea
              id="pact-note"
              className="pact-textarea"
              rows={3}
              value={submissionNote}
              onChange={(event) => setSubmissionNote(event.target.value)}
              data-autofocus
            />
          </div>
          <div className="pact-field">
            <label className="pact-label" htmlFor="pact-evidence">
              Evidence reference (public)
            </label>
            <input
              id="pact-evidence"
              className="pact-input pact-mono"
              value={evidenceRef}
              onChange={(event) => setEvidenceRef(event.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
            <p className="pact-help">Use a public link or content hash. Never paste private agreement data.</p>
          </div>
        </div>
      );
    }

    if (screen.action === 'dispute') {
      return (
        <div className="pact-form">
          <div className="pact-field">
            <label className="pact-label" htmlFor="pact-dispute-reason">
              Dispute reason
            </label>
            <textarea
              id="pact-dispute-reason"
              className="pact-textarea"
              rows={3}
              placeholder="What part of the agreement was not met?"
              value={disputeReason}
              onChange={(event) => setDisputeReason(event.target.value)}
              data-autofocus
            />
            <p className="pact-help">Escrow stays locked until an arbitrator resolves the dispute.</p>
          </div>
        </div>
      );
    }

    if (screen.action === 'refund') {
      return (
        <div className="pact-form">
          <div className="pact-field">
            <label className="pact-label" htmlFor="pact-refund-note">
              Refund note (optional)
            </label>
            <input
              id="pact-refund-note"
              className="pact-input"
              placeholder="Why are you refunding?"
              value={refundNote}
              onChange={(event) => setRefundNote(event.target.value)}
              data-autofocus
            />
          </div>
        </div>
      );
    }

    return null;
  };

  const renderScreenBody = () => {
    if (screen.action === 'create') {
      return (
        <>
          <p className="pact-lead">
            Describe the work, set the amount and deadline. The seller can accept or decline before
            the acceptance window closes.
          </p>
          {renderFormFields()}
        </>
      );
    }

    if (screen.id === 'buyer-wait-accept') {
      return (
        <>
          <p className="pact-lead">
            Offer sent to {shortenAddress(activePact.seller)}. You will pay only after the seller
            accepts and you fund the escrow.
          </p>
          <div className="pact-summary-list">
            <div>
              <span>Accept by</span>
              <strong>{screenDateLabel(activePact, resolution.now)}</strong>
            </div>
            <div>
              <span>Amount</span>
              <strong>{formatAmount(activePact.amount, activePact.asset)}</strong>
            </div>
            <div>
              <span>Status</span>
              <StatusChip status={activePact.status} />
            </div>
          </div>
        </>
      );
    }

    if (screen.id === 'seller-accept') {
      return (
        <>
          <p className="pact-lead">
            {shortenAddress(activePact.buyer)} wants to pay {formatAmount(activePact.amount, activePact.asset)} for this
            delivery. Accept to start the funding window.
          </p>
          <div className="pact-quote">
            <h4>{activePact.title}</h4>
            <p>{activePact.termsSummary}</p>
            <div className="pact-quote-meta">
              <span>Buyer {shortenAddress(activePact.buyer)}</span>
              <span>{screenDateLabel(activePact, resolution.now)}</span>
            </div>
          </div>
          <div className="pact-note">
            Declining closes the offer. No funds can move until the buyer funds the escrow.
          </div>
        </>
      );
    }

    if (screen.id === 'buyer-fund') {
      return (
        <>
          <p className="pact-lead">
            Escrow holds {formatAmount(activePact.amount, activePact.asset)} until you approve the delivery or a
            refund is settled.
          </p>
          <div className="pact-summary-list">
            <div>
              <span>Pay to escrow</span>
              <strong>{formatAmount(activePact.amount, activePact.asset)}</strong>
            </div>
            <div>
              <span>Seller</span>
              <strong>{shortenAddress(activePact.seller)}</strong>
            </div>
            <div>
              <span>Funding deadline</span>
              <strong>{screenDateLabel(activePact, resolution.now)}</strong>
            </div>
          </div>
          <div className="pact-note">
            The pact address is a public escrow. Never share wallet seed phrases or private keys.
          </div>
        </>
      );
    }

    if (screen.id === 'seller-wait-fund') {
      return (
        <>
          <p className="pact-lead">
            Offer accepted. Start work after the buyer funds the escrow for {formatAmount(activePact.amount, activePact.asset)}.
          </p>
          <div className="pact-summary-list">
            <div>
              <span>Buyer</span>
              <strong>{shortenAddress(activePact.buyer)}</strong>
            </div>
            <div>
              <span>Funding deadline</span>
              <strong>{screenDateLabel(activePact, resolution.now)}</strong>
            </div>
            <div>
              <span>Status</span>
              <StatusChip status={activePact.status} />
            </div>
          </div>
        </>
      );
    }

    if (screen.id === 'buyer-wait-submit') {
      return (
        <>
          <p className="pact-lead">
            Escrow is funded. The seller can submit the delivery until the deadline. If they miss it,
            you can refund or open a dispute.
          </p>
          <div className="pact-summary-list">
            <div>
              <span>Held in escrow</span>
              <strong>{formatAmount(activePact.amount, activePact.asset)}</strong>
            </div>
            <div>
              <span>Seller</span>
              <strong>{shortenAddress(activePact.seller)}</strong>
            </div>
            <div>
              <span>Deadline</span>
              <strong>{screenDateLabel(activePact, resolution.now)}</strong>
            </div>
          </div>
        </>
      );
    }

    if (screen.id === 'seller-submit') {
      return (
        <>
          <p className="pact-lead">
            Add the delivery note and a public evidence reference. The buyer reviews it before
            releasing {formatAmount(activePact.amount, activePact.asset)}.
          </p>
          {renderFormFields()}
        </>
      );
    }

    if (screen.id === 'buyer-approve') {
      return (
        <>
          <p className="pact-lead">
            Review the delivery before releasing {formatAmount(activePact.amount, activePact.asset)} from escrow.
          </p>
          <div className="pact-quote">
            <h4>Delivery note</h4>
            <p>{activePact.submissionNote ?? 'No delivery note yet.'}</p>
            <div className="pact-quote-meta">
              <span>Evidence {activePact.evidenceRef ?? 'not provided'}</span>
              <span>{activePact.submittedAt ? 'Submitted for review' : 'Not submitted'}</span>
            </div>
          </div>
          <div className="pact-note">
            Approving is final. If something is wrong, open a dispute before the 7-day window closes.
          </div>
        </>
      );
    }

    if (screen.id === 'seller-wait-approve') {
      return (
        <>
          <p className="pact-lead">
            Delivery submitted. The buyer has {isDisputeWindowOpen(activePact, resolution.now) ? 'an open dispute window' : 'no dispute window left'} to
            approve or dispute. If they do not act, you can open a dispute.
          </p>
          <div className="pact-quote">
            <h4>Your delivery note</h4>
            <p>{activePact.submissionNote ?? 'No delivery note yet.'}</p>
            <div className="pact-quote-meta">
              <span>Evidence {activePact.evidenceRef ?? 'not provided'}</span>
              <span>{screenDateLabel(activePact, resolution.now)}</span>
            </div>
          </div>
        </>
      );
    }

    if (screen.id === 'buyer-refund') {
      return (
        <>
          <p className="pact-lead">
            {resolution.expired
              ? `The delivery deadline has passed. Refunding returns ${formatAmount(activePact.amount, activePact.asset)} from escrow to your wallet.`
              : `Refund unlocks after the delivery deadline passes. ${screenDateLabel(activePact, resolution.now)}.`}
          </p>
          {renderFormFields()}
          <div className="pact-note">
            Refund is available only when the pact is funded and the delivery deadline has elapsed.
          </div>
        </>
      );
    }

    if (screen.action === 'dispute') {
      return (
        <>
          <p className="pact-lead">
            Opening a dispute locks the escrow until an arbitrator resolves the case. Add a clear
            reason so the arbitrator can review it.
          </p>
          <div className="pact-summary-list">
            <div>
              <span>Escrow locked</span>
              <strong>{formatAmount(activePact.amount, activePact.asset)}</strong>
            </div>
            <div>
              <span>Opened by</span>
              <strong>{role === 'buyer' ? 'Buyer' : 'Seller'}</strong>
            </div>
          </div>
          {renderFormFields()}
        </>
      );
    }

    // Result screens
    const resultCopy: Record<string, string> = {
      'buyer-approved': `You approved the delivery. ${formatAmount(activePact.amount, activePact.asset)} was released to ${shortenAddress(activePact.seller)}.`,
      'buyer-refunded': `${formatAmount(activePact.amount, activePact.asset)} was returned from escrow to your wallet.`,
      'buyer-disputed': 'The dispute is open. Escrow stays locked until an arbitrator resolves the case.',
      'seller-rejected': 'You declined the offer. No funds moved and the buyer was notified.',
      'seller-disputed': 'The dispute is open. Escrow stays locked until an arbitrator resolves the case.',
    };
    return (
      <>
        <p className="pact-lead">{resultCopy[screen.id] ?? screen.summary}</p>
        <div className="pact-summary-list">
          <div>
            <span>Pact</span>
            <strong>{activePact.id}</strong>
          </div>
          <div>
            <span>Amount</span>
            <strong>{formatAmount(activePact.amount, activePact.asset)}</strong>
          </div>
          <div>
            <span>Status</span>
            <StatusChip status={activePact.status} />
          </div>
        </div>
      </>
    );
  };

  // PACT-105: consistent preview (signer/network/token/amounts/destination/
  // warnings) for every money action in this flow, before approval.
  const transactionPreview = useMemo(() => {
    if (!screen.action) return null;
    const action = PREVIEW_ACTIONS[screen.action];
    if (!action) return null;
    const movesFunds = ['fund', 'approve_release', 'refund'].includes(action);
    const isDispute = action === 'dispute';
    const destination =
      action === 'refund' || action === 'accept' ? activePact.buyer : activePact.seller;
    return buildTransactionPreview({
      intent: {
        action,
        signerAddress: walletConnected
          ? role === 'buyer'
            ? activePact.buyer
            : activePact.seller
          : null,
        networkPassphrase: 'Test SDF Network ; September 2015',
        token:
          movesFunds || action === 'create' || isDispute
            ? { code: isDispute ? 'XLM' : activePact.asset, assetId: 'native', decimals: 7, supported: true }
            : null,
        amounts: isDispute
          ? [{ label: 'Dispute stake', amountRaw: DISPUTE_STAKE_AMOUNT_RAW }]
          : movesFunds || action === 'create'
            ? [{ label: 'Escrow amount', amountRaw: toAtomicAmount(activePact.amount) }]
            : [],
        destination: isDispute ? 'Pactum registry (dispute stake escrow)' : destination,
        warnings:
          scenario === 'rejected'
            ? ['The wallet or network rejected the last action. No funds moved.']
            : [],
        destinationLabel:
          action === 'fund'
            ? 'Escrow for seller'
            : action === 'refund'
              ? 'Refund to buyer'
              : action === 'approve_release'
                ? 'Release to seller'
                : isDispute
                  ? 'Dispute stake escrow'
                  : 'Counterparty',
      },
      phase:
        scenario === 'pending' ? 'loading' : scenario === 'unavailable' ? 'error' : undefined,
      errorMessage:
        scenario === 'unavailable' ? 'Payment Pacts is unavailable. Nothing was sent.' : undefined,
    });
  }, [activePact, role, scenario, screen.action, walletConnected]);

  const primaryDisabled =
    !primaryGate?.allowed || !walletConnected || transactionPreview?.canConfirm === false;
  const primaryLabel = screen.action ? actionLabel(screen.action) : '';
  const showPrimary = Boolean(screen.action);
  const showKeyboard = resolution.keyboardOpen;

  return (
    <div className="pact-flow">
      <div className="pact-flow-head">
        <div>
          <div className="pact-eyebrow">Design reference · Issue #391</div>
          <h2 className="pact-h2">Payment Pacts — buyer and seller mobile flows</h2>
          <p className="pact-sub">
            One complete reference flow: create, accept, fund, submit, approve, refund and dispute.
            Screens run on deterministic fixtures until PACT-001 and PACT-002 are live.
          </p>
        </div>
      </div>

      <div className="pact-controls">
        <div className="pact-control-group" role="group" aria-label="Flow role">
          <span className="pact-control-label">Role</span>
          <div className="pact-segmented">
            {(['buyer', 'seller'] as PactRole[]).map((item) => (
              <button
                key={item}
                type="button"
                className={`pact-seg-btn ${role === item ? 'active' : ''}`}
                aria-pressed={role === item}
                onClick={() => switchRole(item)}
              >
                {item === 'buyer' ? 'Buyer' : 'Seller'}
              </button>
            ))}
          </div>
        </div>

        <div className="pact-control-group" role="group" aria-label="UI state">
          <span className="pact-control-label">State</span>
          <div className="pact-state-buttons">
            {FLOW_SCENARIOS.map((item) => {
              const disabled = item.id === 'keyboard' && !screen.hasForm;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-scenario={item.id}
                  className={`pact-state-btn tone-${SCENARIO_TONE[item.id]} ${scenario === item.id ? 'active' : ''}`}
                  aria-pressed={scenario === item.id}
                  disabled={disabled}
                  title={disabled ? 'Keyboard state applies to form screens' : item.description}
                  onClick={() => chooseScenario(item.id)}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="pact-control-group" role="group" aria-label="Wallet connection">
          <span className="pact-control-label">Wallet</span>
          <button
            type="button"
            className={`pact-wallet-btn ${walletConnected ? 'connected' : 'disconnected'}`}
            aria-pressed={walletConnected}
            onClick={toggleWallet}
          >
            <span className="pact-wallet-dot" aria-hidden="true" />
            {walletConnected ? 'Connected' : 'Disconnected'}
          </button>
        </div>
      </div>

      <div className="pact-workspace">
        <div className="pact-device-column">
          <div
            className={`pact-device ${showKeyboard ? 'is-keyboard' : ''}`}
            id="pact-device-frame"
            data-screen={screen.id}
            data-scenario={scenario}
            data-role={role}
            ref={deviceRef}
            role="region"
            aria-label={`${role === 'buyer' ? 'Buyer' : 'Seller'} mobile screen: ${screen.title}`}
          >
            <div className="pact-statusbar" aria-hidden="true">
              <span>9:41</span>
              <span className="pact-notch" />
              <span>Pactum · Testnet</span>
            </div>

            <div className="pact-appbar">
              <button
                type="button"
                className="pact-back"
                aria-label="Role and screen map"
                onClick={() => deviceRef.current?.scrollIntoView({ block: 'nearest' })}
              >
                ‹
              </button>
              <div className="pact-appbar-title">
                <span>{role === 'buyer' ? 'Buyer' : 'Seller'}</span>
                <strong>{screen.label}</strong>
              </div>
              <span className="pact-avatar" aria-hidden="true">
                {role === 'buyer' ? 'B' : 'S'}
              </span>
            </div>

            <div className="pact-screen-body">
              <div className="pact-pact-head">
                <div>
                  <div className="pact-pact-id">{activePact.id}</div>
                  <h3 className="pact-pact-title">{activePact.title}</h3>
                </div>
                <StatusChip status={activePact.status} />
              </div>

              {!terminal && (
                <ol className="pact-steps" aria-label="Pact progress">
                  {steps.map((step, index) => (
                    <li
                      key={step}
                      className={`${index < currentStep ? 'done' : ''} ${index === currentStep ? 'current' : ''}`}
                    >
                      <span className="pact-step-dot">{index < currentStep ? '✓' : ''}</span>
                      <span className="pact-step-label">{step}</span>
                    </li>
                  ))}
                </ol>
              )}

              <div className="pact-amount-row">
                <div>
                  <span className="pact-amount-label">Escrow amount</span>
                  <strong className="pact-amount">{formatAmount(activePact.amount, activePact.asset)}</strong>
                </div>
                <div className="pact-parties">
                  <span>{shortenAddress(activePact.buyer)}</span>
                  <span aria-hidden="true">→</span>
                  <span>{shortenAddress(activePact.seller)}</span>
                </div>
              </div>

              <div className="pact-state-banner-stack">
                {scenario === 'pending' && (
                  <div className="pact-banner tone-pending" role="status" aria-live="polite">
                    <span className="pact-spinner" aria-hidden="true" />
                    <div>
                      <strong>Pending confirmation</strong>
                      <p>A transaction is in flight. Keep this screen open. Actions stay locked.</p>
                    </div>
                  </div>
                )}

                {scenario === 'unavailable' && (
                  <div className="pact-banner tone-danger" role="alert">
                    <div>
                      <strong>Payment Pacts is unavailable</strong>
                      <p>Nothing was sent. Retry is safe.</p>
                    </div>
                    <button type="button" className="pact-banner-btn" onClick={retryService}>
                      Retry connection
                    </button>
                  </div>
                )}

                {scenario === 'rejected' && (
                  <div className="pact-banner tone-danger" role="alert">
                    <div>
                      <strong>Action rejected</strong>
                      <p>No funds moved. Check the details and try again.</p>
                    </div>
                    <button type="button" className="pact-banner-btn" onClick={retryService}>
                      Retry
                    </button>
                  </div>
                )}

                {scenario !== 'pending' &&
                  scenario !== 'unavailable' &&
                  scenario !== 'rejected' &&
                  resolution.expired && (
                    <div className="pact-banner tone-warning" role="status" aria-live="polite">
                      <div>
                        <strong>
                          {activePact.status === 'Funded' ? 'Delivery deadline passed' : 'Expired'}
                        </strong>
                        <p>{expiredMessage}</p>
                      </div>
                    </div>
                  )}

                {!walletConnected && (
                  <div className="pact-banner tone-warning" role="alert">
                    <div>
                      <strong>Wallet disconnected</strong>
                      <p>Connect your wallet to run actions. Read-only details stay visible.</p>
                    </div>
                  </div>
                )}

                {feedback && (
                  <div
                    className={`pact-banner ${feedback.tone === 'success' ? 'tone-ok' : 'tone-danger'}`}
                    role={feedback.tone === 'success' ? 'status' : 'alert'}
                    aria-live="polite"
                  >
                    <div>
                      <strong>{feedback.tone === 'success' ? 'Success' : 'Could not complete'}</strong>
                      <p>{feedback.message}</p>
                      <code className="pact-code">{feedback.code}</code>
                    </div>
                  </div>
                )}
              </div>

              {renderScreenBody()}

              <div className="pact-linked">
                <span className="pact-linked-label">Linked screens</span>
                <div className="pact-linked-list">
                  {screen.links.map((linkId) => {
                    const link = FLOW_SCREENS[linkId];
                    return (
                      <button
                        key={linkId}
                        type="button"
                        className="pact-link-btn"
                        data-link-screen={linkId}
                        onClick={() => openScreen(linkId)}
                      >
                        {link.role === 'buyer' ? 'Buyer' : 'Seller'}: {link.label} →
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {transactionPreview && (
              <div className="pact-preview" style={{ padding: '0 16px 12px' }}>
                <h4 style={{ margin: '12px 0 4px' }}>Transaction preview</h4>
                <TransactionPreviewSummary preview={transactionPreview} />
              </div>
            )}

            <div className="pact-actionbar">
              {primaryGate && showPrimary && !primaryDisabled && (
                <p className="pact-gate-hint" id="pact-gate-hint">
                  {primaryGate.message}
                </p>
              )}
              {primaryGate && showPrimary && primaryDisabled && (
                <p className="pact-gate-hint blocked" id="pact-gate-hint">
                  {primaryGate.message}
                </p>
              )}
              {showPrimary && (
                <button
                  type="button"
                  className={`pact-primary-btn ${screen.action === 'dispute' ? 'danger' : ''} ${scenario === 'pending' ? 'loading' : ''}`}
                  id="pact-primary-action"
                  disabled={primaryDisabled}
                  aria-describedby="pact-gate-hint"
                  onClick={() => screen.action && runAction(screen.action)}
                >
                  {scenario === 'pending' && <span className="pact-spinner light" aria-hidden="true" />}
                  {scenario === 'pending' ? 'Pending confirmation…' : primaryLabel}
                </button>
              )}
              {screen.id === 'seller-accept' && (
                <button
                  type="button"
                  className="pact-secondary-btn"
                  id="pact-reject-action"
                  disabled={!primaryGate?.allowed || !walletConnected || scenario === 'pending'}
                  onClick={() => runAction('reject')}
                >
                  Decline offer
                </button>
              )}
              {!showPrimary && screen.links.length > 0 && (
                <button
                  type="button"
                  className="pact-primary-btn"
                  onClick={() => {
                    const next = screen.links.find((id) => FLOW_SCREENS[id].role === screen.role) ?? screen.links[0];
                    openScreen(next);
                  }}
                >
                  Next step →
                </button>
              )}
            </div>

            {showKeyboard && (
              <div className="pact-keyboard" aria-hidden="true">
                <div className="pact-keyboard-handle" />
                <div className="pact-keyboard-keys">
                  {'QWERTYUIOP'.split('').map((key) => (
                    <span key={key}>{key}</span>
                  ))}
                  {'ASDFGHJKL'.split('').map((key) => (
                    <span key={key}>{key}</span>
                  ))}
                  {'ZXCVBNM'.split('').map((key) => (
                    <span key={key}>{key}</span>
                  ))}
                </div>
              </div>
            )}
          </div>
          {showKeyboard && (
            <p className="pact-keyboard-caption" role="status">
              Keyboard open — the primary action stays above the keyboard.
            </p>
          )}
        </div>

        <aside className="pact-side" aria-label="Flow reference">
          <section className="pact-side-card">
            <h3>Screen map</h3>
            <p className="pact-side-desc">
              {role === 'buyer' ? 'Buyer journey from offer to settlement.' : 'Seller journey from offer to payout.'}
            </p>
            <div className="pact-screen-list">
              {screensByRole(role).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-screen-nav={item.id}
                  className={`pact-screen-link ${item.id === screenId ? 'active' : ''}`}
                  aria-current={item.id === screenId ? 'page' : undefined}
                  onClick={() => openScreen(item.id)}
                >
                  <span>{item.label}</span>
                  <small>{item.action ? actionLabel(item.action) : item.fixture}</small>
                </button>
              ))}
            </div>
          </section>

          <section className="pact-side-card">
            <h3>Screen contract</h3>
            <div className="pact-kv">
              <div>
                <span>Screen ID</span>
                <code>{screen.id}</code>
              </div>
              <div>
                <span>Role</span>
                <code>{screen.role}</code>
              </div>
              <div>
                <span>Action</span>
                <code>{screen.action ?? 'none'}</code>
              </div>
              <div>
                <span>Fixture</span>
                <code>{screen.fixture}</code>
              </div>
              <div>
                <span>Next on success</span>
                <code>{screen.next ?? 'terminal'}</code>
              </div>
              <div>
                <span>Fixture clock</span>
                <code>{resolution.expired ? 'deadline passed' : 'inside deadline'}</code>
              </div>
            </div>
            <p className="pact-side-desc">{screen.summary}</p>
            {primaryGate && (
              <p className={`pact-gate-note ${primaryGate.allowed && walletConnected ? 'ok' : 'blocked'}`}>
                {walletConnected ? primaryGate.message : 'Connect your wallet to continue.'}
              </p>
            )}
          </section>

          <section className="pact-side-card">
            <h3>State coverage</h3>
            <ul className="pact-state-list">
              {FLOW_SCENARIOS.map((item) => (
                <li key={item.id} className={scenario === item.id ? 'active' : ''}>
                  <strong>{item.label}</strong>
                  <span>{item.description}</span>
                </li>
              ))}
            </ul>
          </section>

          <section className="pact-side-card pact-assumption-card">
            <h3>Interface assumption</h3>
            <p className="pact-side-desc">
              Until PACT-001 (contract transitions) and PACT-002 (pact reads) land, fixtures in{' '}
              <code>paymentPactFlow.ts</code> stand in. Screens only call{' '}
              <code>evaluateActionGate</code>, <code>applyPactAction</code> and{' '}
              <code>toDiagnosticEvent</code>, so live adapters can replace the fixtures without UI
              changes. Fixtures {FIXTURE_PACTS.submitted.id} contain public test data only.
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}
