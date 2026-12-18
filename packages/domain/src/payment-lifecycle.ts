import { PACT_FUNDING_STATES, isPactFundingState, type PactFundingState } from './lifecycle.js';

/** Independent payment lifecycle contract. PACT-031 remains the state owner. */
export const PACT_PAYMENT_LIFECYCLE_VERSION = 'pact-015.v1' as const;
export const PACT_PAYMENT_STATES = PACT_FUNDING_STATES;
export type PactPaymentState = PactFundingState;

export interface PactPaymentLifecycleV1 {
  readonly version: typeof PACT_PAYMENT_LIFECYCLE_VERSION;
  /** Null means the payment authority has not supplied an authoritative snapshot. */
  readonly state: PactPaymentState | null;
}

export type PactPaymentTransitionErrorCode =
  | 'unsupported_version'
  | 'unknown_state'
  | 'invalid_transition';

export type PactPaymentTransitionResult =
  | { readonly ok: true; readonly state: PactPaymentState }
  | {
      readonly ok: false;
      readonly code: PactPaymentTransitionErrorCode;
      readonly message: string;
      readonly from: string | null;
      readonly to: string | null;
    };

/**
 * Shared state graph fixture. This validates state compatibility only; it does
 * not authorize a wallet, browser, actor, or settlement action. PACT-031 owns
 * execution and must remain aligned with this graph.
 */
export const PACT_PAYMENT_TRANSITIONS = Object.freeze({
  draft: ['awaiting_funding', 'cancelled'],
  awaiting_funding: ['funding_pending', 'funded', 'cancelled'],
  funding_pending: ['awaiting_funding', 'funded', 'cancelled'],
  funded: ['released', 'refunded'],
  released: [],
  refunded: [],
  cancelled: [],
} as const satisfies Readonly<Record<PactPaymentState, readonly PactPaymentState[]>>);

export interface PactPaymentTransitionFixture {
  readonly from: PactPaymentState;
  readonly to: PactPaymentState;
  readonly expected: 'allowed' | 'invalid_transition';
}

/** Exhaustive deterministic fixtures for all state pairs, including self transitions. */
export const PACT_PAYMENT_TRANSITION_FIXTURES: readonly PactPaymentTransitionFixture[] =
  Object.freeze(
    PACT_PAYMENT_STATES.flatMap((from) =>
      PACT_PAYMENT_STATES.map((to) => ({
        from,
        to,
        expected: (PACT_PAYMENT_TRANSITIONS[from] as readonly PactPaymentState[]).includes(to)
          ? ('allowed' as const)
          : ('invalid_transition' as const),
      })),
    ),
  );

export const PACT_PAYMENT_TRANSITION_ERROR_FIXTURES = Object.freeze([
  { input: { version: 'pact-014.v1', from: 'draft', to: 'awaiting_funding' }, code: 'unsupported_version' },
  { input: { version: PACT_PAYMENT_LIFECYCLE_VERSION, from: 'unknown', to: 'funded' }, code: 'unknown_state' },
  { input: { version: PACT_PAYMENT_LIFECYCLE_VERSION, from: 'released', to: 'funded' }, code: 'invalid_transition' },
] as const);

export function isPactPaymentState(value: unknown): value is PactPaymentState {
  return isPactFundingState(value);
}

export function validatePactPaymentLifecycleV1(value: unknown): value is PactPaymentLifecycleV1 {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const snapshot = value as Record<string, unknown>;
  return snapshot.version === PACT_PAYMENT_LIFECYCLE_VERSION &&
    (snapshot.state === null || isPactPaymentState(snapshot.state));
}

export function evaluatePactPaymentTransition(
  version: unknown,
  from: unknown,
  to: unknown,
): PactPaymentTransitionResult {
  const fromState = isPactPaymentState(from) ? from : null;
  const toState = isPactPaymentState(to) ? to : null;
  const fail = (code: PactPaymentTransitionErrorCode, message: string): PactPaymentTransitionResult => ({
    ok: false,
    code,
    message,
    from: typeof from === 'string' ? from : null,
    to: typeof to === 'string' ? to : null,
  });

  if (version !== PACT_PAYMENT_LIFECYCLE_VERSION) {
    return fail('unsupported_version', `Expected payment lifecycle version ${PACT_PAYMENT_LIFECYCLE_VERSION}.`);
  }
  if (fromState === null || toState === null) {
    return fail('unknown_state', 'Payment transition contains an unknown state.');
  }
  if (!(PACT_PAYMENT_TRANSITIONS[fromState] as readonly PactPaymentState[]).includes(toState)) {
    return fail('invalid_transition', `Transition from ${fromState} to ${toState} is not defined.`);
  }
  return { ok: true, state: toState };
}
