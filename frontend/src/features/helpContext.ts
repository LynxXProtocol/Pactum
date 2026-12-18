/**
 * Help Context Mapping
 *
 * Maps settlement error codes and escalation states to actionable help content,
 * recovery steps, and documentation links. Used by components to render contextual
 * guidance when payments fail.
 *
 * This module connects the settlement layer's error types to user-facing recovery paths.
 */

/** Error codes from the settlement layer (@pactum/settlement errors.ts) */
export type SettlementErrorCode =
  | 'DEADLINE_NOT_ELAPSED'
  | 'ESCALATION_NOT_AVAILABLE'
  | 'APPROVAL_REQUIRED'
  | 'PACT_ALREADY_SETTLED'
  | 'PACT_FROZEN'
  | 'STALE_REVISION'
  | 'PACT_NOT_FUNDED'
  | 'FUNDING_IN_PROGRESS'
  | 'REVISION_LIMIT_EXCEEDED'
  | 'PACT_NOT_FOUND'
  | 'POLICY_MISMATCH'
  | 'UNSUPPORTED_ASSET';

/** Escalation eligibility states from settlement module */
export type EscalationEligibility =
  | 'not_due'
  | 'eligible'
  | 'delivered'
  | 'not_funded'
  | 'settled'
  | 'frozen'
  | 'invalid_due_time';

export interface HelpContext {
  /** User-facing headline for this failure */
  headline: string;
  /** Explanation of what went wrong */
  problem: string;
  /** Ordered list of recovery steps */
  steps: string[];
  /** URL to detailed documentation */
  docUrl: string;
  /** Suggested action the user can take now */
  suggestedAction?: string;
  /** URL for the suggested action */
  actionUrl?: string;
}

/**
 * Maps settlement error codes to help context.
 * Each error code has a clear explanation and recovery path.
 */
export const errorCodeHelp: Record<SettlementErrorCode, HelpContext> = {
  DEADLINE_NOT_ELAPSED: {
    headline: 'Deadline has not passed yet',
    problem:
      'The due date plus grace period has not elapsed. You cannot escalate until the deadline passes.',
    steps: [
      'Wait until the deadline has passed',
      'If the seller delivers before the deadline, review and approve it',
      'Once the deadline passes without approval, you can request a refund or escalate',
    ],
    docUrl: '/help/deadline-escalation',
    suggestedAction: 'View commitment timeline',
    actionUrl: '/commitments',
  },

  ESCALATION_NOT_AVAILABLE: {
    headline: 'Escalation is not available for this commitment',
    problem:
      'This commitment cannot be escalated. It may already be settled, funded, or in another terminal state.',
    steps: [
      'Check the current commitment status',
      'If it is settled, no further action is possible',
      'Contact support if you believe this is an error',
    ],
    docUrl: '/help/escalation-eligibility',
    suggestedAction: 'Check commitment status',
    actionUrl: '/commitments',
  },

  APPROVAL_REQUIRED: {
    headline: 'Delivery is awaiting your approval',
    problem:
      'The seller has submitted a delivery, but it is still awaiting approval. Review and approve it to complete the commitment, or wait for the deadline to request escalation.',
    steps: [
      'Review the submitted delivery evidence',
      'Approve it if the work meets the terms',
      'If you reject it, the seller can resubmit',
      'If you do not approve before the deadline, you can escalate',
    ],
    docUrl: '/help/delivery-approval',
    suggestedAction: 'Review delivery',
    actionUrl: '/commitments',
  },

  PACT_ALREADY_SETTLED: {
    headline: 'Commitment is already settled',
    problem:
      'This commitment has been closed, refunded, or cancelled. No further escalation is possible.',
    steps: [
      'View the settlement record to see the outcome',
      'If the outcome was incorrect, contact support with evidence',
      'Consider this for future commitments with better terms',
    ],
    docUrl: '/help/settled-commitments',
    suggestedAction: 'View settlement history',
    actionUrl: '/commitments',
  },

  PACT_FROZEN: {
    headline: 'Commitment is frozen due to open dispute',
    problem:
      'A dispute has been opened on this commitment. No further escalation is allowed until the dispute is resolved.',
    steps: [
      'Wait for the dispute arbiter to review and decide',
      'Monitor the dispute status for updates',
      'Provide evidence if requested by the arbiter',
      'Once resolved, the commitment will reflect the outcome',
    ],
    docUrl: '/help/dispute-resolution',
    suggestedAction: 'View dispute status',
    actionUrl: '/disputes',
  },

  STALE_REVISION: {
    headline: 'Delivery evidence has changed',
    problem:
      'The delivery evidence (artifact or proof) has changed since you approved it. The revision is now stale and cannot be settled on.',
    steps: [
      'Review the new evidence submitted by the seller',
      'Decide if the new delivery still meets the commitment terms',
      'Approve the new revision or request further changes',
      'If the seller does not resubmit, wait until the deadline to escalate',
    ],
    docUrl: '/help/stale-revisions',
    suggestedAction: 'Review new delivery',
    actionUrl: '/commitments',
  },

  PACT_NOT_FUNDED: {
    headline: 'Escrow is not yet funded',
    problem:
      'The payment has not been received in escrow yet. The seller cannot deliver until the escrow is funded.',
    steps: [
      'Wait for the buyer to fund the escrow',
      'Once funded, the seller can begin delivery',
      'Monitor the funding status in the commitment details',
      'If funding is delayed, the commitment may be renegotiated or cancelled',
    ],
    docUrl: '/help/escrow-funding',
    suggestedAction: 'Check funding status',
    actionUrl: '/commitments',
  },

  FUNDING_IN_PROGRESS: {
    headline: 'Funding is in progress',
    problem:
      'The escrow is currently being funded. No actions can be taken until funding completes.',
    steps: [
      'Wait for the funding transaction to complete (usually within minutes)',
      'Once confirmed, the seller can begin delivery',
      'Check the commitment details for real-time updates',
    ],
    docUrl: '/help/escrow-funding',
    suggestedAction: 'Refresh commitment status',
    actionUrl: '/commitments',
  },

  REVISION_LIMIT_EXCEEDED: {
    headline: 'Delivery revision limit reached',
    problem:
      'The seller has submitted the maximum number of delivery revisions allowed by the policy. No further revisions can be accepted.',
    steps: [
      'Review the latest revision carefully',
      'Approve it if it meets the terms, or reject it if it does not',
      'If rejected, the commitment cannot be revised further',
      'You can then request escalation (refund or dispute)',
    ],
    docUrl: '/help/revision-limits',
    suggestedAction: 'Review final revision',
    actionUrl: '/commitments',
  },

  PACT_NOT_FOUND: {
    headline: 'Commitment not found',
    problem:
      'The commitment could not be found in the system. It may have been deleted or the ID is incorrect.',
    steps: [
      'Double-check the commitment ID',
      'Verify that you have access to this commitment',
      'Search for it in your commitment history',
      'Contact support if you believe the commitment should exist',
    ],
    docUrl: '/help/commitment-not-found',
    suggestedAction: 'Search commitments',
    actionUrl: '/commitments',
  },

  POLICY_MISMATCH: {
    headline: 'Settlement policy version mismatch',
    problem:
      'The commitment is pinned to a policy version that is no longer available. This should be rare.',
    steps: [
      'Contact support with the commitment ID and policy version',
      'Provide details of the commitment terms',
      'Support can help resolve the policy mismatch',
    ],
    docUrl: '/help/policy-mismatch',
    suggestedAction: 'Contact support',
    actionUrl: '/support',
  },

  UNSUPPORTED_ASSET: {
    headline: 'Asset is not supported by the settlement policy',
    problem:
      'The payment asset (token/stablecoin) is not supported by the settlement policy the parties accepted.',
    steps: [
      'Renegotiate the commitment using a supported asset',
      'Contact the counter-party to agree on a different payment asset',
      'Create a new commitment with the corrected asset',
      'Cancel this commitment if no alternative is acceptable',
    ],
    docUrl: '/help/supported-assets',
    suggestedAction: 'View supported assets',
    actionUrl: '/help/supported-assets',
  },
};

/**
 * Maps escalation eligibility states to help context.
 * Guides the user based on why they can or cannot escalate.
 */
export const escalationHelp: Record<EscalationEligibility, HelpContext> = {
  eligible: {
    headline: 'You are eligible to escalate this commitment',
    problem:
      'The deadline has passed and the seller has not delivered (or delivery has not been approved). You can now request a refund or escalate to dispute.',
    steps: [
      'Decide whether to request a refund or escalate to dispute review',
      'Request Refund: The seller agrees to forfeit the payment immediately',
      'Escalate to Dispute: A neutral arbiter reviews evidence and decides',
      'Choose the option that best fits your situation',
    ],
    docUrl: '/help/stuck-payment-escalation',
    suggestedAction: 'Choose escalation remedy',
    actionUrl: '/escalate',
  },

  not_due: {
    headline: 'Commitment is on track',
    problem:
      'The due date has not passed yet. The seller still has time to deliver or the delivery is under review.',
    steps: [
      'Wait for the seller to deliver (if no delivery yet)',
      'Review and approve the delivery if one has been submitted',
      'Once the deadline passes without approval, you can escalate',
      'Monitor the commitment status for updates',
    ],
    docUrl: '/help/commitment-timeline',
    suggestedAction: 'View commitment details',
    actionUrl: '/commitments',
  },

  delivered: {
    headline: 'Delivery has been approved',
    problem:
      'You have approved the latest delivery submission. The commitment is considered fulfilled. No further action is needed.',
    steps: [
      'The payment will be released to the seller',
      'The commitment is marked as completed',
      'Your reliability score is updated based on this transaction',
      'No escalation is possible for completed commitments',
    ],
    docUrl: '/help/commitment-approved',
    suggestedAction: 'View history',
    actionUrl: '/commitments',
  },

  not_funded: {
    headline: 'Escrow is not yet funded',
    problem:
      'The payment has not been received in escrow. The seller cannot deliver until funding is received.',
    steps: [
      'Ensure the buyer funds the escrow',
      'Monitor the funding status',
      'Once funded, the seller can begin delivery',
      'If funding is significantly delayed, renegotiate terms',
    ],
    docUrl: '/help/escrow-funding',
    suggestedAction: 'Check funding progress',
    actionUrl: '/commitments',
  },

  settled: {
    headline: 'Commitment is settled',
    problem:
      'This commitment has reached a terminal state (released, refunded, or cancelled). No further escalation is possible.',
    steps: [
      'Review the settlement outcome and details',
      'If the outcome was incorrect, contact support with evidence',
      'Create a new commitment if needed',
      'Use this experience to improve future terms',
    ],
    docUrl: '/help/settled-commitments',
    suggestedAction: 'View settlement details',
    actionUrl: '/commitments',
  },

  frozen: {
    headline: 'Dispute is in progress',
    problem:
      'A dispute has been opened on this commitment and is frozen pending resolution. No escalation is allowed until the dispute is decided.',
    steps: [
      'Monitor the dispute status for updates',
      'Provide evidence if the arbiter requests it',
      'Wait for the arbiter to reach a decision',
      'Once decided, the commitment will reflect the outcome',
      'You can appeal if you disagree with the outcome (see documentation)',
    ],
    docUrl: '/help/dispute-resolution',
    suggestedAction: 'View dispute details',
    actionUrl: '/disputes',
  },

  invalid_due_time: {
    headline: 'Commitment has an invalid due date',
    problem:
      'The commitment timeline is invalid or corrupted. The deadline cannot be calculated.',
    steps: [
      'Contact support immediately with the commitment ID',
      'Provide details of when the commitment was created',
      'Support will investigate and help resolve the issue',
      'The commitment may need to be cancelled and recreated',
    ],
    docUrl: '/help/support',
    suggestedAction: 'Contact support',
    actionUrl: '/support',
  },
};

/**
 * Get help context for a settlement error.
 * Returns a structured help context with recovery steps.
 */
export function getErrorHelp(errorCode: SettlementErrorCode): HelpContext {
  return (
    errorCodeHelp[errorCode] || {
      headline: 'An error occurred',
      problem: 'An unexpected error was encountered.',
      steps: [
        'Try refreshing the page',
        'If the problem persists, contact support',
      ],
      docUrl: '/help/support',
    }
  );
}

/**
 * Get help context for an escalation eligibility state.
 * Guides the user on what they can do next.
 */
export function getEscalationHelp(eligibility: EscalationEligibility): HelpContext {
  return (
    escalationHelp[eligibility] || {
      headline: 'Check commitment status',
      problem: 'The commitment status could not be determined.',
      steps: ['Refresh the page', 'Contact support if the problem persists'],
      docUrl: '/help/support',
    }
  );
}

/**
 * Map a commitment status to the most likely escalation eligibility.
 * This is a heuristic; the settlement layer's assess() is the source of truth.
 */
export function statusToEscalationHint(
  status: 'Pending' | 'Fulfilled' | 'Late' | 'Breached' | 'Disputed',
): EscalationEligibility {
  switch (status) {
    case 'Fulfilled':
      return 'delivered';
    case 'Late':
      return 'delivered'; // Late but fulfilled
    case 'Breached':
      return 'eligible'; // Heuristic: breached often means escalation available
    case 'Disputed':
      return 'frozen';
    case 'Pending':
    default:
      return 'not_due'; // Heuristic: assume still pending
  }
}
