/**
 * Shared status presentation vocabulary for Pactum Payment Pacts (PACT-022 / Issue #364).
 *
 * Built directly on `@pactum/domain` (PACT-015) payment lifecycle states while
 * keeping legacy `CommitmentStatus` strictly separated so legacy attestations
 * are never confused with verified escrowed/released payments.
 *
 * Accessibility invariant:
 * Every state is identified by:
 * 1. Explicit text label (never empty or color-only)
 * 2. Distinct semantic icon identifier (Lock, CheckCircle, RotateCcw, Clock, etc.)
 * 3. Distinct border pattern (`solid`, `dashed`, `dotted`, `double`) + high-contrast tokens
 */
import {
  LEGACY_COMMITMENT_STATUSES,
  PACT_PAYMENT_LIFECYCLE_VERSION,
  PACT_PAYMENT_STATES,
  isLegacyCommitmentStatus,
  isPactPaymentState,
  type LegacyCommitmentStatus,
  type PactPaymentState,
} from '@pactum/domain';

export { PACT_PAYMENT_LIFECYCLE_VERSION, PACT_PAYMENT_STATES, LEGACY_COMMITMENT_STATUSES };

/** Core visual payment badge categories required across Payment Pacts surfaces. */
export const CORE_PAYMENT_BADGE_CATEGORIES = [
  'reserved',
  'released',
  'refunded',
  'pending',
] as const;

export type CorePaymentBadgeCategory = (typeof CORE_PAYMENT_BADGE_CATEGORIES)[number];

export type PaymentBadgeCategory =
  | CorePaymentBadgeCategory
  | 'draft'
  | 'cancelled'
  | 'disputed'
  | 'unknown';

export type PaymentBadgeInput =
  | PactPaymentState
  | CorePaymentBadgeCategory
  | 'disputed'
  | null
  | undefined;

export type StatusIconName =
  | 'lock'
  | 'check-circle'
  | 'rotate-ccw'
  | 'clock'
  | 'file-dashed'
  | 'ban'
  | 'shield-alert'
  | 'help-circle'
  | 'check'
  | 'clock-alert'
  | 'alert-octagon';

export type StatusBorderStyle = 'solid' | 'dashed' | 'dotted' | 'double';

export interface PaymentStatusBadgeMeta {
  /** Normalized visual category (`reserved`, `released`, `refunded`, `pending`, etc.). */
  readonly category: PaymentBadgeCategory;
  /** Original PACT-015 or alias state passed in (or `'unknown'`). */
  readonly rawState: string;
  /** Concise primary badge text. */
  readonly label: string;
  /** Expanded status phrase for detail panels and tooltips. */
  readonly detailLabel: string;
  /** Plain-language explanation of what this state means for funds. */
  readonly description: string;
  /** Distinct semantic icon name (never a plain colored dot). */
  readonly icon: StatusIconName;
  /** Visual border pattern reinforcing meaning without color. */
  readonly borderStyle: StatusBorderStyle;
  /** Whether funds are in a terminal state (no further payment transition). */
  readonly isTerminal: boolean;
  /** Full accessible label combining state and fund meaning. */
  readonly ariaLabel: string;
  /** Contract version reference from `@pactum/domain` (PACT-015). */
  readonly contractVersion: typeof PACT_PAYMENT_LIFECYCLE_VERSION;
}

export interface LegacyStatusBadgeMeta {
  readonly status: LegacyCommitmentStatus | 'Unknown';
  readonly label: string;
  readonly description: string;
  readonly icon: StatusIconName;
  readonly tone: 'pending' | 'fulfilled' | 'late' | 'breached' | 'disputed' | 'unknown';
  readonly borderStyle: StatusBorderStyle;
  readonly isLegacy: true;
  readonly ariaLabel: string;
}

const PAYMENT_BADGE_MAP: Readonly<Record<string, Omit<PaymentStatusBadgeMeta, 'rawState' | 'contractVersion'>>> =
  Object.freeze({
    reserved: {
      category: 'reserved',
      label: 'Reserved',
      detailLabel: 'Reserved in escrow',
      description: 'Funds are locked in escrow until delivery is approved or refunded.',
      icon: 'lock',
      borderStyle: 'solid',
      isTerminal: false,
      ariaLabel: 'Payment status: Reserved — funds are locked in escrow',
    },
    funded: {
      category: 'reserved',
      label: 'Reserved',
      detailLabel: 'Reserved in escrow (funded)',
      description: 'Funds are locked in escrow until delivery is approved or refunded.',
      icon: 'lock',
      borderStyle: 'solid',
      isTerminal: false,
      ariaLabel: 'Payment status: Reserved — funds are locked in escrow',
    },
    released: {
      category: 'released',
      label: 'Released',
      detailLabel: 'Released to seller',
      description: 'Escrowed funds were released to the seller and settled.',
      icon: 'check-circle',
      borderStyle: 'solid',
      isTerminal: true,
      ariaLabel: 'Payment status: Released — escrowed funds paid out to seller',
    },
    refunded: {
      category: 'refunded',
      label: 'Refunded',
      detailLabel: 'Refunded to buyer',
      description: 'Escrowed funds were returned to the buyer. Not counted as a completed payout.',
      icon: 'rotate-ccw',
      borderStyle: 'dashed',
      isTerminal: true,
      ariaLabel: 'Payment status: Refunded — escrowed funds returned to buyer',
    },
    pending: {
      category: 'pending',
      label: 'Pending',
      detailLabel: 'Pending settlement',
      description: 'Funding or confirmation is in progress; funds are not yet finalized.',
      icon: 'clock',
      borderStyle: 'dotted',
      isTerminal: false,
      ariaLabel: 'Payment status: Pending — funds not yet finalized',
    },
    awaiting_funding: {
      category: 'pending',
      label: 'Pending funding',
      detailLabel: 'Pending — awaiting buyer funding',
      description: 'Terms are accepted, but escrow has not been funded yet.',
      icon: 'clock',
      borderStyle: 'dotted',
      isTerminal: false,
      ariaLabel: 'Payment status: Pending funding — awaiting buyer deposit into escrow',
    },
    funding_pending: {
      category: 'pending',
      label: 'Pending confirmation',
      detailLabel: 'Pending — funding transaction confirming',
      description: 'The funding transaction has been submitted and is awaiting on-chain confirmation.',
      icon: 'clock',
      borderStyle: 'dotted',
      isTerminal: false,
      ariaLabel: 'Payment status: Pending confirmation — funding transaction in flight',
    },
    draft: {
      category: 'draft',
      label: 'Draft',
      detailLabel: 'Draft — not bound to escrow',
      description: 'Agreement terms are still being prepared; no escrow binding exists yet.',
      icon: 'file-dashed',
      borderStyle: 'dashed',
      isTerminal: false,
      ariaLabel: 'Payment status: Draft — no escrow binding yet',
    },
    cancelled: {
      category: 'cancelled',
      label: 'Cancelled',
      detailLabel: 'Cancelled — neutral closure',
      description: 'The pact was cancelled without a payout or breach.',
      icon: 'ban',
      borderStyle: 'solid',
      isTerminal: true,
      ariaLabel: 'Payment status: Cancelled — closed without payout',
    },
    disputed: {
      category: 'disputed',
      label: 'Disputed',
      detailLabel: 'Disputed — funds frozen',
      description: 'Escrowed funds are frozen until the designated resolver allocates the outcome.',
      icon: 'shield-alert',
      borderStyle: 'double',
      isTerminal: false,
      ariaLabel: 'Payment status: Disputed — escrowed funds frozen for resolution',
    },
  });

const UNKNOWN_PAYMENT_META: Omit<PaymentStatusBadgeMeta, 'rawState' | 'contractVersion'> =
  Object.freeze({
    category: 'unknown',
    label: 'Unknown status',
    detailLabel: 'Status unavailable',
    description: 'No authoritative payment status was provided. Refresh before taking action.',
    icon: 'help-circle',
    borderStyle: 'dotted',
    isTerminal: false,
    ariaLabel: 'Payment status: Unknown — authoritative state unavailable',
  });

/**
 * Resolves any PACT-015 `PactPaymentState`, core visual alias (`reserved`,
 * `released`, `refunded`, `pending`), `disputed`, or unknown/null input into
 * deterministic text, icon, border pattern, and accessibility metadata.
 *
 * Fails closed to `unknown` rather than guessing `pending` or `released`.
 */
export function resolvePaymentBadgeMeta(state: PaymentBadgeInput | string): PaymentStatusBadgeMeta {
  if (typeof state === 'string') {
    const normalized = state.trim().toLowerCase();
    const match = PAYMENT_BADGE_MAP[normalized];
    if (match) {
      return {
        ...match,
        rawState: normalized,
        contractVersion: PACT_PAYMENT_LIFECYCLE_VERSION,
      };
    }
  }

  return {
    ...UNKNOWN_PAYMENT_META,
    rawState: typeof state === 'string' && state.trim().length > 0 ? state.trim() : 'unknown',
    contractVersion: PACT_PAYMENT_LIFECYCLE_VERSION,
  };
}

/**
 * Maps a Payment Pact mobile-flow status (PACT-007) onto the shared payment
 * badge vocabulary without collapsing distinct escrow outcomes.
 */
export function resolveMobileFlowPaymentState(
  flowStatus:
    | 'Created'
    | 'Accepted'
    | 'Funded'
    | 'Submitted'
    | 'Approved'
    | 'Refunded'
    | 'Disputed'
    | 'Expired'
    | 'Rejected',
): { readonly paymentState: PaymentBadgeInput; readonly labelOverride?: string } {
  switch (flowStatus) {
    case 'Created':
      return { paymentState: 'draft', labelOverride: 'Pending acceptance' };
    case 'Accepted':
      return { paymentState: 'awaiting_funding', labelOverride: 'Pending funding' };
    case 'Funded':
      return { paymentState: 'reserved', labelOverride: 'Reserved' };
    case 'Submitted':
      return { paymentState: 'reserved', labelOverride: 'Reserved — review pending' };
    case 'Approved':
      return { paymentState: 'released', labelOverride: 'Released' };
    case 'Refunded':
      return { paymentState: 'refunded', labelOverride: 'Refunded' };
    case 'Disputed':
      return { paymentState: 'disputed', labelOverride: 'Disputed' };
    case 'Rejected':
      return { paymentState: 'cancelled', labelOverride: 'Rejected' };
    case 'Expired':
      return { paymentState: 'cancelled', labelOverride: 'Expired' };
  }
}

const LEGACY_STATUS_MAP: Readonly<Record<LegacyCommitmentStatus, LegacyStatusBadgeMeta>> =
  Object.freeze({
    Pending: {
      status: 'Pending',
      label: 'Pending',
      description: 'Legacy commitment attestation is still pending.',
      icon: 'clock',
      tone: 'pending',
      borderStyle: 'dotted',
      isLegacy: true,
      ariaLabel: 'Legacy commitment status: Pending',
    },
    Fulfilled: {
      status: 'Fulfilled',
      label: 'Fulfilled',
      description: 'Legacy commitment attested as fulfilled (separate from verified payment release).',
      icon: 'check',
      tone: 'fulfilled',
      borderStyle: 'solid',
      isLegacy: true,
      ariaLabel: 'Legacy commitment status: Fulfilled',
    },
    Late: {
      status: 'Late',
      label: 'Late',
      description: 'Legacy commitment completed after the due date.',
      icon: 'clock-alert',
      tone: 'late',
      borderStyle: 'dashed',
      isLegacy: true,
      ariaLabel: 'Legacy commitment status: Late',
    },
    Breached: {
      status: 'Breached',
      label: 'Breached',
      description: 'Legacy commitment attested as breached.',
      icon: 'alert-octagon',
      tone: 'breached',
      borderStyle: 'double',
      isLegacy: true,
      ariaLabel: 'Legacy commitment status: Breached',
    },
    Disputed: {
      status: 'Disputed',
      label: 'Disputed',
      description: 'Legacy commitment is currently disputed.',
      icon: 'shield-alert',
      tone: 'disputed',
      borderStyle: 'double',
      isLegacy: true,
      ariaLabel: 'Legacy commitment status: Disputed',
    },
  });

/**
 * Resolves a legacy registry `CommitmentStatus` into non-color-only text + icon
 * metadata while keeping it explicitly separate from PACT-015 payment states.
 */
export function resolveLegacyStatusBadgeMeta(status: unknown): LegacyStatusBadgeMeta {
  if (isLegacyCommitmentStatus(status)) {
    return LEGACY_STATUS_MAP[status];
  }
  if (typeof status === 'string') {
    const trimmed = status.trim();
    const matched = LEGACY_COMMITMENT_STATUSES.find(
      (candidate) => candidate.toLowerCase() === trimmed.toLowerCase(),
    );
    if (matched) {
      return LEGACY_STATUS_MAP[matched];
    }
  }
  return {
    status: 'Unknown',
    label: 'Unknown',
    description: 'Unrecognized legacy commitment status.',
    icon: 'help-circle',
    tone: 'unknown',
    borderStyle: 'dotted',
    isLegacy: true,
    ariaLabel: 'Legacy commitment status: Unknown',
  };
}

/** Re-export `@pactum/domain` payment state guard for convenience. */
export { isPactPaymentState };
