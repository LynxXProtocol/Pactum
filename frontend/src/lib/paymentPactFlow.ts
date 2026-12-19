/**
 * Payment Pacts — buyer and seller mobile flow reference model.
 *
 * This module is the agreed UI-side interface for issue #391 ("Design the buyer
 * and seller mobile flows"). It does NOT own the payment-pact contract
 * (PACT-001) or the indexer/API (PACT-002). Deterministic fixtures stand in for
 * both until those prerequisites land. See docs/design/payment-pacts-mobile-flows.md.
 *
 * Design rules encoded here:
 *  - Every action has explicit success and failure handling.
 *  - Every failure carries a stable machine code that is safe to log.
 *  - Diagnostics never include private terms, amounts or wallet addresses.
 *  - No secret material is accepted, stored or emitted.
 */

export type PactRole = 'buyer' | 'seller';

export type PactStatus =
  | 'Created'
  | 'Accepted'
  | 'Funded'
  | 'Submitted'
  | 'Approved'
  | 'Refunded'
  | 'Disputed'
  | 'Expired'
  | 'Rejected';

export type PactAction =
  | 'create'
  | 'accept'
  | 'reject'
  | 'fund'
  | 'submit'
  | 'approve'
  | 'refund'
  | 'dispute';

/** UI states required by the issue. `ready` is the default, unblocked state. */
export type FlowScenario = 'ready' | 'pending' | 'expired' | 'rejected' | 'unavailable' | 'keyboard';

export const FLOW_SCENARIOS: readonly { id: FlowScenario; label: string; description: string }[] = [
  {
    id: 'ready',
    label: 'Ready',
    description: 'Fixture is inside every deadline and the service is reachable.',
  },
  {
    id: 'pending',
    label: 'Pending',
    description: 'A transaction was sent and is waiting for confirmation. Actions are locked.',
  },
  {
    id: 'expired',
    label: 'Expired',
    description: 'A deadline has passed. Blocked actions explain the deadline and the next step.',
  },
  {
    id: 'rejected',
    label: 'Rejected',
    description: 'The wallet or network rejected the last action. No funds moved.',
  },
  {
    id: 'unavailable',
    label: 'Unavailable',
    description: 'The Payment Pacts service cannot be reached. Retry is safe and idempotent.',
  },
  {
    id: 'keyboard',
    label: 'Keyboard',
    description: 'A form field is focused and the on-screen keyboard is open. Actions stay visible.',
  },
];

export type ScreenId =
  | 'buyer-create'
  | 'buyer-wait-accept'
  | 'buyer-fund'
  | 'buyer-wait-submit'
  | 'buyer-approve'
  | 'buyer-refund'
  | 'buyer-dispute'
  | 'buyer-approved'
  | 'buyer-refunded'
  | 'buyer-disputed'
  | 'seller-accept'
  | 'seller-rejected'
  | 'seller-wait-fund'
  | 'seller-submit'
  | 'seller-wait-approve'
  | 'seller-dispute'
  | 'seller-disputed';

export type FailureCode =
  | 'WALLET_REQUIRED'
  | 'NETWORK_UNAVAILABLE'
  | 'ACTION_PENDING'
  | 'REQUEST_REJECTED'
  | 'WRONG_ROLE'
  | 'INVALID_STATE'
  | 'EXPIRED'
  | 'INVALID_INPUT'
  | 'DISPUTE_WINDOW_CLOSED'
  | 'REFUND_NOT_ELIGIBLE';

export type FixtureId =
  | 'created'
  | 'accepted'
  | 'funded'
  | 'overdue'
  | 'submitted'
  | 'approved'
  | 'refunded'
  | 'rejected'
  | 'disputed';

export interface Pact {
  id: string;
  title: string;
  /** Public summary only. Full private terms stay off-chain with the parties. */
  termsSummary: string;
  amount: string;
  asset: 'XLM';
  buyer: string;
  seller: string;
  status: PactStatus;
  createdAt: number;
  acceptBy: number;
  fundBy: number;
  deliverBy: number;
  disputeWindowSeconds: number;
  updatedAt: number;
  submittedAt?: number;
  submissionNote?: string;
  evidenceRef?: string;
  rejectionReason?: string;
  disputeReason?: string;
  disputeOpenedBy?: PactRole;
}

export interface PactPayload {
  title?: string;
  termsSummary?: string;
  amount?: string;
  seller?: string;
  deliverBy?: number;
  note?: string;
  evidenceRef?: string;
  reason?: string;
}

export interface PactActionRequest {
  pact: Pact | null;
  action: PactAction;
  role: PactRole;
  payload?: PactPayload;
  now: number;
  walletConnected: boolean;
  networkAvailable: boolean;
  pending?: boolean;
  forceRejected?: boolean;
}

export interface PactActionResult {
  ok: boolean;
  code: 'OK' | FailureCode;
  message: string;
  pact: Pact | null;
  nextScreen: ScreenId | null;
}

export interface ActionGate {
  allowed: boolean;
  code?: FailureCode;
  message: string;
}

export interface FlowScreen {
  id: ScreenId;
  role: PactRole;
  /** Short label used in the screen navigator. */
  label: string;
  title: string;
  summary: string;
  action?: PactAction;
  fixture: FixtureId;
  /** Screen reached after the primary action succeeds. */
  next?: ScreenId;
  /** Linked screens a contributor can jump to from this screen. */
  links: ScreenId[];
  hasForm: boolean;
}

export const HOUR_SECONDS = 3600;
export const DAY_SECONDS = 86400;
export const DISPUTE_WINDOW_SECONDS = 7 * DAY_SECONDS;

/** Fixed clock so fixtures and screenshots never depend on wall time. */
export const FIXTURE_NOW = Date.UTC(2026, 11, 16, 12, 0, 0) / 1000;

/** Synthetic public test addresses. Never real accounts. */
export const FIXTURE_BUYER = 'GBUYER7FIXTURE2345678901234567890123456789012345678901';
export const FIXTURE_SELLER = 'GSELLER7FIXTURE234567890123456789012345678901234567890';
export const FIXTURE_BUYER_2 = 'GBUYER2FIXTURE2345678901234567890123456789012345678901';

function basePact(overrides: Partial<Pact>): Pact {
  const createdAt = FIXTURE_NOW - 2 * HOUR_SECONDS;
  return {
    id: 'PACT-0001',
    title: 'Logo design sprint',
    termsSummary: 'Two logo concepts, one revision round, final files on delivery.',
    amount: '125.00',
    asset: 'XLM',
    buyer: FIXTURE_BUYER,
    seller: FIXTURE_SELLER,
    status: 'Created',
    createdAt,
    acceptBy: FIXTURE_NOW + 22 * HOUR_SECONDS,
    fundBy: FIXTURE_NOW + 2 * DAY_SECONDS,
    deliverBy: FIXTURE_NOW + 5 * DAY_SECONDS,
    disputeWindowSeconds: DISPUTE_WINDOW_SECONDS,
    updatedAt: createdAt,
    ...overrides,
  };
}

/**
 * Deterministic fixtures used until PACT-001/PACT-002 provide live reads.
 * All names, amounts and addresses are public test data.
 */
export const FIXTURE_PACTS: Readonly<Record<FixtureId, Pact>> = Object.freeze({
  created: basePact({}),
  accepted: basePact({
    status: 'Accepted',
    updatedAt: FIXTURE_NOW - HOUR_SECONDS,
  }),
  funded: basePact({
    status: 'Funded',
    updatedAt: FIXTURE_NOW - 30 * 60,
  }),
  overdue: basePact({
    status: 'Funded',
    createdAt: FIXTURE_NOW - 7 * DAY_SECONDS,
    acceptBy: FIXTURE_NOW - 6 * DAY_SECONDS,
    fundBy: FIXTURE_NOW - 5 * DAY_SECONDS,
    deliverBy: FIXTURE_NOW - 6 * HOUR_SECONDS,
    updatedAt: FIXTURE_NOW - 5 * DAY_SECONDS,
  }),
  submitted: basePact({
    status: 'Submitted',
    updatedAt: FIXTURE_NOW - 2 * HOUR_SECONDS,
    submittedAt: FIXTURE_NOW - 2 * HOUR_SECONDS,
    submissionNote: 'Final logo pack delivered with light and dark variants.',
    evidenceRef: 'fixture://delivery/logo-pack-v1',
  }),
  approved: basePact({
    status: 'Approved',
    updatedAt: FIXTURE_NOW - HOUR_SECONDS,
    submittedAt: FIXTURE_NOW - 2 * HOUR_SECONDS,
    submissionNote: 'Final logo pack delivered with light and dark variants.',
    evidenceRef: 'fixture://delivery/logo-pack-v1',
  }),
  refunded: basePact({
    status: 'Refunded',
    updatedAt: FIXTURE_NOW - HOUR_SECONDS,
    createdAt: FIXTURE_NOW - 7 * DAY_SECONDS,
    acceptBy: FIXTURE_NOW - 6 * DAY_SECONDS,
    fundBy: FIXTURE_NOW - 5 * DAY_SECONDS,
    deliverBy: FIXTURE_NOW - HOUR_SECONDS,
  }),
  rejected: basePact({
    status: 'Rejected',
    updatedAt: FIXTURE_NOW - HOUR_SECONDS,
    rejectionReason: 'Seller cannot start this week.',
  }),
  disputed: basePact({
    status: 'Disputed',
    updatedAt: FIXTURE_NOW - HOUR_SECONDS,
    submittedAt: FIXTURE_NOW - 2 * HOUR_SECONDS,
    submissionNote: 'Final logo pack delivered with light and dark variants.',
    evidenceRef: 'fixture://delivery/logo-pack-v1',
    disputeReason: 'Delivered files were missing the dark variant.',
    disputeOpenedBy: 'buyer',
  }),
});

export const FLOW_SCREENS: Readonly<Record<ScreenId, FlowScreen>> = Object.freeze({
  'buyer-create': {
    id: 'buyer-create',
    role: 'buyer',
    label: 'Create',
    title: 'Create a payment pact',
    summary: 'Buyer sets the deliverable, amount and deadline, then shares the offer.',
    action: 'create',
    fixture: 'created',
    next: 'buyer-wait-accept',
    links: ['buyer-wait-accept', 'seller-accept'],
    hasForm: true,
  },
  'buyer-wait-accept': {
    id: 'buyer-wait-accept',
    role: 'buyer',
    label: 'Wait for accept',
    title: 'Waiting for the seller',
    summary: 'Offer is live. Buyer can follow the seller accept screen or start over if it expires.',
    fixture: 'created',
    links: ['seller-accept', 'buyer-create'],
    hasForm: false,
  },
  'buyer-fund': {
    id: 'buyer-fund',
    role: 'buyer',
    label: 'Fund',
    title: 'Fund the pact',
    summary: 'Buyer moves the agreed amount into the pact escrow after the seller accepts.',
    action: 'fund',
    fixture: 'accepted',
    next: 'buyer-wait-submit',
    links: ['seller-wait-fund', 'buyer-dispute', 'seller-submit'],
    hasForm: false,
  },
  'buyer-wait-submit': {
    id: 'buyer-wait-submit',
    role: 'buyer',
    label: 'Wait for submit',
    title: 'Waiting for delivery',
    summary: 'Funds are held. Buyer waits for the seller, or refunds if the deadline passes.',
    fixture: 'funded',
    links: ['seller-submit', 'buyer-refund', 'buyer-dispute'],
    hasForm: false,
  },
  'buyer-approve': {
    id: 'buyer-approve',
    role: 'buyer',
    label: 'Approve',
    title: 'Review and approve',
    summary: 'Buyer checks the submitted work, then releases the escrowed payment.',
    action: 'approve',
    fixture: 'submitted',
    next: 'buyer-approved',
    links: ['seller-wait-approve', 'buyer-refund', 'buyer-dispute'],
    hasForm: false,
  },
  'buyer-refund': {
    id: 'buyer-refund',
    role: 'buyer',
    label: 'Refund',
    title: 'Refund the escrow',
    summary: 'Buyer reclaims the escrowed amount when the delivery deadline has passed.',
    action: 'refund',
    fixture: 'funded',
    next: 'buyer-refunded',
    links: ['buyer-wait-submit', 'buyer-dispute'],
    hasForm: true,
  },
  'buyer-dispute': {
    id: 'buyer-dispute',
    role: 'buyer',
    label: 'Dispute',
    title: 'Open a dispute',
    summary: 'Buyer contests the delivery inside the dispute window and names the reason.',
    action: 'dispute',
    fixture: 'submitted',
    next: 'buyer-disputed',
    links: ['seller-dispute', 'buyer-approve'],
    hasForm: true,
  },
  'buyer-approved': {
    id: 'buyer-approved',
    role: 'buyer',
    label: 'Approved',
    title: 'Payment released',
    summary: 'Buyer approved the delivery. The seller was paid and the pact is closed.',
    fixture: 'approved',
    links: ['buyer-create', 'seller-wait-approve'],
    hasForm: false,
  },
  'buyer-refunded': {
    id: 'buyer-refunded',
    role: 'buyer',
    label: 'Refunded',
    title: 'Escrow refunded',
    summary: 'The escrowed amount returned to the buyer and the pact is closed.',
    fixture: 'refunded',
    links: ['buyer-create', 'buyer-wait-submit'],
    hasForm: false,
  },
  'buyer-disputed': {
    id: 'buyer-disputed',
    role: 'buyer',
    label: 'Disputed',
    title: 'Dispute opened',
    summary: 'Buyer opened a dispute. Escrow stays locked until an arbitrator resolves it.',
    fixture: 'disputed',
    links: ['buyer-dispute', 'seller-dispute'],
    hasForm: false,
  },
  'seller-accept': {
    id: 'seller-accept',
    role: 'seller',
    label: 'Accept',
    title: 'Review the offer',
    summary: 'Seller accepts or declines the offer before the acceptance deadline.',
    action: 'accept',
    fixture: 'created',
    next: 'seller-wait-fund',
    links: ['buyer-wait-accept', 'buyer-fund', 'seller-rejected'],
    hasForm: false,
  },
  'seller-rejected': {
    id: 'seller-rejected',
    role: 'seller',
    label: 'Rejected',
    title: 'Offer declined',
    summary: 'Seller declined the offer. No funds moved and the buyer can create a new pact.',
    fixture: 'rejected',
    links: ['seller-accept', 'buyer-wait-accept'],
    hasForm: false,
  },
  'seller-wait-fund': {
    id: 'seller-wait-fund',
    role: 'seller',
    label: 'Wait for fund',
    title: 'Waiting for funding',
    summary: 'Seller accepted. Work starts only after the buyer funds the escrow.',
    fixture: 'accepted',
    links: ['buyer-fund', 'seller-submit'],
    hasForm: false,
  },
  'seller-submit': {
    id: 'seller-submit',
    role: 'seller',
    label: 'Submit',
    title: 'Submit the delivery',
    summary: 'Seller adds a short delivery note and public evidence reference before the deadline.',
    action: 'submit',
    fixture: 'funded',
    next: 'seller-wait-approve',
    links: ['buyer-approve', 'seller-dispute', 'seller-wait-fund'],
    hasForm: true,
  },
  'seller-wait-approve': {
    id: 'seller-wait-approve',
    role: 'seller',
    label: 'Wait for approve',
    title: 'Waiting for approval',
    summary: 'Delivery is submitted. Seller waits for the buyer to approve or dispute.',
    fixture: 'submitted',
    links: ['buyer-approve', 'seller-dispute'],
    hasForm: false,
  },
  'seller-dispute': {
    id: 'seller-dispute',
    role: 'seller',
    label: 'Dispute',
    title: 'Open a dispute',
    summary: 'Seller contests a refund request or non-approval inside the dispute window.',
    action: 'dispute',
    fixture: 'submitted',
    next: 'seller-disputed',
    links: ['buyer-dispute', 'buyer-approve'],
    hasForm: true,
  },
  'seller-disputed': {
    id: 'seller-disputed',
    role: 'seller',
    label: 'Disputed',
    title: 'Dispute opened',
    summary: 'Seller opened a dispute. Escrow stays locked until an arbitrator resolves it.',
    fixture: 'disputed',
    links: ['seller-dispute', 'buyer-dispute'],
    hasForm: false,
  },
});

export const SCREEN_IDS_BY_ROLE: Readonly<Record<PactRole, readonly ScreenId[]>> = Object.freeze({
  buyer: [
    'buyer-create',
    'buyer-wait-accept',
    'buyer-fund',
    'buyer-wait-submit',
    'buyer-approve',
    'buyer-refund',
    'buyer-dispute',
    'buyer-approved',
    'buyer-refunded',
    'buyer-disputed',
  ],
  seller: [
    'seller-accept',
    'seller-wait-fund',
    'seller-submit',
    'seller-wait-approve',
    'seller-dispute',
    'seller-rejected',
    'seller-disputed',
  ],
});

const ROLE_FOR_ACTION: Readonly<Record<PactAction, readonly PactRole[]>> = Object.freeze({
  create: ['buyer'],
  accept: ['seller'],
  reject: ['seller'],
  fund: ['buyer'],
  submit: ['seller'],
  approve: ['buyer'],
  refund: ['buyer'],
  dispute: ['buyer', 'seller'],
});

const ACTION_LABELS: Readonly<Record<PactAction, string>> = Object.freeze({
  create: 'Create pact',
  accept: 'Accept offer',
  reject: 'Decline offer',
  fund: 'Fund escrow',
  submit: 'Submit delivery',
  approve: 'Approve and release',
  refund: 'Refund escrow',
  dispute: 'Open dispute',
});

const AMOUNT_PATTERN = /^\d+(\.\d{1,7})?$/;

export function shortenAddress(address: string): string {
  if (address.length <= 11) return address;
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function formatAmount(amount: string, asset: string): string {
  return `${amount} ${asset}`;
}

export function actionLabel(action: PactAction): string {
  return ACTION_LABELS[action];
}

/** True when the pact's current deadline or dispute window has elapsed. */
export function isExpired(pact: Pact, now: number): boolean {
  switch (pact.status) {
    case 'Created':
      return now > pact.acceptBy;
    case 'Accepted':
      return now > pact.fundBy;
    case 'Funded':
      return now > pact.deliverBy;
    case 'Submitted':
      return now > pact.deliverBy + pact.disputeWindowSeconds;
    default:
      return false;
  }
}

export function deadlineFor(pact: Pact): number | null {
  switch (pact.status) {
    case 'Created':
      return pact.acceptBy;
    case 'Accepted':
      return pact.fundBy;
    case 'Funded':
    case 'Submitted':
      return pact.deliverBy;
    default:
      return null;
  }
}

export function isDisputeWindowOpen(pact: Pact, now: number): boolean {
  if (pact.status === 'Submitted') {
    return now <= pact.deliverBy + pact.disputeWindowSeconds;
  }
  if (pact.status === 'Funded') {
    return now > pact.deliverBy;
  }
  return false;
}

/** Human-friendly progress steps for the mobile header. */
export const LIFECYCLE_STEPS = ['Created', 'Accepted', 'Funded', 'Submitted', 'Approved'] as const;

export function progressIndex(status: PactStatus): number {
  switch (status) {
    case 'Created':
      return 0;
    case 'Accepted':
      return 1;
    case 'Funded':
      return 2;
    case 'Submitted':
      return 3;
    case 'Approved':
      return 4;
    case 'Refunded':
    case 'Disputed':
      return 2;
    case 'Rejected':
    case 'Expired':
      return 0;
  }
}

export function nextScreenFor(action: PactAction, role: PactRole): ScreenId {
  switch (action) {
    case 'create':
      return 'buyer-wait-accept';
    case 'accept':
      return 'seller-wait-fund';
    case 'reject':
      return 'seller-rejected';
    case 'fund':
      return 'buyer-wait-submit';
    case 'submit':
      return 'seller-wait-approve';
    case 'approve':
      return 'buyer-approved';
    case 'refund':
      return 'buyer-refunded';
    case 'dispute':
      return role === 'seller' ? 'seller-disputed' : 'buyer-disputed';
  }
}

function fail(code: FailureCode, message: string, pact: Pact | null): PactActionResult {
  return { ok: false, code, message, pact, nextScreen: null };
}

function failGate(gate: ActionGate, pact: Pact | null): PactActionResult {
  return fail(gate.code ?? 'INVALID_STATE', gate.message, pact);
}

function isPositiveAmount(value: string): boolean {
  return AMOUNT_PATTERN.test(value.trim()) && Number.parseFloat(value) > 0;
}

function validatePayload(action: PactAction, payload: PactPayload | undefined, now: number): string | null {
  const data = payload ?? {};
  switch (action) {
    case 'create': {
      if (!data.title || data.title.trim().length < 3) return 'Enter a clear pact title.';
      if (!data.termsSummary || data.termsSummary.trim().length < 10) {
        return 'Describe what the seller must deliver.';
      }
      if (!data.amount || !isPositiveAmount(data.amount)) {
        return 'Enter an amount greater than zero (up to 7 decimals).';
      }
      if (!data.seller || data.seller.trim().length < 6) return 'Enter the seller wallet address.';
      if (!data.deliverBy || data.deliverBy <= now) return 'Pick a delivery deadline in the future.';
      return null;
    }
    case 'submit':
      if (!data.note || data.note.trim().length < 10) {
        return 'Add a short delivery note (at least 10 characters).';
      }
      return null;
    case 'dispute':
      if (!data.reason || data.reason.trim().length < 5) return 'Explain why this pact is disputed.';
      return null;
    case 'refund':
      if (data.reason !== undefined && data.reason.trim().length > 0 && data.reason.trim().length < 5) {
        return 'Add a short refund note or leave it empty.';
      }
      return null;
    default:
      return null;
  }
}

/**
 * Checks role, lifecycle, deadline and service gates for an action.
 * Payload validation runs only when the caller passes `validatePayload`.
 */
export function evaluateActionGate(
  request: Omit<PactActionRequest, 'payload'> & { payload?: PactPayload },
  validatePayloadFields = false,
): ActionGate {
  const { pact, action, role, payload, now, walletConnected, networkAvailable, pending, forceRejected } =
    request;
  const label = ACTION_LABELS[action];

  if (!walletConnected) {
    return {
      allowed: false,
      code: 'WALLET_REQUIRED',
      message: `Connect your wallet to ${label.toLowerCase()}.`,
    };
  }
  if (!networkAvailable) {
    return {
      allowed: false,
      code: 'NETWORK_UNAVAILABLE',
      message: 'Payment Pacts is unavailable. Nothing was sent. Retry when the connection returns.',
    };
  }
  if (pending) {
    return {
      allowed: false,
      code: 'ACTION_PENDING',
      message: 'A transaction is already pending confirmation. Wait for it to settle.',
    };
  }
  if (forceRejected) {
    return {
      allowed: false,
      code: 'REQUEST_REJECTED',
      message: 'The update was rejected. No funds moved. Check the details and try again.',
    };
  }
  if (!ROLE_FOR_ACTION[action].includes(role)) {
    return {
      allowed: false,
      code: 'WRONG_ROLE',
      message: `Only the ${ROLE_FOR_ACTION[action].join(' or ')} can ${label.toLowerCase()}.`,
    };
  }
  if (action === 'create') {
    if (pact !== null) {
      return { allowed: false, code: 'INVALID_STATE', message: 'A pact already exists for this flow.' };
    }
  } else {
    if (pact === null) {
      return { allowed: false, code: 'INVALID_STATE', message: 'This pact is not available.' };
    }
    if (pact.status === 'Expired') {
      return { allowed: false, code: 'EXPIRED', message: 'This pact expired and can no longer be changed.' };
    }
  }

  if (pact) {
    switch (action) {
      case 'accept':
      case 'reject':
        if (pact.status !== 'Created') {
          return { allowed: false, code: 'INVALID_STATE', message: 'This offer is no longer open.' };
        }
        if (now > pact.acceptBy) {
          return { allowed: false, code: 'EXPIRED', message: 'The acceptance deadline has passed.' };
        }
        break;
      case 'fund':
        if (pact.status !== 'Accepted') {
          return {
            allowed: false,
            code: 'INVALID_STATE',
            message: 'Escrow can be funded only after the seller accepts.',
          };
        }
        if (now > pact.fundBy) {
          return { allowed: false, code: 'EXPIRED', message: 'The funding deadline has passed.' };
        }
        break;
      case 'submit':
        if (pact.status !== 'Funded') {
          return {
            allowed: false,
            code: 'INVALID_STATE',
            message: 'Delivery can be submitted only after escrow is funded.',
          };
        }
        if (now > pact.deliverBy) {
          return { allowed: false, code: 'EXPIRED', message: 'The delivery deadline has passed.' };
        }
        break;
      case 'approve':
        if (pact.status !== 'Submitted') {
          return { allowed: false, code: 'INVALID_STATE', message: 'There is no delivery to approve yet.' };
        }
        break;
      case 'refund':
        if (pact.status !== 'Funded') {
          return {
            allowed: false,
            code: 'INVALID_STATE',
            message: 'Refund is available only while escrow is funded and delivery is open.',
          };
        }
        if (now <= pact.deliverBy) {
          return {
            allowed: false,
            code: 'REFUND_NOT_ELIGIBLE',
            message: 'Refund unlocks after the delivery deadline passes.',
          };
        }
        break;
      case 'dispute':
        if (pact.status !== 'Funded' && pact.status !== 'Submitted') {
          return {
            allowed: false,
            code: 'INVALID_STATE',
            message: 'A dispute can be opened only while escrow is funded or delivery is under review.',
          };
        }
        if (pact.status === 'Funded' && now <= pact.deliverBy) {
          return {
            allowed: false,
            code: 'DISPUTE_WINDOW_CLOSED',
            message: 'A dispute opens after the delivery deadline passes.',
          };
        }
        if (pact.status === 'Submitted' && now > pact.deliverBy + pact.disputeWindowSeconds) {
          return {
            allowed: false,
            code: 'DISPUTE_WINDOW_CLOSED',
            message: 'The 7-day dispute window has closed.',
          };
        }
        break;
      default:
        break;
    }
  }

  if (validatePayloadFields) {
    const inputError = validatePayload(action, payload, now);
    if (inputError) {
      return { allowed: false, code: 'INVALID_INPUT', message: inputError };
    }
  }

  return { allowed: true, message: `${label} is ready.` };
}

/**
 * Applies one action to the flow. Pure and deterministic: no network, wallet
 * signing or timers. The caller owns those side effects and can swap this for
 * PACT-001/PACT-002 adapters without changing the screens.
 */
export function applyPactAction(request: PactActionRequest): PactActionResult {
  const gate = evaluateActionGate(request, true);
  if (!gate.allowed) {
    return failGate(gate, request.pact);
  }

  const { pact, action, role, payload, now } = request;
  const data = payload ?? {};

  switch (action) {
    case 'create': {
      const created = basePact({
        id: 'PACT-0002',
        title: (data.title ?? '').trim(),
        termsSummary: (data.termsSummary ?? '').trim(),
        amount: (data.amount ?? '').trim(),
        seller: (data.seller ?? '').trim(),
        status: 'Created',
        createdAt: now,
        updatedAt: now,
        acceptBy: now + DAY_SECONDS,
        fundBy: now + 2 * DAY_SECONDS,
        deliverBy: data.deliverBy ?? now + 5 * DAY_SECONDS,
      });
      return {
        ok: true,
        code: 'OK',
        message: 'Pact created. Share the offer with the seller.',
        pact: created,
        nextScreen: nextScreenFor('create', role),
      };
    }
    case 'accept': {
      if (!pact) return fail('INVALID_STATE', 'This pact is not available.', null);
      const updated: Pact = { ...pact, status: 'Accepted', updatedAt: now };
      return {
        ok: true,
        code: 'OK',
        message: 'Offer accepted. Waiting for the buyer to fund escrow.',
        pact: updated,
        nextScreen: nextScreenFor('accept', role),
      };
    }
    case 'reject': {
      if (!pact) return fail('INVALID_STATE', 'This pact is not available.', null);
      const updated: Pact = {
        ...pact,
        status: 'Rejected',
        updatedAt: now,
        rejectionReason: (data.reason ?? 'Seller declined the offer.').trim(),
      };
      return {
        ok: true,
        code: 'OK',
        message: 'Offer declined. No funds moved.',
        pact: updated,
        nextScreen: nextScreenFor('reject', role),
      };
    }
    case 'fund': {
      if (!pact) return fail('INVALID_STATE', 'This pact is not available.', null);
      const updated: Pact = { ...pact, status: 'Funded', updatedAt: now };
      return {
        ok: true,
        code: 'OK',
        message: 'Escrow funded. The seller can now deliver.',
        pact: updated,
        nextScreen: nextScreenFor('fund', role),
      };
    }
    case 'submit': {
      if (!pact) return fail('INVALID_STATE', 'This pact is not available.', null);
      const updated: Pact = {
        ...pact,
        status: 'Submitted',
        updatedAt: now,
        submittedAt: now,
        submissionNote: (data.note ?? '').trim(),
        evidenceRef: data.evidenceRef?.trim() || undefined,
      };
      return {
        ok: true,
        code: 'OK',
        message: 'Delivery submitted. Waiting for the buyer to approve.',
        pact: updated,
        nextScreen: nextScreenFor('submit', role),
      };
    }
    case 'approve': {
      if (!pact) return fail('INVALID_STATE', 'This pact is not available.', null);
      const updated: Pact = { ...pact, status: 'Approved', updatedAt: now };
      return {
        ok: true,
        code: 'OK',
        message: 'Payment released to the seller.',
        pact: updated,
        nextScreen: nextScreenFor('approve', role),
      };
    }
    case 'refund': {
      if (!pact) return fail('INVALID_STATE', 'This pact is not available.', null);
      const updated: Pact = { ...pact, status: 'Refunded', updatedAt: now };
      return {
        ok: true,
        code: 'OK',
        message: 'Escrow refunded to the buyer.',
        pact: updated,
        nextScreen: nextScreenFor('refund', role),
      };
    }
    case 'dispute': {
      if (!pact) return fail('INVALID_STATE', 'This pact is not available.', null);
      const updated: Pact = {
        ...pact,
        status: 'Disputed',
        updatedAt: now,
        disputeReason: (data.reason ?? '').trim(),
        disputeOpenedBy: role,
      };
      return {
        ok: true,
        code: 'OK',
        message: 'Dispute opened. Escrow stays locked until an arbitrator resolves it.',
        pact: updated,
        nextScreen: nextScreenFor('dispute', role),
      };
    }
  }
}

export interface ScenarioResolution {
  pact: Pact;
  now: number;
  walletConnected: boolean;
  networkAvailable: boolean;
  pending: boolean;
  forceRejected: boolean;
  keyboardOpen: boolean;
  /** True when the fixture clock was advanced past a deadline. */
  expired: boolean;
  /** False when the screen has no form field for the keyboard to push up. */
  keyboardApplicable: boolean;
}

/**
 * Turns the selected scenario into deterministic action flags for a screen.
 * The prototype never uses real time, so every state is reproducible.
 */
export function resolveScenario(
  screen: FlowScreen,
  scenario: FlowScenario,
  options: { walletConnected?: boolean } = {},
): ScenarioResolution {
  const pact = FIXTURE_PACTS[screen.fixture];
  let now = FIXTURE_NOW;
  let expired = false;

  if (scenario === 'expired') {
    switch (pact.status) {
      case 'Created':
        now = pact.acceptBy + 1;
        expired = true;
        break;
      case 'Accepted':
        now = pact.fundBy + 1;
        expired = true;
        break;
      case 'Funded':
        now = pact.deliverBy + 1;
        expired = true;
        break;
      case 'Submitted':
        now = pact.deliverBy + pact.disputeWindowSeconds + 1;
        expired = true;
        break;
      default:
        expired = false;
        break;
    }
  }

  return {
    pact,
    now,
    walletConnected: options.walletConnected ?? true,
    networkAvailable: scenario !== 'unavailable',
    pending: scenario === 'pending',
    forceRejected: scenario === 'rejected',
    keyboardOpen: scenario === 'keyboard' && screen.hasForm,
    expired: expired || isExpired(pact, now),
    keyboardApplicable: screen.hasForm,
  };
}

/**
 * Builds the action request for a screen from its resolved scenario.
 * UI calls this before showing form-level errors so gates stay authoritative.
 */
export function buildActionRequest(
  screen: FlowScreen,
  resolution: ScenarioResolution,
  payload?: PactPayload,
): PactActionRequest {
  return {
    pact: screen.action === 'create' ? null : resolution.pact,
    action: screen.action ?? 'create',
    role: screen.role,
    payload,
    now: resolution.now,
    walletConnected: resolution.walletConnected,
    networkAvailable: resolution.networkAvailable,
    pending: resolution.pending,
    forceRejected: resolution.forceRejected,
  };
}

export interface DiagnosticEvent {
  source: 'payment-pacts-ui';
  action: PactAction;
  role: PactRole;
  pactId: string | null;
  ok: boolean;
  code: string;
  status: PactStatus | null;
}

/**
 * Non-sensitive diagnostic payload. Deliberately omits addresses, amounts,
 * titles, notes and terms so logs can diagnose failures safely.
 */
export function toDiagnosticEvent(
  action: PactAction,
  role: PactRole,
  result: PactActionResult,
): DiagnosticEvent {
  return {
    source: 'payment-pacts-ui',
    action,
    role,
    pactId: result.pact?.id ?? null,
    ok: result.ok,
    code: result.code,
    status: result.pact?.status ?? null,
  };
}

export function screensByRole(role: PactRole): readonly FlowScreen[] {
  return SCREEN_IDS_BY_ROLE[role].map((id) => FLOW_SCREENS[id]);
}

export function screenDateLabel(pact: Pact, now: number): string {
  const deadline = deadlineFor(pact);
  if (deadline === null) return 'Closed';
  const date = new Date(deadline * 1000).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
  if (pact.status === 'Submitted') {
    const disputeEnds = pact.deliverBy + pact.disputeWindowSeconds;
    const windowDate = new Date(disputeEnds * 1000).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    });
    return now > disputeEnds ? `Dispute window closed ${windowDate}` : `Delivery due ${date} · dispute ends ${windowDate}`;
  }
  return now > deadline ? `Deadline passed ${date}` : `Deadline ${date}`;
}
