import { describe, expect, it } from 'vitest';
import {
  PACT_ACCEPTED_FIELDS,
  PACT_MONEY_ACTIONS,
  PACT_MONEY_RULES_VERSION,
  evaluatePactAction,
  type PactMoneyAction,
  type PactMoneyRuleContext,
} from '../src/index.js';

const actors = ['buyer', 'seller', 'resolver', 'outsider'] as const;

function allowedContext(
  action: PactMoneyAction,
  actor?: (typeof actors)[number],
): PactMoneyRuleContext {
  const active = {
    agreementState: 'accepted',
    fundingState: 'funded',
    lifecycle: 'active',
    workState: 'approved',
    resolverConfigured: true,
    deadlineElapsed: true,
    remedyAvailable: true,
    escalationOpen: true,
    bothPartiesConsented: true,
  } as const;

  switch (action) {
    case 'edit_terms':
    case 'accept_terms':
      return {
        ...active,
        agreementState: 'draft',
        fundingState: 'draft',
        workState: 'no_delivery',
      };
    case 'change_parties':
      return {
        ...active,
        agreementState: 'draft',
        fundingState: 'draft',
        workState: 'no_delivery',
        targetRole: 'resolver',
        resolverConfigured: actor === 'resolver',
      };
    case 'fund':
      return { ...active, fundingState: 'awaiting_funding' };
    case 'submit_delivery':
      return { ...active, revisionLimitReached: false };
    case 'approve_delivery':
      return { ...active, workState: 'awaiting_approval' };
    case 'authorize_release':
    case 'execute_release':
      return active;
    case 'open_dispute':
      return active;
    case 'resolve_dispute':
    case 'allocate_resolution':
      return { ...active, lifecycle: 'frozen' };
    case 'open_deadline_escalation':
      return { ...active, workState: 'awaiting_approval' };
    case 'withdraw_deadline_escalation':
      return active;
    case 'consent_cancel':
    case 'execute_cancel':
      return active;
  }
}

describe('PACT-002 payment rules', () => {
  it('pins the shared rule version and lists every accepted pact field as immutable', () => {
    expect(PACT_MONEY_RULES_VERSION).toBe('pact-002.v1');
    expect(PACT_ACCEPTED_FIELDS).toEqual([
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
    ]);
  });

  it('defines an explicit allowed or rejected decision for every action and actor pair', () => {
    const expectedActors: Record<PactMoneyAction, readonly (typeof actors)[number][]> = {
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
    };

    for (const action of Object.keys(PACT_MONEY_ACTIONS) as PactMoneyAction[]) {
      expect(PACT_MONEY_ACTIONS[action]).toEqual(expectedActors[action]);
      for (const actor of actors) {
        const decision = evaluatePactAction(action, actor, allowedContext(action, actor));
        expect(decision.allowed, `${action} by ${actor}`).toBe(expectedActors[action].includes(actor));
        if (!expectedActors[action].includes(actor)) {
          expect(decision).toEqual({ allowed: false, reason: 'ACTOR_NOT_AUTHORIZED' });
        }
      }
    }
  });

  it.each([
    [
      'change_parties',
      'seller',
      { ...allowedContext('change_parties', 'seller'), resolverConfigured: true },
      'ACTOR_NOT_AUTHORIZED',
    ],
    [
      'change_parties',
      'resolver',
      { ...allowedContext('change_parties', 'resolver'), resolverConfigured: false },
      'ACTOR_NOT_AUTHORIZED',
    ],
    [
      'change_parties',
      'resolver',
      { ...allowedContext('change_parties', 'resolver'), agreementState: 'accepted' },
      'AGREEMENT_NOT_DRAFT',
    ],
    ['fund', 'buyer', { ...allowedContext('fund'), agreementState: 'draft' }, 'TERMS_NOT_ACCEPTED'],
    ['fund', 'buyer', { ...allowedContext('fund'), fundingState: 'funded' }, 'FUNDING_NOT_PENDING'],
    ['submit_delivery', 'seller', { ...allowedContext('submit_delivery'), fundingState: 'awaiting_funding' }, 'PACT_NOT_FUNDED'],
    ['submit_delivery', 'seller', { ...allowedContext('submit_delivery'), lifecycle: 'frozen' }, 'PACT_FROZEN'],
    ['submit_delivery', 'seller', { ...allowedContext('submit_delivery'), revisionLimitReached: true }, 'REVISION_LIMIT_REACHED'],
    ['approve_delivery', 'buyer', { ...allowedContext('approve_delivery'), workState: 'no_delivery' }, 'DELIVERY_REQUIRED'],
    ['authorize_release', 'buyer', { ...allowedContext('authorize_release'), workState: 'approval_stale' }, 'DELIVERY_NOT_APPROVED'],
    ['open_dispute', 'buyer', { ...allowedContext('open_dispute'), resolverConfigured: false }, 'RESOLVER_NOT_CONFIGURED'],
    ['resolve_dispute', 'resolver', { ...allowedContext('resolve_dispute'), lifecycle: 'active' }, 'DISPUTE_NOT_OPEN'],
    ['open_deadline_escalation', 'buyer', { ...allowedContext('open_deadline_escalation'), deadlineElapsed: false }, 'DEADLINE_NOT_ELAPSED'],
    ['open_deadline_escalation', 'buyer', { ...allowedContext('open_deadline_escalation'), remedyAvailable: false }, 'REMEDY_NOT_AVAILABLE'],
    ['open_deadline_escalation', 'buyer', { ...allowedContext('open_deadline_escalation'), workState: 'approved' }, 'DELIVERY_ALREADY_APPROVED'],
    ['withdraw_deadline_escalation', 'buyer', { ...allowedContext('withdraw_deadline_escalation'), escalationOpen: false }, 'ESCALATION_NOT_OPEN'],
    ['execute_cancel', 'buyer', { ...allowedContext('execute_cancel'), bothPartiesConsented: false }, 'MUTUAL_CONSENT_REQUIRED'],
    ['execute_cancel', 'seller', { ...allowedContext('execute_cancel'), releaseInProgress: true }, 'RELEASE_IN_PROGRESS'],
  ] as const)(
    'rejects %s by %s when its required state is absent',
    (action, actor, context, reason) => {
      expect(evaluatePactAction(action, actor, context)).toEqual({ allowed: false, reason });
    },
  );
});
