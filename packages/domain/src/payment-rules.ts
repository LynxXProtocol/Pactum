import type { PactFundingState } from './lifecycle.js';

export const PACT_MONEY_RULES_VERSION = 'pact-002.v1' as const;

export const PACT_ACCEPTED_FIELDS = [
  'buyer',
  'seller',
  'resolver',
  'termsDigest',
  'amount',
  'asset',
  'network',
  'dueAt',
  'acceptedPolicyId',
  'acceptedPolicyVersion',
  'escrowAddress',
] as const;

export type PactRuleActor = 'buyer' | 'seller' | 'resolver' | 'outsider';
export type PactAgreementState = 'draft' | 'accepted' | 'cancelled';
export type PactRuleLifecycle = 'active' | 'frozen' | 'closed';
export type PactRuleWorkState =
  | 'no_delivery'
  | 'awaiting_approval'
  | 'approved'
  | 'approval_stale';
export type PactPartyRole = 'buyer' | 'seller' | 'resolver';

export const PACT_MONEY_ACTIONS = {
  edit_terms: ['seller'],
  change_parties: ['buyer', 'seller', 'resolver'],
  accept_terms: ['buyer'],
  fund: ['buyer'],
  submit_delivery: ['seller'],
  approve_delivery: ['buyer'],
  authorize_release: ['buyer'],
  execute_release: ['buyer'],
  open_dispute: ['buyer', 'seller', 'resolver'],
  resolve_dispute: ['resolver'],
  open_deadline_escalation: ['buyer'],
  withdraw_deadline_escalation: ['buyer'],
  consent_cancel: ['buyer', 'seller'],
  execute_cancel: ['buyer', 'seller'],
  allocate_resolution: ['resolver'],
} as const satisfies Record<string, readonly PactRuleActor[]>;

export type PactMoneyAction = keyof typeof PACT_MONEY_ACTIONS;

export interface PactMoneyRuleContext {
  readonly agreementState: PactAgreementState;
  readonly fundingState: PactFundingState;
  readonly lifecycle: PactRuleLifecycle;
  readonly workState: PactRuleWorkState;
  readonly targetRole?: PactPartyRole;
  readonly resolverConfigured?: boolean;
  readonly revisionLimitReached?: boolean;
  readonly deadlineElapsed?: boolean;
  readonly remedyAvailable?: boolean;
  readonly escalationOpen?: boolean;
  readonly bothPartiesConsented?: boolean;
  readonly releaseInProgress?: boolean;
}

export type PactMoneyRuleDenial =
  | 'UNKNOWN_ACTION'
  | 'ACTOR_NOT_AUTHORIZED'
  | 'AGREEMENT_NOT_DRAFT'
  | 'TERMS_NOT_ACCEPTED'
  | 'FUNDING_NOT_PENDING'
  | 'PACT_NOT_FUNDED'
  | 'PACT_FROZEN'
  | 'PACT_CLOSED'
  | 'DISPUTE_NOT_OPEN'
  | 'REVISION_LIMIT_REACHED'
  | 'DELIVERY_REQUIRED'
  | 'DELIVERY_NOT_APPROVED'
  | 'DELIVERY_ALREADY_APPROVED'
  | 'RESOLVER_NOT_CONFIGURED'
  | 'DEADLINE_NOT_ELAPSED'
  | 'REMEDY_NOT_AVAILABLE'
  | 'ESCALATION_NOT_OPEN'
  | 'MUTUAL_CONSENT_REQUIRED'
  | 'RELEASE_IN_PROGRESS';

export type PactMoneyRuleDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: PactMoneyRuleDenial };

const TERMINAL_FUNDING_STATES = new Set<PactFundingState>([
  'released',
  'refunded',
  'cancelled',
]);

export function evaluatePactAction(
  action: PactMoneyAction,
  actor: PactRuleActor,
  context: PactMoneyRuleContext,
): PactMoneyRuleDecision {
  const allowedActors = PACT_MONEY_ACTIONS[action] as readonly PactRuleActor[] | undefined;
  if (!allowedActors) {
    return { allowed: false, reason: 'UNKNOWN_ACTION' };
  }
  if (!allowedActors.includes(actor)) {
    return { allowed: false, reason: 'ACTOR_NOT_AUTHORIZED' };
  }

  switch (action) {
    case 'edit_terms':
      return context.agreementState === 'draft' && context.fundingState === 'draft'
        ? { allowed: true }
        : { allowed: false, reason: 'AGREEMENT_NOT_DRAFT' };
    case 'change_parties':
      if (context.agreementState !== 'draft' || context.fundingState !== 'draft') {
        return { allowed: false, reason: 'AGREEMENT_NOT_DRAFT' };
      }
      if (
        context.targetRole === 'resolver' &&
        context.resolverConfigured === false &&
        (actor === 'buyer' || actor === 'seller')
      ) {
        return { allowed: true };
      }
      if (context.targetRole === 'resolver') {
        return context.resolverConfigured === true && actor === 'resolver'
          ? { allowed: true }
          : { allowed: false, reason: 'ACTOR_NOT_AUTHORIZED' };
      }
      return context.targetRole === actor
        ? { allowed: true }
        : { allowed: false, reason: 'ACTOR_NOT_AUTHORIZED' };
    case 'accept_terms':
      return context.agreementState === 'draft' && context.fundingState === 'draft'
        ? { allowed: true }
        : { allowed: false, reason: 'AGREEMENT_NOT_DRAFT' };
    case 'fund':
      if (context.agreementState !== 'accepted') {
        return { allowed: false, reason: 'TERMS_NOT_ACCEPTED' };
      }
      if (context.fundingState !== 'awaiting_funding') {
        return { allowed: false, reason: 'FUNDING_NOT_PENDING' };
      }
      return context.lifecycle === 'active'
        ? { allowed: true }
        : denyLifecycle(context.lifecycle);
    case 'submit_delivery':
      {
        const state = fundedAndActive(context);
        if (!state.allowed) return state;
      }
      if (context.revisionLimitReached) {
        return { allowed: false, reason: 'REVISION_LIMIT_REACHED' };
      }
      return { allowed: true };
    case 'approve_delivery':
      {
        const state = fundedAndActive(context);
        if (!state.allowed) return state;
      }
      if (context.workState === 'no_delivery') {
        return { allowed: false, reason: 'DELIVERY_REQUIRED' };
      }
      return { allowed: true };
    case 'authorize_release':
    case 'execute_release':
      if (context.workState !== 'approved') {
        return { allowed: false, reason: 'DELIVERY_NOT_APPROVED' };
      }
      if (context.releaseInProgress) {
        return { allowed: false, reason: 'RELEASE_IN_PROGRESS' };
      }
      return fundedAndActive(context);
    case 'open_dispute':
      if (!context.resolverConfigured) {
        return { allowed: false, reason: 'RESOLVER_NOT_CONFIGURED' };
      }
      return fundedAndActive(context);
    case 'resolve_dispute':
    case 'allocate_resolution':
      if (!context.resolverConfigured) {
        return { allowed: false, reason: 'RESOLVER_NOT_CONFIGURED' };
      }
      if (context.fundingState !== 'funded') {
        return { allowed: false, reason: 'PACT_NOT_FUNDED' };
      }
      if (context.lifecycle === 'active') {
        return { allowed: false, reason: 'DISPUTE_NOT_OPEN' };
      }
      return context.lifecycle === 'frozen'
        ? { allowed: true }
        : denyLifecycle(context.lifecycle);
    case 'open_deadline_escalation':
      if (context.deadlineElapsed !== true) {
        return { allowed: false, reason: 'DEADLINE_NOT_ELAPSED' };
      }
      if (context.remedyAvailable !== true) {
        return { allowed: false, reason: 'REMEDY_NOT_AVAILABLE' };
      }
      if (context.workState === 'approved') {
        return { allowed: false, reason: 'DELIVERY_ALREADY_APPROVED' };
      }
      return fundedAndActive(context);
    case 'withdraw_deadline_escalation':
      return context.escalationOpen
        ? { allowed: true }
        : { allowed: false, reason: 'ESCALATION_NOT_OPEN' };
    case 'consent_cancel':
      {
        const state = fundedAndActive(context);
        if (!state.allowed) return state;
      }
      if (context.releaseInProgress) {
        return { allowed: false, reason: 'RELEASE_IN_PROGRESS' };
      }
      return { allowed: true };
    case 'execute_cancel':
      {
        const state = fundedAndActive(context);
        if (!state.allowed) return state;
      }
      if (context.bothPartiesConsented !== true) {
        return { allowed: false, reason: 'MUTUAL_CONSENT_REQUIRED' };
      }
      if (context.releaseInProgress) {
        return { allowed: false, reason: 'RELEASE_IN_PROGRESS' };
      }
      return { allowed: true };
  }
}

function fundedAndActive(context: PactMoneyRuleContext): PactMoneyRuleDecision {
  if (context.fundingState !== 'funded') {
    return {
      allowed: false,
      reason: TERMINAL_FUNDING_STATES.has(context.fundingState)
        ? 'PACT_CLOSED'
        : 'PACT_NOT_FUNDED',
    };
  }
  return context.lifecycle === 'active'
    ? { allowed: true }
    : denyLifecycle(context.lifecycle);
}

function denyLifecycle(lifecycle: PactRuleLifecycle): PactMoneyRuleDecision {
  return lifecycle === 'frozen'
    ? { allowed: false, reason: 'PACT_FROZEN' }
    : { allowed: false, reason: 'PACT_CLOSED' };
}
