import { formatOnChainId } from '@pactum/domain';
import {
  clearCachedPact,
  toSafePactRecord,
  writeCachedPact,
  type CacheStorage,
  type PactDataOrigin,
  type PactRecord,
} from './freshness';

/**
 * Enforceable contract for actions that can move value or record an outcome.
 *
 * A cached or offline view may be displayed read-only, but it must never authorize signing
 * or reporting settlement. Callers must obtain an allowed decision from live data fetched
 * immediately before the action runs.
 */

export type PactLiveAction = 'sign' | 'report-settlement';

export type LiveActionDenialReason =
  | 'offline'
  | 'no-live-revalidation'
  | 'stale-revalidation'
  | 'pact-mismatch'
  | 'pact-not-found'
  | 'revalidation-failed';

export interface LiveActionContext {
  action: PactLiveAction;
  online: boolean;
  origin: PactDataOrigin | null;
  revalidatedAt: number | null;
  nowMs: number;
  maxAgeMs?: number;
  pactId?: string;
  revalidatedPactId?: string | null;
}

export type LiveActionDecision =
  | {
      allowed: true;
      action: PactLiveAction;
      reason: null;
      message: null;
      revalidatedAt: number;
    }
  | {
      allowed: false;
      action: PactLiveAction;
      reason: LiveActionDenialReason;
      message: string;
      revalidatedAt: null;
    };

export const LIVE_REVALIDATION_MAX_AGE_MS = 60_000;

const ACTION_LABELS: Record<PactLiveAction, string> = {
  sign: 'signing',
  'report-settlement': 'reporting settlement',
};

const DENIAL_MESSAGES: Record<LiveActionDenialReason, string> = {
  offline:
    'You are offline. Connect to the network and revalidate live data before signing or reporting settlement.',
  'no-live-revalidation':
    'Cached data cannot authorize this action. Revalidate live data first.',
  'stale-revalidation':
    'The last live check is too old. Revalidate live data again before you continue.',
  'pact-mismatch':
    'The live data does not match this pact. Revalidate this pact before you continue.',
  'pact-not-found':
    'This pact was not found in live data. Do not sign or report settlement until it can be verified.',
  'revalidation-failed':
    'Live revalidation failed. Cached data cannot authorize this action.',
};

function deny(action: PactLiveAction, reason: LiveActionDenialReason): LiveActionDecision {
  return {
    allowed: false,
    action,
    reason,
    message: DENIAL_MESSAGES[reason],
    revalidatedAt: null,
  };
}

export function liveActionLabel(action: PactLiveAction): string {
  return ACTION_LABELS[action];
}

/** Pure gate used by both the view model and transaction entry points. */
export function evaluateLiveAction(context: LiveActionContext): LiveActionDecision {
  const {
    action,
    online,
    origin,
    revalidatedAt,
    nowMs,
    maxAgeMs = LIVE_REVALIDATION_MAX_AGE_MS,
    pactId,
    revalidatedPactId,
  } = context;

  if (!online) return deny(action, 'offline');
  if (origin !== 'live' || revalidatedAt === null) {
    return deny(action, 'no-live-revalidation');
  }
  if (pactId !== undefined && revalidatedPactId !== pactId) {
    return deny(action, 'pact-mismatch');
  }
  if (revalidatedAt > nowMs + maxAgeMs) return deny(action, 'stale-revalidation');
  if (nowMs - revalidatedAt > maxAgeMs) return deny(action, 'stale-revalidation');

  return {
    allowed: true,
    action,
    reason: null,
    message: null,
    revalidatedAt,
  };
}

export interface RevalidatePactOptions {
  action: PactLiveAction;
  pactId: string;
  fetcher: (id: string) => Promise<PactRecord | null>;
  isOnline?: () => boolean;
  now?: () => number;
  storage?: CacheStorage | null;
}

function isOnlineNow(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false;
}

/**
 * Fetch live data immediately before an action. Updates the read-only cache on success and
 * clears it when the live source reports the pact is missing. Never returns `allowed` for
 * cached data or a failed request.
 */
export async function revalidatePactBeforeAction({
  action,
  pactId,
  fetcher,
  isOnline = isOnlineNow,
  now = Date.now,
  storage,
}: RevalidatePactOptions): Promise<LiveActionDecision> {
  if (!isOnline()) return deny(action, 'offline');

  let canonicalPactId: string;
  try {
    canonicalPactId = formatOnChainId(pactId, { allowZero: false });
  } catch {
    return deny(action, 'pact-mismatch');
  }

  try {
    const live = await fetcher(canonicalPactId);
    if (!live) {
      clearCachedPact(canonicalPactId, storage);
      return deny(action, 'pact-not-found');
    }
    if (live.id !== canonicalPactId) {
      return deny(action, 'pact-mismatch');
    }
    const revalidatedAt = now();
    writeCachedPact(canonicalPactId, toSafePactRecord(live), revalidatedAt, storage);
    return evaluateLiveAction({
      action,
      online: true,
      origin: 'live',
      revalidatedAt,
      nowMs: revalidatedAt,
      pactId: canonicalPactId,
      revalidatedPactId: live.id,
    });
  } catch {
    return deny(action, 'revalidation-failed');
  }
}
