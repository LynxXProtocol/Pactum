import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { formatTokenAmount } from '../canonicalIntent';
import { useMobileViewport, useMobileWalletReturn } from '../useMobileTouchSupport';
import { deriveCostBreakdown } from './offer';
import type { BuyerJourneyStatus, JourneyNotice } from './machine';
import { useBuyerFundingJourney } from './useBuyerFundingJourney';
import type {
  BuyerFundingGateway,
  BuyerIntent,
  FundingNetwork,
  SharedPactOffer,
  ShareLink,
} from './types';
import './BuyerFundingJourney.css';

export interface BuyerFundingJourneyProps {
  readonly link: ShareLink;
  readonly walletAddress: string | null;
  readonly walletNetwork: FundingNetwork | null;
  readonly gateway: BuyerFundingGateway;
  readonly onConnectWallet?: () => void;
  readonly now?: () => number;
  readonly maxStalenessMs?: number;
  readonly statusPollMs?: number;
}

const STATUS_TEXT: Record<BuyerJourneyStatus, string> = {
  loading: 'Loading the agreement…',
  not_found: 'This payment link does not point to an agreement. Ask the sender for a new link.',
  load_failed: "We couldn't load this agreement. Nothing was signed.",
  invalid_offer:
    'This agreement could not be displayed safely, so it is not shown. Nothing was signed.',
  link_mismatch:
    'The terms of this agreement changed after the link was shared. Ask the sender for a new link before you accept or pay.',
  closed: 'This agreement can no longer be accepted or funded.',
  wallet_disconnected: 'Review the terms below. Connect your wallet to accept and fund.',
  wrong_account:
    'The connected wallet is not the buyer on this agreement. Switch to the buyer account.',
  wrong_network:
    'Your wallet is on a different network from this agreement. Switch networks to continue.',
  stale: 'This view is out of date. Refresh before you sign anything.',
  review_terms: 'Review the terms. Accepting them does not move any funds.',
  confirm_accept: 'Confirm exactly what you are accepting.',
  accepting: 'Waiting for your wallet to sign the acceptance…',
  awaiting_counterparty: 'You have accepted. Funding opens once the other side is ready.',
  ready_to_fund: 'Terms accepted by both parties. You can now fund the escrow.',
  confirm_fund: 'Confirm exactly what you are paying.',
  funding_signing: 'Waiting for your wallet to sign the payment…',
  funding_submitted:
    'Payment submitted. Waiting for the network to confirm it reached the escrow — it is not funded yet.',
  funding_unknown:
    "We can't confirm whether your payment was sent. Don't pay again: we are checking the payment status.",
  funded: 'Escrow funded. The deposit was confirmed on the network.',
  terms_changed:
    'The agreement changed. Nothing was signed. Refresh to review the current version.',
  failed: 'This step could not be completed.',
};

const BLOCK_TEXT: Partial<Record<string, string>> = {
  DEADLINE_PASSED: 'The deadline to accept or fund has passed.',
  PACT_CLOSED: 'The agreement was cancelled, refunded or closed.',
  ESCROW_NOT_BOUND: 'Waiting for the escrow to be set up for this agreement.',
  TERMS_NOT_ACCEPTED: 'Waiting for the seller to accept the same terms.',
  CREDITED_AMOUNT_MISMATCH:
    'The escrow reported a deposit that does not match the agreed amount. Do not pay again; contact support.',
};

const STEPS = [
  'Review terms',
  'Accept terms',
  'Other side ready',
  'Fund escrow',
  'Deposit confirmed',
] as const;

function stepIndex(status: BuyerJourneyStatus, offer: SharedPactOffer | null): number {
  switch (status) {
    case 'confirm_accept':
    case 'accepting':
      return 1;
    case 'awaiting_counterparty':
      return 2;
    case 'ready_to_fund':
    case 'confirm_fund':
    case 'funding_signing':
    case 'funding_submitted':
    case 'funding_unknown':
      return 3;
    case 'funded':
      return 4;
    default:
      if (offer?.agreementState === 'accepted') return 3;
      if (offer?.buyerAccepted) return 2;
      return 0;
  }
}

function money(amount: bigint, offer: SharedPactOffer): string {
  return `${formatTokenAmount(amount, offer.asset.decimals)} ${offer.asset.code}`;
}

function xlmFee(stroops: bigint): string {
  return `${formatTokenAmount(stroops, 7)} XLM`;
}

function utc(seconds: number): string {
  return `${new Date(seconds * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** "2-day" style, for use before a noun. */
function durationAdjective(seconds: number): string {
  if (seconds % 86400 === 0) return `${seconds / 86400}-day`;
  if (seconds % 3600 === 0) return `${seconds / 3600}-hour`;
  return `${seconds}-second`;
}

function duration(seconds: number): string {
  if (seconds % 86400 === 0) return `${seconds / 86400} day${seconds === 86400 ? '' : 's'}`;
  if (seconds % 3600 === 0) return `${seconds / 3600} hour${seconds === 3600 ? '' : 's'}`;
  return `${seconds} seconds`;
}

const REMEDY_TEXT = {
  refund: 'refund to you',
  dispute: 'dispute decided by the resolver',
} as const;
const SILENCE_TEXT = {
  refund: 'refunded to you',
  cancel: 'cancelled',
  dispute: 'sent to the resolver as a dispute',
} as const;

function NoticeBanner({ notice, onDismiss }: { notice: JourneyNotice; onDismiss: () => void }) {
  return (
    <div
      className={`bfj-notice bfj-notice--${notice.tone}`}
      role={notice.tone === 'info' ? 'status' : 'alert'}
    >
      <p>{notice.message}</p>
      <button type="button" className="bfj-link-button" onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  );
}

function OfferDetails({ offer, link }: { offer: SharedPactOffer; link: ShareLink }) {
  const cost = deriveCostBreakdown(offer);
  const digestMatches = offer.termsDigest === link.pinnedTermsDigest;
  return (
    <div className="bfj-grid">
      <section className="bfj-card" aria-labelledby="bfj-terms-heading">
        <h3 id="bfj-terms-heading">Terms</h3>
        <p className="bfj-title">{offer.title}</p>
        <p>{offer.publicSummary}</p>
        <dl className="bfj-dl">
          <dt>Terms fingerprint</dt>
          <dd>
            <code className="bfj-code">{offer.termsDigest}</code>
            <span className={digestMatches ? 'bfj-ok' : 'bfj-bad'}>
              {digestMatches ? 'Matches your link' : 'Does not match your link'}
            </span>
          </dd>
          <dt>Version</dt>
          <dd>Revision {offer.offerRevision}. These terms cannot be edited once accepted.</dd>
        </dl>
        <p className="bfj-muted">
          The full private terms are shared directly between you and the seller. Only their
          fingerprint is stored here.
        </p>
      </section>

      <section className="bfj-card" aria-labelledby="bfj-money-heading">
        <h3 id="bfj-money-heading">Exact amounts</h3>
        <dl className="bfj-dl bfj-dl--money">
          <dt>Escrow deposit</dt>
          <dd>{money(cost.escrowDepositMinor, offer)}</dd>
          <dt>Protocol fee</dt>
          <dd>
            {money(cost.protocolFeeMinor, offer)} · paid by{' '}
            {cost.protocolFeePayer === 'buyer' ? 'you' : 'the seller'}
          </dd>
          <dt>Total from your wallet</dt>
          <dd>
            <strong>{money(cost.buyerDebitMinor, offer)}</strong>
          </dd>
          <dt>Network fee</dt>
          <dd>up to {xlmFee(cost.networkFeeMaxStroops)}</dd>
          <dt>Seller receives on release</dt>
          <dd>{money(cost.sellerReceivesMinor, offer)}</dd>
          <dt>Asset</dt>
          <dd>
            {offer.asset.code}
            {offer.asset.issuer ? (
              <>
                {' '}
                · issuer <code className="bfj-code">{offer.asset.issuer}</code>
              </>
            ) : (
              ' (native)'
            )}{' '}
            on <strong>{offer.network}</strong>
            {offer.network !== 'mainnet' ? ' — test funds only' : ''}
          </dd>
        </dl>
      </section>

      <section className="bfj-card" aria-labelledby="bfj-parties-heading">
        <h3 id="bfj-parties-heading">Parties</h3>
        <dl className="bfj-dl">
          <dt>Buyer (you)</dt>
          <dd>
            <code className="bfj-code">{offer.buyer}</code>
          </dd>
          <dt>Seller</dt>
          <dd>
            <code className="bfj-code">{offer.seller}</code>
          </dd>
          <dt>Resolver</dt>
          <dd>
            {offer.resolver ? (
              <code className="bfj-code">{offer.resolver}</code>
            ) : (
              'None — disputes are not available for this agreement'
            )}
          </dd>
          <dt>Escrow</dt>
          <dd>
            {offer.escrowAddress ? (
              <code className="bfj-code">{offer.escrowAddress}</code>
            ) : (
              'Not set up yet'
            )}
          </dd>
        </dl>
      </section>

      <section className="bfj-card" aria-labelledby="bfj-policy-heading">
        <h3 id="bfj-policy-heading">Deadlines, cancellation and disputes</h3>
        <dl className="bfj-dl">
          <dt>Accept by</dt>
          <dd>{utc(offer.acceptBy)}</dd>
          <dt>Fund by</dt>
          <dd>{utc(offer.fundBy)}</dd>
          <dt>Delivery due</dt>
          <dd>{utc(offer.dueAt)}</dd>
          <dt>Cancellation</dt>
          <dd>
            Before payment is released, the agreement can be cancelled only if both you and the
            seller agree.
          </dd>
          <dt>If delivery is late</dt>
          <dd>
            After a {durationAdjective(offer.policy.deadlineGraceSeconds)} grace period:{' '}
            {offer.policy.remedies.map((remedy) => REMEDY_TEXT[remedy]).join(' or ')}.
          </dd>
          <dt>Review window</dt>
          <dd>
            {duration(offer.policy.reviewWindowSeconds)} to review each delivery. If you do not
            respond, the agreement is {SILENCE_TEXT[offer.policy.silenceResolutionAction]} — payment
            is never released automatically.
          </dd>
          <dt>Revisions</dt>
          <dd>Up to {offer.policy.revisionLimit}</dd>
          <dt>Policy</dt>
          <dd>
            {offer.policy.policyId} v{offer.policy.version}
          </dd>
        </dl>
      </section>
    </div>
  );
}

function IntentDialog({
  intent,
  offer,
  busy,
  onConfirm,
  onCancel,
  fallbackFocus,
}: {
  intent: BuyerIntent;
  offer: SharedPactOffer;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** Where focus goes on close when the opener is gone (or was never focused, e.g. Safari). */
  fallbackFocus: () => HTMLElement | null;
}) {
  const [agreed, setAgreed] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const consentId = useId();
  const isFund = intent.action === 'FUND_ESCROW';
  const viewport = useMobileViewport();

  const panelRef = useRef<HTMLDivElement>(null);

  // Modal behaviour: move focus in on open, keep it inside, give it back on close.
  useEffect(() => {
    const active = document.activeElement;
    const opener = active instanceof HTMLElement && active !== document.body ? active : null;
    headingRef.current?.focus();
    return () => {
      // Runs after the dialog unmounts; wait a frame so the footer has re-rendered.
      setTimeout(() => {
        if (opener?.isConnected) opener.focus();
        else fallbackFocus()?.focus();
      }, 0);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once per dialog instance
  }, []);

  function trapFocus(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      if (!busy) onCancel();
      return;
    }
    if (event.key !== 'Tab' || !panelRef.current) return;
    const focusable = [
      ...panelRef.current.querySelectorAll<HTMLElement>('button, input, [tabindex="-1"]'),
    ].filter((el) => !el.hasAttribute('disabled'));
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <div
      className="bfj-backdrop"
      data-keyboard-open={viewport.keyboardOpen ? 'true' : 'false'}
      style={
        viewport.keyboardInsetPx > 0
          ? { paddingBottom: `${viewport.keyboardInsetPx + 12}px` }
          : undefined
      }
    >
      <div
        ref={panelRef}
        className="bfj-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={trapFocus}
      >
        <div className="bfj-dialog-body">
          <h3 id={titleId} ref={headingRef} tabIndex={-1}>
            {isFund ? 'Confirm payment into escrow' : 'Confirm acceptance of terms'}
          </h3>
          <p>
            {isFund
              ? `Your wallet will ask you to send ${money(BigInt(intent.buyerDebitMinor), offer)} plus a network fee of up to ${xlmFee(BigInt(intent.networkFeeMaxStroops))}. The escrow holds ${money(BigInt(intent.amountMinor), offer)} until delivery is approved, refunded or resolved.`
              : 'Your wallet will ask you to sign this acceptance. No funds move when you accept.'}
          </p>
          <dl className="bfj-dl bfj-dl--intent" aria-label="What you are signing">
            <dt>Action</dt>
            <dd>{isFund ? 'Fund escrow' : 'Accept terms'}</dd>
            <dt>Agreement</dt>
            <dd>
              {intent.pactId} · revision {intent.offerRevision} · {intent.network}
            </dd>
            <dt>Terms fingerprint</dt>
            <dd>
              <code className="bfj-code">{intent.termsDigest}</code>
            </dd>
            <dt>Escrow deposit</dt>
            <dd>{money(BigInt(intent.amountMinor), offer)}</dd>
            <dt>Total from your wallet</dt>
            <dd>{money(BigInt(intent.buyerDebitMinor), offer)}</dd>
            <dt>Escrow</dt>
            <dd>
              {intent.escrowAddress ? (
                <code className="bfj-code">{intent.escrowAddress}</code>
              ) : (
                'Not set up yet'
              )}
            </dd>
            <dt>Policy</dt>
            <dd>
              {intent.policyId} v{intent.policyVersion}
            </dd>
            <dt>Intent fingerprint</dt>
            <dd>
              <code className="bfj-code">{intent.intentDigest}</code>
            </dd>
          </dl>
        </div>
        <div className="bfj-dialog-footer">
          <label className="bfj-consent" htmlFor={consentId}>
            <input
              id={consentId}
              type="checkbox"
              checked={agreed}
              onChange={(event) => setAgreed(event.target.checked)}
            />
            <span>
              {isFund
                ? 'I understand this payment goes into escrow and is not sent to the seller until the agreement says so.'
                : 'I have read these terms, amounts, the resolver and the cancellation policy, and I accept them.'}
            </span>
          </label>
          <div className="bfj-actions">
            <button
              type="button"
              className="bfj-button bfj-button--primary"
              disabled={!agreed || busy}
              onClick={onConfirm}
            >
              {isFund ? 'Sign and pay' : 'Sign and accept'}
            </button>
            <button type="button" className="bfj-button" disabled={busy} onClick={onCancel}>
              Cancel
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Buyer acceptance & funding journey (PACT-093 / #501).
 *
 * Shows the immutable terms, exact amounts, resolver and cancellation policy before
 * any consent control, then walks the buyer through accept → fund with explicit
 * states for loading, empty, stale, rejection, retry, wallet-disconnected and
 * unconfirmed payments. "Funded" is only shown once the deposit is confirmed.
 */
export function BuyerFundingJourney({
  link,
  walletAddress,
  walletNetwork,
  gateway,
  onConnectWallet,
  now,
  maxStalenessMs,
  statusPollMs,
}: BuyerFundingJourneyProps) {
  const lastStatusCheckOkRef = useRef<boolean>(true);
  const lastOfferFetchOkRef = useRef<boolean>(true);

  const observedGateway = useMemo<BuyerFundingGateway>(
    () => ({
      fetchOffer: async (pactId, signal) => {
        try {
          const result = await gateway.fetchOffer(pactId, signal);
          lastOfferFetchOkRef.current = true;
          return result;
        } catch (err) {
          lastOfferFetchOkRef.current = false;
          throw err;
        }
      },
      acceptTerms: (req) => gateway.acceptTerms(req),
      fundEscrow: (req) => gateway.fundEscrow(req),
      getFundingStatus: async (req) => {
        try {
          const result = await gateway.getFundingStatus(req);
          lastStatusCheckOkRef.current = true;
          return result;
        } catch (err) {
          lastStatusCheckOkRef.current = false;
          throw err;
        }
      },
    }),
    [gateway],
  );

  const journey = useBuyerFundingJourney({
    link,
    walletAddress,
    walletNetwork,
    gateway: observedGateway,
    now,
    maxStalenessMs,
    statusPollMs,
  });
  const { state } = journey;
  const { status, offer, notice } = state;
  const showDetails =
    offer !== null &&
    status !== 'link_mismatch' &&
    status !== 'invalid_offer' &&
    status !== 'not_found';
  const current = stepIndex(status, offer);
  const blockText = state.blockReason ? BLOCK_TEXT[state.blockReason] : undefined;
  const busy = status === 'accepting' || status === 'funding_signing';
  // Only reconcile post-submission unsettled states on wallet return; preserve
  // in-flight `accepting` / `funding_signing` operations so their settlement
  // and outstandingFunding key are never cleared prematurely by a refresh.
  const activePendingAction =
    status === 'funding_submitted' || status === 'funding_unknown' ? status : null;
  const hasOutstandingFunding = state.outstandingFunding !== null;

  const { walletReturn, dismissWalletReturn } = useMobileWalletReturn({
    activePendingAction,
    walletConnected: Boolean(walletAddress),
    onReturnReconcile: async () => {
      if (hasOutstandingFunding) {
        lastStatusCheckOkRef.current = false;
        await journey.checkFundingStatus();
        return lastStatusCheckOkRef.current;
      }
      lastOfferFetchOkRef.current = false;
      await journey.refresh();
      return lastOfferFetchOkRef.current;
    },
    now,
    staleAfterMs: maxStalenessMs,
  });

  const rootRef = useRef<HTMLElement>(null);
  const fallbackFocus = () =>
    rootRef.current?.querySelector<HTMLElement>('.bfj-actions--footer button') ??
    rootRef.current?.querySelector<HTMLElement>('#bfj-heading') ??
    null;

  return (
    <section
      ref={rootRef}
      className="bfj"
      aria-labelledby="bfj-heading"
      data-status={status}
      aria-busy={status === 'loading' || busy}
    >
      <header className="bfj-header">
        <div>
          <h2 id="bfj-heading" tabIndex={-1}>
            Review and fund agreement
          </h2>
          <p className="bfj-muted">
            Agreement <code>{link.pactId}</code>
            {offer ? (
              <>
                {' '}
                · <strong>{offer.network}</strong>
              </>
            ) : null}
          </p>
        </div>
        <button
          type="button"
          className="bfj-button"
          onClick={() => void journey.refresh()}
          disabled={busy}
        >
          Refresh
        </button>
      </header>

      <ol className="bfj-steps" aria-label="Progress">
        {STEPS.map((step, index) => (
          <li
            key={step}
            className={index < current ? 'is-done' : index === current ? 'is-current' : undefined}
            aria-current={index === current ? 'step' : undefined}
          >
            <span className="bfj-step-dot" aria-hidden="true">
              {index < current ? '✓' : index + 1}
            </span>
            {step}
          </li>
        ))}
      </ol>

      <div className={`bfj-status bfj-status--${status}`} role="status" aria-live="polite">
        <p>{STATUS_TEXT[status]}</p>
        {blockText && status !== 'funded' ? <p className="bfj-muted">{blockText}</p> : null}
        {state.outstandingFunding?.transactionHash && status !== 'funded' ? (
          <p className="bfj-muted">
            Transaction <code className="bfj-code">{state.outstandingFunding.transactionHash}</code>
          </p>
        ) : null}
        {status === 'funded' && state.receipt ? (
          <p className="bfj-muted">
            Receipt for{' '}
            {offer ? money(state.receipt.amountMinor, offer) : state.receipt.amountMinor.toString()}{' '}
            · transaction <code className="bfj-code">{state.receipt.transactionHash}</code>
          </p>
        ) : null}
      </div>

      {notice ? <NoticeBanner notice={notice} onDismiss={journey.dismissNotice} /> : null}

      {walletReturn.message ? (
        <div
          className={`bfj-notice bfj-notice--${walletReturn.status === 'returned_reconciling' ? 'info' : 'warning'}`}
          role={walletReturn.status === 'returned_reconciling' ? 'status' : 'alert'}
          data-wallet-return-status={walletReturn.status}
        >
          <p>{walletReturn.message}</p>
          <div className="bfj-actions">
            {walletReturn.status === 'returned_disconnected' && onConnectWallet ? (
              <button
                type="button"
                className="bfj-button bfj-button--primary"
                onClick={onConnectWallet}
              >
                Reconnect wallet
              </button>
            ) : null}
            {walletReturn.status === 'returned_stale' || walletReturn.status === 'failed' ? (
              <button
                type="button"
                className="bfj-button bfj-button--primary"
                onClick={() => void journey.refresh()}
              >
                Refresh now
              </button>
            ) : null}
            <button type="button" className="bfj-link-button" onClick={dismissWalletReturn}>
              Dismiss
            </button>
          </div>
        </div>
      ) : null}

      {status === 'loading' && !offer ? <div className="bfj-skeleton" aria-hidden="true" /> : null}

      {showDetails && offer ? <OfferDetails offer={offer} link={link} /> : null}

      {(status === 'confirm_accept' || status === 'confirm_fund' || busy) &&
      state.intent &&
      offer ? (
        <IntentDialog
          key={state.intent.intentDigest}
          intent={state.intent}
          offer={offer}
          busy={busy}
          onConfirm={() => void journey.confirm()}
          onCancel={journey.cancelReview}
          fallbackFocus={fallbackFocus}
        />
      ) : null}

      <div className="bfj-actions bfj-actions--footer">
        {status === 'wallet_disconnected' && onConnectWallet ? (
          <button
            type="button"
            className="bfj-button bfj-button--primary"
            onClick={onConnectWallet}
          >
            Connect wallet
          </button>
        ) : null}
        {status === 'review_terms' ? (
          <button
            type="button"
            className="bfj-button bfj-button--primary"
            onClick={() => void journey.reviewAccept()}
          >
            Review and accept terms
          </button>
        ) : null}
        {status === 'ready_to_fund' ? (
          <button
            type="button"
            className="bfj-button bfj-button--primary"
            onClick={() => void journey.reviewFund()}
          >
            Review payment
          </button>
        ) : null}
        {status === 'funding_unknown' || status === 'funding_submitted' ? (
          <button
            type="button"
            className="bfj-button"
            onClick={() => void journey.checkFundingStatus()}
          >
            Check payment status
          </button>
        ) : null}
        {status === 'load_failed' ||
        status === 'stale' ||
        status === 'terms_changed' ||
        status === 'awaiting_counterparty' ||
        status === 'failed' ? (
          <button
            type="button"
            className="bfj-button bfj-button--primary"
            onClick={() => void journey.refresh()}
          >
            {status === 'load_failed' ? 'Try again' : 'Refresh'}
          </button>
        ) : null}
      </div>

      <details className="bfj-diagnostics">
        <summary>Diagnostics</summary>
        <p className="bfj-muted">
          Safe to share with support: contains no addresses, amounts or terms.
        </p>
        <ol>
          {state.diagnostics.map((event, index) => (
            <li key={`${event.atMs}-${index}`}>
              <code>
                {new Date(event.atMs).toISOString()} {event.type}
                {event.status ? ` status=${event.status}` : ''}
                {event.code ? ` code=${event.code}` : ''}
                {event.intentDigest ? ` intent=${event.intentDigest.slice(0, 12)}` : ''}
                {event.offerRevision ? ` rev=${event.offerRevision}` : ''}
              </code>
            </li>
          ))}
        </ol>
      </details>
    </section>
  );
}

export default BuyerFundingJourney;
