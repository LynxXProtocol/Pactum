/**
 * Interactive Design Reference for Shared Status Badges & Money Formatting
 * (PACT-022 / Issue #364).
 *
 * Route: `/design/status-and-money` (Sidebar -> Design -> Status & Money)
 * Deep-link query params for deterministic review and screenshot capture:
 *   ?view=success|loading|empty|error&wallet=connected|disconnected&grayscale=1
 */
import React, { useMemo, useState } from 'react';
import {
  LEGACY_COMMITMENT_STATUSES,
  MAX_I128,
  PACT_PAYMENT_LIFECYCLE_VERSION,
  PACT_PAYMENT_STATES,
} from '@pactum/domain';
import {
  MONEY_FORMAT_EXAMPLES,
  formatMoneySafe,
  type MoneyDirection,
  type MoneySemantic,
} from '../lib/moneyFormat';
import {
  CORE_PAYMENT_BADGE_CATEGORIES,
  resolvePaymentBadgeMeta,
  type PaymentBadgeInput,
} from '../lib/statusPresentation';
import { LegacyStatusBadge, StatusBadge } from './StatusBadge';
import { MoneyAmount } from './MoneyAmount';
import './StatusAndMoney.css';

export type ReferenceViewState = 'success' | 'loading' | 'empty' | 'error';

export interface StatusAndMoneyReferenceProps {
  /** Initial view state (defaults to URL `?view=` or `'success'`). */
  readonly initialViewState?: ReferenceViewState;
  /** Initial wallet connection state (defaults to URL `?wallet=` or connected when a wallet is present). */
  readonly initialWalletConnected?: boolean;
  /** Initial monochrome preview toggle (defaults to URL `?grayscale=1`). */
  readonly initialGrayscale?: boolean;
  /** Optional wallet connect callback when rendered inside the host shell. */
  readonly onConnectWallet?: () => void;
}

function readInitialQueryParams(): {
  view: ReferenceViewState;
  walletConnected: boolean;
  grayscale: boolean;
} {
  if (typeof window === 'undefined') {
    return { view: 'success', walletConnected: true, grayscale: false };
  }
  const params = new URLSearchParams(window.location.search);
  const rawView = params.get('view');
  const view: ReferenceViewState =
    rawView === 'loading' || rawView === 'empty' || rawView === 'error' ? rawView : 'success';
  const walletConnected = params.get('wallet') !== 'disconnected';
  const grayscale = params.get('grayscale') === '1' || params.get('grayscale') === 'true';
  return { view, walletConnected, grayscale };
}

const ALL_PAYMENT_STATE_CARDS: readonly {
  readonly state: PaymentBadgeInput;
  readonly contractLabel: string;
}[] = Object.freeze([
  ...PACT_PAYMENT_STATES.map((state) => ({
    state,
    contractLabel: `PACT-015: "${state}"`,
  })),
  { state: 'disputed', contractLabel: 'Escrow freeze: "disputed"' },
  { state: null, contractLabel: 'Fail-closed: null / unknown' },
]);

const PLAYGROUND_PRESETS: readonly {
  readonly id: string;
  readonly label: string;
  readonly input: string;
  readonly decimals: number;
  readonly assetCode: string;
  readonly status: PaymentBadgeInput;
  readonly direction: MoneyDirection;
}[] = Object.freeze([
  {
    id: 'preset-zero',
    label: 'Zero',
    input: '0',
    decimals: 7,
    assetCode: 'XLM',
    status: 'pending',
    direction: 'neutral',
  },
  {
    id: 'preset-stroop',
    label: '1 stroop',
    input: '1',
    decimals: 7,
    assetCode: 'XLM',
    status: 'reserved',
    direction: 'neutral',
  },
  {
    id: 'preset-large',
    label: '> MAX_SAFE_INTEGER',
    input: '90071992547409931',
    decimals: 7,
    assetCode: 'XLM',
    status: 'released',
    direction: 'credit',
  },
  {
    id: 'preset-i128',
    label: 'i128::MAX',
    input: MAX_I128.toString(10),
    decimals: 7,
    assetCode: 'XLM',
    status: 'reserved',
    direction: 'neutral',
  },
  {
    id: 'preset-invalid',
    label: 'Invalid (100.5)',
    input: '100.5',
    decimals: 7,
    assetCode: 'XLM',
    status: 'refunded',
    direction: 'debit',
  },
]);

export const StatusAndMoneyReference: React.FC<StatusAndMoneyReferenceProps> = ({
  initialViewState,
  initialWalletConnected,
  initialGrayscale,
  onConnectWallet,
}) => {
  const initialQuery = useMemo(() => readInitialQueryParams(), []);

  const [viewState, setViewState] = useState<ReferenceViewState>(
    initialViewState ?? initialQuery.view,
  );
  const [walletConnected, setWalletConnected] = useState<boolean>(
    initialWalletConnected ?? initialQuery.walletConnected,
  );
  const [grayscale, setGrayscale] = useState<boolean>(
    initialGrayscale ?? initialQuery.grayscale,
  );

  // Interactive playground state
  const [rawBaseUnits, setRawBaseUnits] = useState<string>('250000000');
  const [decimals, setDecimals] = useState<number>(7);
  const [assetCode, setAssetCode] = useState<string>('XLM');
  const [playgroundStatus, setPlaygroundStatus] = useState<string>('reserved');
  const [direction, setDirection] = useState<MoneyDirection>('neutral');

  const playgroundSemantic: MoneySemantic =
    direction !== 'neutral'
      ? direction
      : playgroundStatus === 'reserved' ||
          playgroundStatus === 'released' ||
          playgroundStatus === 'refunded' ||
          playgroundStatus === 'pending'
        ? playgroundStatus
        : 'neutral';

  const playgroundEvaluation = useMemo(
    () =>
      formatMoneySafe(rawBaseUnits, {
        decimals,
        assetCode,
        direction,
        semantic: playgroundSemantic,
      }),
    [rawBaseUnits, decimals, assetCode, direction, playgroundSemantic],
  );

  const handleStateChange = (next: ReferenceViewState) => {
    setViewState(next);
  };

  return (
    <div
      className={`pact-sm-ref ${grayscale ? 'pact-sm-ref--grayscale' : ''}`.trim()}
      data-testid="status-money-reference"
      data-view-state={viewState}
      data-wallet-state={walletConnected ? 'connected' : 'disconnected'}
      data-grayscale={grayscale ? 'true' : 'false'}
    >
      <div className="section-header">
        <div>
          <div className="section-title">Status Badges &amp; Money Formatting</div>
          <div className="section-sub">
            Shared Payment Pacts presentation primitives built on PACT-013 base-unit amounts and
            PACT-015 ({PACT_PAYMENT_LIFECYCLE_VERSION}) payment states. Never color-only.
          </div>
        </div>
      </div>

      {/* Deterministic State & Accessibility Verification Controls */}
      <div className="pact-sm-ref__toolbar" role="region" aria-label="Reference view controls">
        <div className="pact-sm-ref__controls" role="group" aria-label="UI state">
          {(['success', 'loading', 'empty', 'error'] as const).map((stateOption) => (
            <button
              key={stateOption}
              type="button"
              className="pact-sm-ref__btn"
              aria-pressed={viewState === stateOption}
              data-testid={`state-btn-${stateOption}`}
              onClick={() => handleStateChange(stateOption)}
            >
              State: {stateOption}
            </button>
          ))}
        </div>

        <div className="pact-sm-ref__controls" role="group" aria-label="Environment toggles">
          <button
            type="button"
            className="pact-sm-ref__btn"
            aria-pressed={!walletConnected}
            data-testid="toggle-wallet-btn"
            onClick={() => setWalletConnected((prev) => !prev)}
          >
            {walletConnected ? 'Wallet: Connected' : 'Wallet: Disconnected'}
          </button>
          <button
            type="button"
            className="pact-sm-ref__btn"
            aria-pressed={grayscale}
            data-testid="toggle-grayscale-btn"
            onClick={() => setGrayscale((prev) => !prev)}
          >
            {grayscale ? 'Monochrome check: On' : 'Monochrome check: Off'}
          </button>
        </div>
      </div>

      {/* Wallet-disconnected notice (read-only amounts & states remain visible) */}
      {!walletConnected && (
        <div
          className="pact-sm-ref__banner pact-sm-ref__banner--wallet"
          role="status"
          data-testid="wallet-disconnected-banner"
        >
          <div>
            <strong>Wallet disconnected — read-only view.</strong> Formatted amounts and payment
            status badges stay visible without a wallet; connect a Stellar wallet to fund, release,
            or refund escrow.
          </div>
          <button
            type="button"
            className="pact-sm-ref__btn"
            onClick={() => {
              setWalletConnected(true);
              onConnectWallet?.();
            }}
          >
            Reconnect wallet
          </button>
        </div>
      )}

      {/* Explicit Loading State */}
      {viewState === 'loading' && (
        <section
          className="pact-sm-ref__card"
          aria-busy="true"
          aria-label="Loading payment summary"
          data-testid="view-state-loading"
        >
          <div className="pact-sm-ref__banner" role="status">
            <span>Loading authoritative payment state and escrowed amount…</span>
          </div>
          <div className="pact-sm-ref__preview">
            <StatusBadge status="pending" loading />
            <MoneyAmount amount="0" loading size="lg" />
          </div>
        </section>
      )}

      {/* Explicit Empty State */}
      {viewState === 'empty' && (
        <section
          className="pact-sm-ref__card"
          aria-label="Empty payment summary"
          data-testid="view-state-empty"
        >
          <div className="pact-sm-ref__banner" role="status">
            <span>
              No payment pacts or escrowed amounts to display yet. Empty amounts render an explicit
              dash with screen-reader text rather than fabricating 0.00.
            </span>
          </div>
          <div className="pact-sm-ref__preview">
            <StatusBadge status="draft" />
            <MoneyAmount amount={null} emptyLabel="No escrowed amount yet" size="lg" />
          </div>
        </section>
      )}

      {/* Explicit Error & Recovery State */}
      {viewState === 'error' && (
        <section
          className="pact-sm-ref__card"
          aria-label="Error payment summary"
          data-testid="view-state-error"
        >
          <div className="pact-sm-ref__banner pact-sm-ref__banner--error" role="alert">
            <div>
              <strong>Unable to load authoritative payment state.</strong> Unrecognized statuses and
              malformed amounts fail closed instead of guessing pending or zero.
            </div>
            <button
              type="button"
              className="pact-sm-ref__btn"
              data-testid="error-retry-btn"
              onClick={() => setViewState('success')}
            >
              Retry
            </button>
          </div>
          <div className="pact-sm-ref__preview">
            <StatusBadge status={null} />
            <MoneyAmount amount="100.5" assetCode="XLM" decimals={7} size="lg" />
          </div>
        </section>
      )}

      {/* Populated Success Content */}
      {viewState === 'success' && (
        <>
          {/* 1. Core Payment Status Badges */}
          <section aria-label="Core payment status badges">
            <h2 className="section-title" style={{ fontSize: '16px', marginBottom: '10px' }}>
              1. Core Payment Status Badges (Text + Distinct Icon + Border Pattern)
            </h2>
            <div className="pact-sm-ref__grid" data-testid="core-badges-grid">
              {CORE_PAYMENT_BADGE_CATEGORIES.map((category) => {
                const meta = resolvePaymentBadgeMeta(category);
                return (
                  <div key={category} className="pact-sm-ref__card">
                    <div className="pact-sm-ref__card-head">
                      <StatusBadge status={category} />
                      <span className="pact-sm-ref__code">
                        icon: {meta.icon} · {meta.borderStyle}
                      </span>
                    </div>
                    <p className="pact-sm-ref__meta">{meta.description}</p>
                  </div>
                );
              })}
            </div>
          </section>

          {/* 2. Complete PACT-015 State Mapping */}
          <section aria-label="PACT-015 payment lifecycle mapping">
            <h2 className="section-title" style={{ fontSize: '16px', marginBottom: '10px' }}>
              2. Complete PACT-015 Payment State Vocabulary ({PACT_PAYMENT_LIFECYCLE_VERSION})
            </h2>
            <div className="pact-sm-ref__grid" data-testid="pact015-badges-grid">
              {ALL_PAYMENT_STATE_CARDS.map((entry) => {
                const meta = resolvePaymentBadgeMeta(entry.state);
                return (
                  <div key={entry.contractLabel} className="pact-sm-ref__card">
                    <div className="pact-sm-ref__card-head">
                      <StatusBadge status={entry.state} />
                      <span className="pact-sm-ref__code">{entry.contractLabel}</span>
                    </div>
                    <p className="pact-sm-ref__meta">
                      Category: <strong>{meta.category}</strong> ·{' '}
                      {meta.isTerminal ? 'Terminal' : 'Non-terminal'}
                    </p>
                  </div>
                );
              })}
            </div>
          </section>

          {/* 3. Precision-Safe Money Formatting Matrix */}
          <section aria-label="Money formatting examples">
            <h2 className="section-title" style={{ fontSize: '16px', marginBottom: '10px' }}>
              3. Precision-Safe Money Formatting (Zero, Fractional, Large, &amp; Invalid)
            </h2>
            <div className="pact-sm-ref__list" data-testid="money-examples-list">
              {MONEY_FORMAT_EXAMPLES.map((example) => (
                <div key={example.id} className="pact-sm-ref__row" data-testid={`example-${example.id}`}>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: '13.5px', marginBottom: '4px' }}>
                      {example.label}
                    </div>
                    <span className="pact-sm-ref__code">
                      baseUnits=&quot;{example.input}&quot; · decimals={example.decimals}
                    </span>
                  </div>
                  <div>
                    <MoneyAmount
                      amount={example.input}
                      decimals={example.decimals}
                      assetCode={example.assetCode}
                      direction={example.direction}
                      semantic={example.semantic}
                      showSemanticTag={example.semantic !== undefined && example.semantic !== 'neutral'}
                    />
                  </div>
                  <p className="pact-sm-ref__meta">{example.note}</p>
                </div>
              ))}
            </div>
          </section>

          {/* 4. Interactive Playground */}
          <section className="pact-sm-ref__playground" aria-label="Interactive formatter playground">
            <div className="pact-sm-ref__card-head">
              <h2 className="section-title" style={{ fontSize: '16px', margin: 0 }}>
                4. Interactive Contract Verifier
              </h2>
              <div className="pact-sm-ref__controls">
                {PLAYGROUND_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className="pact-sm-ref__btn"
                    data-testid={preset.id}
                    onClick={() => {
                      setRawBaseUnits(preset.input);
                      setDecimals(preset.decimals);
                      setAssetCode(preset.assetCode);
                      setPlaygroundStatus(preset.status ?? 'pending');
                      setDirection(preset.direction);
                    }}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="pact-sm-ref__fields">
              <div className="pact-sm-ref__field">
                <label htmlFor="sm-base-units">Base units (integer string)</label>
                <input
                  id="sm-base-units"
                  type="text"
                  value={rawBaseUnits}
                  onChange={(e) => setRawBaseUnits(e.target.value)}
                />
              </div>
              <div className="pact-sm-ref__field">
                <label htmlFor="sm-decimals">Decimals (0–18)</label>
                <input
                  id="sm-decimals"
                  type="number"
                  min={0}
                  max={18}
                  value={decimals}
                  onChange={(e) => setDecimals(Number(e.target.value))}
                />
              </div>
              <div className="pact-sm-ref__field">
                <label htmlFor="sm-asset">Asset code</label>
                <input
                  id="sm-asset"
                  type="text"
                  value={assetCode}
                  onChange={(e) => setAssetCode(e.target.value)}
                />
              </div>
              <div className="pact-sm-ref__field">
                <label htmlFor="sm-status">Payment state</label>
                <select
                  id="sm-status"
                  value={playgroundStatus}
                  onChange={(e) => setPlaygroundStatus(e.target.value)}
                >
                  <option value="reserved">reserved (funded)</option>
                  <option value="released">released</option>
                  <option value="refunded">refunded</option>
                  <option value="pending">pending</option>
                  <option value="awaiting_funding">awaiting_funding</option>
                  <option value="funding_pending">funding_pending</option>
                  <option value="draft">draft</option>
                  <option value="cancelled">cancelled</option>
                  <option value="disputed">disputed</option>
                </select>
              </div>
              <div className="pact-sm-ref__field">
                <label htmlFor="sm-direction">Direction cue</label>
                <select
                  id="sm-direction"
                  value={direction}
                  onChange={(e) => setDirection(e.target.value as MoneyDirection)}
                >
                  <option value="neutral">neutral (unsigned)</option>
                  <option value="credit">credit (+ Received)</option>
                  <option value="debit">debit (− Sent)</option>
                </select>
              </div>
            </div>

            <div className="pact-sm-ref__preview" data-testid="playground-output">
              <StatusBadge status={playgroundStatus} verbose />
              <MoneyAmount
                amount={rawBaseUnits}
                decimals={decimals}
                assetCode={assetCode}
                direction={direction}
                semantic={playgroundSemantic}
                showSemanticTag
                size="lg"
              />
            </div>

            <p className="pact-sm-ref__meta" data-testid="playground-diagnostics">
              {playgroundEvaluation.ok ? (
                <>
                  Exact decimal: <span className="pact-sm-ref__code">{playgroundEvaluation.parts.exactDecimal}</span>{' '}
                  · Base units: <span className="pact-sm-ref__code">{playgroundEvaluation.parts.baseUnits}</span>
                </>
              ) : (
                <>
                  Rejected (<span className="pact-sm-ref__code">{playgroundEvaluation.code}</span>):{' '}
                  {playgroundEvaluation.message}
                </>
              )}
            </p>
          </section>

          {/* 5. Legacy Commitment Status Separation */}
          <section className="pact-sm-ref__legacy-box" aria-label="Legacy commitment status badges">
            <div className="pact-sm-ref__card-head">
              <h2 className="section-title" style={{ fontSize: '15px', margin: 0 }}>
                5. Legacy Commitment Statuses (Kept Separate from Verified Payment States)
              </h2>
              <span className="pact-sm-ref__code">source: legacy-commitment</span>
            </div>
            <p className="pact-sm-ref__meta">
              Legacy registry statuses use distinct icons instead of color-only dots, and remain
              separate from PACT-015 payment states so a legacy <strong>Fulfilled</strong>{' '}
              attestation is never misrepresented as a verified <strong>Released</strong> escrow
              payout.
            </p>
            <div className="pact-sm-ref__controls" data-testid="legacy-badges-row">
              {LEGACY_COMMITMENT_STATUSES.map((legacyStatus) => (
                <LegacyStatusBadge key={legacyStatus} status={legacyStatus} />
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
};

export default StatusAndMoneyReference;
