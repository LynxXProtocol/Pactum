/**
 * Shared precision-safe money display component (PACT-022 / Issue #364).
 *
 * Uses `formatMoneySafe` (built on `@pactum/domain` PACT-013) so amounts are
 * rendered with exact decimal precision, tabular numerals, narrow-screen
 * wrapping safety, explicit loading/empty/invalid states, and non-color-only
 * direction/semantic labels.
 */
import React from 'react';
import type { BaseUnits } from '@pactum/domain';
import {
  formatMoneySafe,
  type FormatMoneyOptions,
} from '../lib/moneyFormat';
import './StatusAndMoney.css';

export interface MoneyAmountProps extends FormatMoneyOptions {
  /** Base-unit decimal string / `bigint` / safe integer (or decimal string when `inputUnit="decimal"`). */
  readonly amount: BaseUnits | bigint | number | null | undefined;
  /** Displays an explicit loading indicator (`aria-busy="true"`). */
  readonly loading?: boolean;
  /** Accessible label for empty (`null` / `undefined` / `""`) amounts. */
  readonly emptyLabel?: string;
  /** Renders an explicit text cue (e.g. `"Reserved in escrow"`, `"Released"`, `"Received"`) beside the figure. */
  readonly showSemanticTag?: boolean;
  /** Shows full ungrouped decimal and raw base units in the hover `title` attribute. */
  readonly showExactTooltip?: boolean;
  /** Visual size scale. */
  readonly size?: 'sm' | 'md' | 'lg';
  readonly className?: string;
  readonly id?: string;
  readonly testId?: string;
}

function WarningIcon() {
  return (
    <svg
      className="pact-money__icon"
      width={14}
      height={14}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      data-icon-shape="alert-triangle"
    >
      <path d="M8 2 14.2 13H1.8L8 2z" />
      <path d="M8 6.25v3" />
      <circle cx="8" cy="11.2" r="0.5" fill="currentColor" stroke="none" />
    </svg>
  );
}

export const MoneyAmount: React.FC<MoneyAmountProps> = ({
  amount,
  assetCode,
  decimals,
  supportedDecimals,
  inputUnit,
  minFractionDigits,
  preserveAllTrailingZeros,
  trimTrailingZeros,
  groupThousands,
  thousandsSeparator,
  direction,
  semantic,
  maxBaseUnits,
  loading = false,
  emptyLabel = 'No amount available',
  showSemanticTag = false,
  showExactTooltip = true,
  size = 'md',
  className = '',
  id,
  testId,
}) => {
  if (loading) {
    return (
      <span
        id={id}
        data-testid={testId}
        className={`pact-money pact-money--loading pact-money--${size} ${className}`.trim()}
        aria-busy="true"
        aria-label="Loading amount"
        data-money-state="loading"
      >
        <span className="pact-money__skeleton" aria-hidden="true" />
        <span className="sr-only">Loading amount</span>
      </span>
    );
  }

  if (amount === null || amount === undefined || (typeof amount === 'string' && amount.length === 0)) {
    return (
      <span
        id={id}
        data-testid={testId}
        className={`pact-money pact-money--empty pact-money--${size} ${className}`.trim()}
        aria-label={emptyLabel}
        data-money-state="empty"
      >
        <span aria-hidden="true">—</span>
        <span className="sr-only">{emptyLabel}</span>
      </span>
    );
  }

  const result = formatMoneySafe(amount, {
    assetCode,
    decimals,
    supportedDecimals,
    inputUnit,
    minFractionDigits,
    preserveAllTrailingZeros,
    trimTrailingZeros,
    groupThousands,
    thousandsSeparator,
    direction,
    semantic,
    maxBaseUnits,
  });

  if (!result.ok) {
    return (
      <span
        id={id}
        data-testid={testId}
        role="alert"
        className={`pact-money pact-money--invalid pact-money--${size} ${className}`.trim()}
        title={`${result.code}: ${result.message}`}
        data-money-state="invalid"
        data-error-code={result.code}
      >
        <WarningIcon />
        <span className="pact-money__invalid-text">{result.fallback}</span>
      </span>
    );
  }

  const { parts } = result;
  const exactTitle = showExactTooltip
    ? `${parts.exactDecimal}${parts.assetCode ? ` ${parts.assetCode}` : ''} (${parts.baseUnits} base units, ${parts.decimals} decimals)`
    : undefined;

  return (
    <span
      id={id}
      data-testid={testId}
      className={`pact-money pact-money--${parts.semantic} pact-money--${size} ${className}`.trim()}
      aria-label={parts.ariaLabel}
      title={exactTitle}
      data-money-state="valid"
      data-money-semantic={parts.semantic}
      data-base-units={parts.baseUnits}
      data-exact-decimal={parts.exactDecimal}
      data-asset-code={parts.assetCode}
      data-decimals={String(parts.decimals)}
    >
      <span className="pact-money__value">
        {parts.sign && (
          <span className="pact-money__sign" aria-hidden="true">
            {parts.sign}
          </span>
        )}
        <span className="pact-money__whole">{parts.whole}</span>
        {parts.fraction.length > 0 && (
          <span className="pact-money__fraction">.{parts.fraction}</span>
        )}
        {parts.assetCode.length > 0 && (
          <span className="pact-money__asset"> {parts.assetCode}</span>
        )}
      </span>
      {showSemanticTag && parts.semanticLabel && (
        <span className="pact-money__semantic-tag">{parts.semanticLabel}</span>
      )}
    </span>
  );
};

export default MoneyAmount;
