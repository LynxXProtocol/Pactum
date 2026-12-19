/**
 * PACT-077: paginated Payment Pact inbox queries.
 *
 * The existing `/pacts` record store only owns the agreement lifecycle
 * (`draft`/`accepted`/`frozen`/`cancelled`). Payment funding state
 * (PACT-069/031) and delivery work state (PACT-073) are projected through an
 * explicit provider boundary instead of being invented in the query layer.
 * The default projection is conservative and mirrors the existing
 * `ruleContext` mapping; deployments can inject the durable payment/work
 * projector once those schemas land.
 *
 * Freshness metadata is likewise injected. The production wiring reads the
 * indexer checkpoint and the closed ledger timestamp; tests use deterministic
 * providers.
 */
import { z } from 'zod';
import {
  PACT_FUNDING_STATES,
  decodePactCursor,
  encodePactCursor,
  isPactFundingState,
  isPactId,
  type PactFundingState,
} from '@pactum/domain';
import type { IndexerStore } from '../../indexer/types';
import { resolvePactInboxRole, type PactStore } from './store';
import {
  PactError,
  PactInboxUnavailableError,
  PactValidationError,
  type PactInboxAsOf,
  type PactInboxFilter,
  type PactInboxFreshness,
  type PactInboxItem,
  type PactInboxResponse,
  type PactInboxWorkStatus,
  type PactRecord,
} from './types';

export const PACT_INBOX_DEFAULT_LIMIT = 20;
export const PACT_INBOX_MAX_LIMIT = 100;
export const PACT_INBOX_DEFAULT_MAX_FRESHNESS_AGE_SECONDS = 60;

export const PACT_INBOX_WORK_STATUSES = [
  'no_delivery',
  'awaiting_approval',
  'approved',
  'approval_stale',
] as const satisfies readonly PactInboxWorkStatus[];

export function isPactInboxWorkStatus(value: unknown): value is PactInboxWorkStatus {
  return (
    typeof value === 'string' &&
    (PACT_INBOX_WORK_STATUSES as readonly string[]).includes(value)
  );
}

/**
 * Strict query schema: unknown filters, duplicate/array values and malformed
 * enum or cursor/limit inputs fail closed at the HTTP boundary.
 */
const pactInboxLimitSchema = z
  .string()
  .regex(/^[1-9][0-9]*$/, 'limit must be a positive decimal integer')
  .transform((value) => Number(value))
  .pipe(z.number().int().min(1).max(PACT_INBOX_MAX_LIMIT));

export const pactInboxQuerySchema = z
  .object({
    role: z.enum(['buyer', 'seller', 'resolver']).optional(),
    payment_status: z.enum(PACT_FUNDING_STATES).optional(),
    work_status: z.enum(PACT_INBOX_WORK_STATUSES).optional(),
    cursor: z.string().min(1).max(1024).optional(),
    limit: pactInboxLimitSchema.default('20'),
  })
  .strict();

export type PactInboxQuery = z.infer<typeof pactInboxQuerySchema>;

export interface PactInboxProjection {
  paymentStatus: PactFundingState;
  workStatus: PactInboxWorkStatus;
}

export interface PactInboxProjectionProvider {
  project(pact: PactRecord): PactInboxProjection | Promise<PactInboxProjection>;
}

export interface PactInboxAsOfSnapshot {
  ledgerSequence: number | null;
  ledgerHash: string | null;
  ledgerClosedAt: string | null;
}

export interface PactInboxAsOfProvider {
  getSnapshot(): PactInboxAsOfSnapshot | Promise<PactInboxAsOfSnapshot>;
}

/**
 * Conservative fallback while PACT-069/PACT-073 state tables are incomplete:
 * never claim funding or delivery that is not persisted. Values align with the
 * existing pact action rule context.
 */
export function defaultPactInboxProjection(pact: PactRecord): PactInboxProjection {
  switch (pact.status) {
    case 'draft':
      return { paymentStatus: 'draft', workStatus: 'no_delivery' };
    case 'accepted':
    case 'frozen':
      return { paymentStatus: 'awaiting_funding', workStatus: 'no_delivery' };
    case 'cancelled':
      return { paymentStatus: 'cancelled', workStatus: 'no_delivery' };
  }
}

export const defaultPactInboxProjectionProvider: PactInboxProjectionProvider = Object.freeze({
  project: defaultPactInboxProjection,
});

/**
 * No-checkpoint fallback: ledger fields are explicitly null and freshness is
 * reported as unknown rather than pretending the data is fresh.
 */
export const unavailablePactInboxAsOfProvider: PactInboxAsOfProvider = Object.freeze({
  getSnapshot(): PactInboxAsOfSnapshot {
    return { ledgerSequence: null, ledgerHash: null, ledgerClosedAt: null };
  },
});

/**
 * Reads the singleton indexer checkpoint and its closed ledger timestamp.
 * Missing checkpoint is a valid "unknown" freshness state; a malformed
 * checkpoint/ledger is rejected by the query layer.
 */
export function createIndexerPactInboxAsOfProvider(
  indexerStore: Pick<IndexerStore, 'getCheckpoint' | 'getLedger'>,
): PactInboxAsOfProvider {
  return {
    async getSnapshot(): Promise<PactInboxAsOfSnapshot> {
      const checkpoint = await indexerStore.getCheckpoint();
      if (!checkpoint) {
        return { ledgerSequence: null, ledgerHash: null, ledgerClosedAt: null };
      }
      if (
        !Number.isInteger(checkpoint.sequence) ||
        checkpoint.sequence <= 0 ||
        typeof checkpoint.hash !== 'string' ||
        checkpoint.hash.length === 0
      ) {
        throw new Error('Invalid indexer checkpoint');
      }
      const ledger = await indexerStore.getLedger(checkpoint.sequence);
      if (
        ledger &&
        (ledger.sequence !== checkpoint.sequence || ledger.hash !== checkpoint.hash)
      ) {
        throw new Error('Invalid indexer ledger snapshot');
      }
      return {
        ledgerSequence: checkpoint.sequence,
        ledgerHash: checkpoint.hash,
        ledgerClosedAt: ledger ? ledger.closedAt : null,
      };
    },
  };
}

const UUID_CURSOR_PREFIX = 'uuid:';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The shared cursor contract validates canonical pact IDs (`u64` decimal or
 * lowercase opaque starting with a letter). Legacy pacts created by this
 * backend use crypto.randomUUID(), which may start with a digit, so UUID IDs
 * are namespaced into a valid opaque cursor ID and unwrapped after decoding.
 */
function encodeCursorId(id: string): string {
  const candidate: unknown = id;
  if (isPactId(candidate)) return candidate;
  if (UUID_PATTERN.test(id)) {
    return `${UUID_CURSOR_PREFIX}${id.toLowerCase()}`;
  }
  throw new PactError(500, 'CURSOR_ENCODE_FAILED', 'Pact inbox cursor could not be encoded');
}

function decodeCursorId(id: string): string | null {
  if (id.startsWith(UUID_CURSOR_PREFIX)) {
    const raw = id.slice(UUID_CURSOR_PREFIX.length);
    return UUID_PATTERN.test(raw) ? raw.toLowerCase() : null;
  }
  return id;
}

export interface InboxCursor {
  time: string;
  id: string;
}

export function encodeInboxCursor(cursor: InboxCursor): string {
  try {
    return encodePactCursor({ time: cursor.time, id: encodeCursorId(cursor.id) });
  } catch (error) {
    if (error instanceof PactError) throw error;
    throw new PactError(500, 'CURSOR_ENCODE_FAILED', 'Pact inbox cursor could not be encoded');
  }
}

export type InboxCursorDecodeResult =
  | { ok: true; cursor: InboxCursor; legacy: boolean }
  | { ok: false; error: string; message: string };

export function decodeInboxCursor(token: string): InboxCursorDecodeResult {
  const decoded = decodePactCursor(token);
  if (!decoded.ok) {
    return { ok: false, error: decoded.error, message: decoded.message };
  }
  const id = decodeCursorId(decoded.cursor.id);
  if (!id) {
    return {
      ok: false,
      error: 'invalid_cursor_id',
      message: 'Cursor id must be a canonical pact UUID or identifier.',
    };
  }
  return {
    ok: true,
    cursor: { time: decoded.cursor.time, id },
    legacy: decoded.legacy,
  };
}

async function projectRecord(
  provider: PactInboxProjectionProvider,
  pact: PactRecord,
): Promise<PactInboxProjection> {
  let projection: PactInboxProjection;
  try {
    projection = await provider.project(pact);
  } catch {
    throw new PactInboxUnavailableError(
      'INBOX_PROJECTION_UNAVAILABLE',
      'Pact inbox payment/work projection is unavailable',
    );
  }
  if (
    !projection ||
    typeof projection !== 'object' ||
    !isPactFundingState(projection.paymentStatus) ||
    !isPactInboxWorkStatus(projection.workStatus)
  ) {
    throw new PactInboxUnavailableError(
      'INBOX_PROJECTION_UNAVAILABLE',
      'Pact inbox payment/work projection is unavailable',
    );
  }
  return {
    paymentStatus: projection.paymentStatus,
    workStatus: projection.workStatus,
  };
}

function isValidIsoTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value));
}

async function resolveAsOfAndFreshness(
  provider: PactInboxAsOfProvider,
  nowMs: number,
  maxAgeSeconds: number,
): Promise<{ as_of: PactInboxAsOf; freshness: PactInboxFreshness }> {
  let snapshot: PactInboxAsOfSnapshot;
  try {
    snapshot = await provider.getSnapshot();
  } catch {
    throw new PactInboxUnavailableError(
      'INBOX_FRESHNESS_UNAVAILABLE',
      'Pact inbox ledger freshness metadata is unavailable',
    );
  }

  if (!snapshot || typeof snapshot !== 'object') {
    throw new PactInboxUnavailableError(
      'INBOX_FRESHNESS_UNAVAILABLE',
      'Pact inbox ledger freshness metadata is unavailable',
    );
  }

  const { ledgerSequence, ledgerHash, ledgerClosedAt } = snapshot;
  const validSequence =
    ledgerSequence === null ||
    (typeof ledgerSequence === 'number' &&
      Number.isInteger(ledgerSequence) &&
      ledgerSequence > 0);
  const validHash =
    ledgerHash === null || (typeof ledgerHash === 'string' && ledgerHash.length > 0);
  const validClosedAt = ledgerClosedAt === null || isValidIsoTimestamp(ledgerClosedAt);
  const validConsistency =
    ledgerSequence === null
      ? ledgerHash === null && ledgerClosedAt === null
      : typeof ledgerHash === 'string' && ledgerHash.length > 0;

  if (
    !validSequence ||
    !validHash ||
    !validClosedAt ||
    !validConsistency ||
    !Number.isFinite(nowMs)
  ) {
    throw new PactInboxUnavailableError(
      'INBOX_FRESHNESS_UNAVAILABLE',
      'Pact inbox ledger freshness metadata is unavailable',
    );
  }

  const observedAt = new Date(nowMs).toISOString();
  if (ledgerSequence === null || ledgerClosedAt === null) {
    return {
      as_of: {
        ledger_sequence: ledgerSequence,
        ledger_hash: ledgerHash,
        ledger_closed_at: null,
        observed_at: observedAt,
      },
      freshness: {
        status: 'unknown',
        age_seconds: null,
        max_age_seconds: maxAgeSeconds,
      },
    };
  }

  const closedMs = Date.parse(ledgerClosedAt);
  const ageSeconds = Math.max(0, Math.floor((nowMs - closedMs) / 1000));
  return {
    as_of: {
      ledger_sequence: ledgerSequence,
      ledger_hash: ledgerHash,
      ledger_closed_at: new Date(closedMs).toISOString(),
      observed_at: observedAt,
    },
    freshness: {
      status: ageSeconds <= maxAgeSeconds ? 'fresh' : 'stale',
      age_seconds: ageSeconds,
      max_age_seconds: maxAgeSeconds,
    },
  };
}

export interface QueryPactInboxInput {
  store: Pick<PactStore, 'listPactsForAddresses'>;
  addresses: readonly string[];
  query: PactInboxQuery;
  projectionProvider?: PactInboxProjectionProvider;
  asOfProvider?: PactInboxAsOfProvider;
  now?: () => number;
  maxFreshnessAgeSeconds?: number;
  /**
   * Compatibility mode for the pre-PACT-077 bare `GET /pacts` request (no
   * query string at all): return every record instead of applying the inbox
   * page cap. Any explicit inbox query parameter opts into pagination.
   */
  legacyUnpaged?: boolean;
}

export async function queryPactInbox(input: QueryPactInboxInput): Promise<PactInboxResponse> {
  const {
    store,
    addresses,
    query,
    projectionProvider = defaultPactInboxProjectionProvider,
    asOfProvider = unavailablePactInboxAsOfProvider,
    now = Date.now,
    maxFreshnessAgeSeconds = PACT_INBOX_DEFAULT_MAX_FRESHNESS_AGE_SECONDS,
    legacyUnpaged = false,
  } = input;
  const limit = query.limit ?? PACT_INBOX_DEFAULT_LIMIT;

  let after: InboxCursor | undefined;
  if (query.cursor !== undefined) {
    const decoded = decodeInboxCursor(query.cursor);
    if (!decoded.ok) {
      throw new PactValidationError('INVALID_CURSOR', decoded.message, [
        { field: 'cursor', code: decoded.error, message: decoded.message },
      ]);
    }
    after = decoded.cursor;
  }

  const hasProjectionFilter = Boolean(query.payment_status || query.work_status);
  const items: PactInboxItem[] = [];
  let hasMore = false;

  if (hasProjectionFilter) {
    const records = await store.listPactsForAddresses(addresses, {
      role: query.role,
      after,
    });
    for (const record of records) {
      const role = resolvePactInboxRole(record, addresses);
      if (!role) continue;
      if (query.role && role !== query.role) continue;
      const projection = await projectRecord(projectionProvider, record);
      if (query.payment_status && projection.paymentStatus !== query.payment_status) {
        continue;
      }
      if (query.work_status && projection.workStatus !== query.work_status) {
        continue;
      }
      if (!legacyUnpaged && items.length === limit) {
        hasMore = true;
        break;
      }
      items.push({
        ...record,
        role,
        paymentStatus: projection.paymentStatus,
        workStatus: projection.workStatus,
      });
    }
  } else {
    const records = await store.listPactsForAddresses(
      addresses,
      legacyUnpaged
        ? { role: query.role, after }
        : { role: query.role, after, limit: limit + 1 },
    );
    hasMore = !legacyUnpaged && records.length > limit;
    const pageRecords = hasMore ? records.slice(0, limit) : records;
    for (const record of pageRecords) {
      const role = resolvePactInboxRole(record, addresses);
      if (!role) continue;
      if (query.role && role !== query.role) continue;
      const projection = await projectRecord(projectionProvider, record);
      items.push({
        ...record,
        role,
        paymentStatus: projection.paymentStatus,
        workStatus: projection.workStatus,
      });
    }
  }

  let nextCursor: string | null = null;
  if (hasMore) {
    const lastItem = items[items.length - 1];
    if (!lastItem) {
      throw new PactInboxUnavailableError(
        'INBOX_PAGE_UNAVAILABLE',
        'Pact inbox page could not be constructed',
      );
    }
    nextCursor = encodeInboxCursor({ time: lastItem.updatedAt, id: lastItem.id });
  }

  const effectiveMaxAgeSeconds =
    Number.isFinite(maxFreshnessAgeSeconds) && maxFreshnessAgeSeconds >= 0
      ? Math.floor(maxFreshnessAgeSeconds)
      : PACT_INBOX_DEFAULT_MAX_FRESHNESS_AGE_SECONDS;
  const { as_of, freshness } = await resolveAsOfAndFreshness(
    asOfProvider,
    now(),
    effectiveMaxAgeSeconds,
  );

  const filter: PactInboxFilter = {};
  if (query.role) filter.role = query.role;
  if (query.payment_status) filter.payment_status = query.payment_status;
  if (query.work_status) filter.work_status = query.work_status;

  return {
    items,
    next_cursor: nextCursor,
    // Legacy unpaged responses report the effective item count; paged
    // responses report the applied page size.
    limit: legacyUnpaged ? items.length : limit,
    has_more: hasMore,
    filter,
    as_of,
    freshness,
  };
}
