import { isOnChainId } from '@pactum/domain';
import type { Commitment, CommitmentStatus } from '@/lib/api';

/**
 * Safe, cacheable projection of a pact commitment.
 *
 * Only fields needed for a read-only view are kept. Terms hashes, ciphertext and any
 * signature material are deliberately excluded from this shape and never written to storage.
 */
export type PactRecord = Pick<
  Commitment,
  'id' | 'issuer' | 'counterparty' | 'due_at' | 'status' | 'outcome'
>;

export type PactDataOrigin = 'live' | 'cache';

export type PactDataFreshness = 'live' | 'fresh-cache' | 'stale-cache' | 'offline-cache';

export const PACT_CACHE_VERSION = 1 as const;
export const PACT_CACHE_TTL_MS = 5 * 60_000;

const CACHE_PREFIX = 'pactum:pact-view:v1:';
const COMMITMENT_STATUSES: readonly CommitmentStatus[] = [
  'Pending',
  'Fulfilled',
  'Late',
  'Breached',
  'Disputed',
];

export interface CachedPactRecord {
  version: typeof PACT_CACHE_VERSION;
  pactId: string;
  record: PactRecord;
  cachedAt: number;
}

export interface CacheStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function defaultStorage(): CacheStorage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function cacheKey(pactId: string): string {
  return `${CACHE_PREFIX}${encodeURIComponent(pactId)}`;
}

function isCommitmentStatus(value: unknown): value is CommitmentStatus {
  return typeof value === 'string' && COMMITMENT_STATUSES.includes(value as CommitmentStatus);
}

function isPactRecord(value: unknown): value is PactRecord {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    isOnChainId(candidate.id) &&
    typeof candidate.issuer === 'string' &&
    typeof candidate.counterparty === 'string' &&
    typeof candidate.due_at === 'number' &&
    Number.isFinite(candidate.due_at) &&
    isCommitmentStatus(candidate.status) &&
    (candidate.outcome === null || isCommitmentStatus(candidate.outcome))
  );
}

/** Strip a commitment down to the display-only fields that are safe to persist. */
export function toSafePactRecord(commitment: PactRecord): PactRecord {
  return {
    id: commitment.id,
    issuer: commitment.issuer,
    counterparty: commitment.counterparty,
    due_at: commitment.due_at,
    status: commitment.status,
    outcome: commitment.outcome ?? null,
  };
}

export function readCachedPact(
  pactId: string,
  storage: CacheStorage | null | undefined = defaultStorage(),
): CachedPactRecord | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(cacheKey(pactId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const candidate = parsed as Record<string, unknown>;
    if (candidate.version !== PACT_CACHE_VERSION) return null;
    if (candidate.pactId !== pactId) return null;
    if (typeof candidate.cachedAt !== 'number' || !Number.isFinite(candidate.cachedAt)) {
      return null;
    }
    if (!isPactRecord(candidate.record)) return null;
    if (String(candidate.record.id) !== pactId) return null;
    return {
      version: PACT_CACHE_VERSION,
      pactId,
      record: toSafePactRecord(candidate.record),
      cachedAt: candidate.cachedAt,
    };
  } catch {
    return null;
  }
}

export function writeCachedPact(
  pactId: string,
  commitment: PactRecord,
  nowMs: number = Date.now(),
  storage: CacheStorage | null | undefined = defaultStorage(),
): boolean {
  if (!storage) return false;
  if (!isPactRecord(commitment) || String(commitment.id) !== pactId) return false;
  const record: CachedPactRecord = {
    version: PACT_CACHE_VERSION,
    pactId,
    record: toSafePactRecord(commitment),
    cachedAt: nowMs,
  };
  try {
    storage.setItem(cacheKey(pactId), JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

export function clearCachedPact(
  pactId: string,
  storage: CacheStorage | null | undefined = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(cacheKey(pactId));
  } catch {
    // Storage can be unavailable in private mode or full; clearing is best effort.
  }
}

export interface FreshnessInput {
  origin: PactDataOrigin;
  cachedAt: number | null;
  nowMs: number;
  online: boolean;
  ttlMs?: number;
}

/**
 * Classify displayed data. Any cached or offline view is read-only, even when the
 * copy is still inside the display TTL. Only `live` data is allowed to authorize actions.
 */
export function evaluateFreshness({
  origin,
  cachedAt,
  nowMs,
  online,
  ttlMs = PACT_CACHE_TTL_MS,
}: FreshnessInput): PactDataFreshness {
  if (!online) return 'offline-cache';
  if (origin === 'live') return 'live';
  if (cachedAt === null || !Number.isFinite(cachedAt)) return 'stale-cache';
  if (nowMs - cachedAt <= ttlMs && nowMs >= cachedAt - ttlMs) return 'fresh-cache';
  return 'stale-cache';
}

export function isReadOnlyFreshness(freshness: PactDataFreshness): boolean {
  return freshness !== 'live';
}
