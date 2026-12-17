/**
 * Canonical pact lifecycle vocabulary for the PACT-009 contract.
 *
 * The registry contract exposes `CommitmentStatus` (Pending, Fulfilled, Late,
 * Breached, Disputed). The backend indexer and settlement layer add funding
 * and terminal states. PACT-002 owns the full lifecycle/authorization matrix
 * and is not complete in this tree, so this module defines the agreed
 * compatibility mapping against those existing representations instead of
 * re-implementing transition rules.
 */

export const PACT_LIFECYCLE_STATES = [
  'pending',
  'active',
  'fulfilled',
  'late',
  'breached',
  'disputed',
  'refunded',
  'cancelled',
] as const;

export type PactLifecycleState = (typeof PACT_LIFECYCLE_STATES)[number];

export const PACT_OUTCOMES = ['fulfilled', 'late', 'breached'] as const;

export type PactOutcome = (typeof PACT_OUTCOMES)[number];

export const LEGACY_COMMITMENT_STATUSES = [
  'Pending',
  'Fulfilled',
  'Late',
  'Breached',
  'Disputed',
] as const;

export type LegacyCommitmentStatus = (typeof LEGACY_COMMITMENT_STATUSES)[number];

export const LEGACY_DB_STATUSES = [
  'pending',
  'active',
  'completed',
  'disputed',
  'cancelled',
] as const;

export type LegacyDbStatus = (typeof LEGACY_DB_STATUSES)[number];

export function isPactLifecycleState(value: unknown): value is PactLifecycleState {
  return (
    typeof value === 'string' &&
    (PACT_LIFECYCLE_STATES as readonly string[]).includes(value)
  );
}

export function isPactOutcome(value: unknown): value is PactOutcome {
  return (
    typeof value === 'string' && (PACT_OUTCOMES as readonly string[]).includes(value)
  );
}

export function isLegacyCommitmentStatus(value: unknown): value is LegacyCommitmentStatus {
  return (
    typeof value === 'string' &&
    (LEGACY_COMMITMENT_STATUSES as readonly string[]).includes(value)
  );
}

/** Maps a registry/frontend legacy status to the canonical v1 lifecycle state. */
export function lifecycleStateFromLegacyStatus(status: LegacyCommitmentStatus): PactLifecycleState {
  switch (status) {
    case 'Pending':
      return 'pending';
    case 'Fulfilled':
      return 'fulfilled';
    case 'Late':
      return 'late';
    case 'Breached':
      return 'breached';
    case 'Disputed':
      return 'disputed';
  }
}

/**
 * Maps a canonical lifecycle state back to the legacy contract status.
 * Returns `null` for states the legacy enum cannot represent (`active`,
 * `refunded`, `cancelled`); adapters must not guess a lossy value.
 */
export function legacyStatusFromLifecycleState(
  state: PactLifecycleState,
): LegacyCommitmentStatus | null {
  switch (state) {
    case 'pending':
      return 'Pending';
    case 'fulfilled':
      return 'Fulfilled';
    case 'late':
      return 'Late';
    case 'breached':
      return 'Breached';
    case 'disputed':
      return 'Disputed';
    case 'active':
    case 'refunded':
    case 'cancelled':
      return null;
  }
}

/** Maps a `commitment_outcomes` row status/outcome to the canonical state. */
export function lifecycleStateFromDbStatus(
  status: string,
  outcome?: string | null,
): PactLifecycleState | null {
  const normalizedStatus = status.trim().toLowerCase();
  const normalizedOutcome = (outcome ?? '').trim().toLowerCase();

  switch (normalizedStatus) {
    case 'pending':
      return 'pending';
    case 'active':
      return 'active';
    case 'completed':
      if (normalizedOutcome === 'late') return 'late';
      if (normalizedOutcome === 'breached') return 'breached';
      return 'fulfilled';
    case 'disputed':
      return 'disputed';
    case 'refunded':
      return 'refunded';
    case 'cancelled':
      return 'cancelled';
    default:
      return null;
  }
}

/** Outcome derived from a terminal lifecycle state; non-terminal states have none. */
export function outcomeFromLifecycleState(state: PactLifecycleState): PactOutcome | null {
  if (state === 'fulfilled' || state === 'late' || state === 'breached') {
    return state;
  }
  return null;
}

/** Income/funding states owned by PACT-031/PACT-002, kept separate from lifecycle. */
export const PACT_FUNDING_STATES = [
  'draft',
  'awaiting_funding',
  'funding_pending',
  'funded',
  'released',
  'refunded',
  'cancelled',
] as const;

export type PactFundingState = (typeof PACT_FUNDING_STATES)[number];

export function isPactFundingState(value: unknown): value is PactFundingState {
  return (
    typeof value === 'string' &&
    (PACT_FUNDING_STATES as readonly string[]).includes(value)
  );
}
