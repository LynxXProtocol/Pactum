/**
 * Pure domain logic, freshness helpers, HTTP data source, and deterministic
 * keyset-paginated fixture adapter for the Role-Aware Home Inbox (PACT-099 / #440).
 */

import { formatStroops, redactDiagnosticError } from './disputeJourney';
import {
  InboxApiError,
  type InboxAgreementItem,
  type InboxDataSource,
  type InboxFreshnessState,
  type InboxNextAction,
  type InboxPactStatus,
  type InboxPageRequest,
  type InboxPageResponse,
  type InboxRole,
} from './inboxTypes';

export const DEFAULT_INBOX_PAGE_SIZE = 5;
export const MAX_INBOX_PAGE_SIZE = 50;

export function normalizeInboxPageSize(pageSize?: number): number {
  if (pageSize === undefined || !Number.isFinite(pageSize)) {
    return DEFAULT_INBOX_PAGE_SIZE;
  }
  return Math.max(1, Math.min(MAX_INBOX_PAGE_SIZE, Math.floor(pageSize)));
}

export function deriveNextAction(
  item: Pick<InboxAgreementItem, 'role' | 'status'>,
): InboxNextAction {
  const { role, status } = item;

  if (status === 'released' || status === 'refunded' || status === 'cancelled') {
    return {
      kind: 'view_receipt',
      label: 'View receipt',
      urgency: 'terminal',
      description: `Agreement is ${status}; no further action is required.`,
    };
  }

  if (status === 'draft') {
    return role === 'buyer'
      ? {
          kind: 'accept_terms',
          label: 'Finalize draft',
          urgency: 'action_required',
          description: 'Review and publish agreement terms for seller acceptance.',
        }
      : {
          kind: 'wait_counterparty',
          label: 'Waiting on buyer',
          urgency: 'waiting_on_counterparty',
          description: 'Buyer has not published final draft terms yet.',
        };
  }

  if (status === 'awaiting_acceptance') {
    return role === 'buyer'
      ? {
          kind: 'accept_terms',
          label: 'Accept terms',
          urgency: 'action_required',
          description: 'Review canonical terms digest and record acceptance.',
        }
      : {
          kind: 'wait_counterparty',
          label: 'Waiting on buyer',
          urgency: 'waiting_on_counterparty',
          description: 'Waiting for the buyer to review and accept the canonical terms digest.',
        };
  }

  if (status === 'disputed') {
    return {
      kind: 'respond_dispute',
      label: role === 'buyer' ? 'Track dispute' : 'Respond to dispute',
      urgency: 'action_required',
      description: 'Funds are frozen pending dispute resolution.',
    };
  }

  if (role === 'buyer') {
    switch (status) {
      case 'awaiting_funding':
        return {
          kind: 'fund_escrow',
          label: 'Fund escrow',
          urgency: 'action_required',
          description: 'Deposit the exact agreed amount into Stellar escrow.',
        };
      case 'delivered':
        return {
          kind: 'review_delivery',
          label: 'Review delivery',
          urgency: 'action_required',
          description: 'Inspect the latest delivery revision and approve or request changes.',
        };
      case 'approved':
        return {
          kind: 'execute_release',
          label: 'Execute release',
          urgency: 'action_required',
          description: 'Release authorized escrow funds to the seller.',
        };
      case 'funded':
      case 'revision_requested':
        return {
          kind: 'wait_counterparty',
          label: 'Waiting on seller',
          urgency: 'waiting_on_counterparty',
          description: 'Waiting for the seller to submit the next delivery revision.',
        };
    }
  }

  // Seller role
  switch (status) {
    case 'funded':
      return {
        kind: 'submit_delivery',
        label: 'Submit delivery',
        urgency: 'action_required',
        description: 'Escrow is funded; submit proof of delivery.',
      };
    case 'revision_requested':
      return {
        kind: 'submit_revision',
        label: 'Submit revision',
        urgency: 'action_required',
        description: 'Buyer requested changes; upload the next delivery revision.',
      };
    case 'awaiting_funding':
      return {
        kind: 'wait_counterparty',
        label: 'Waiting on buyer funding',
        urgency: 'waiting_on_counterparty',
        description: 'Do not start delivery until buyer funds escrow.',
      };
    case 'delivered':
      return {
        kind: 'wait_counterparty',
        label: 'Waiting on buyer approval',
        urgency: 'waiting_on_counterparty',
        description: 'Delivery submitted; awaiting buyer review.',
      };
    case 'approved':
      return {
        kind: 'wait_counterparty',
        label: 'Awaiting release',
        urgency: 'waiting_on_counterparty',
        description: 'Delivery approved; awaiting escrow release settlement.',
      };
  }

  return {
    kind: 'view_receipt',
    label: 'View details',
    urgency: 'terminal',
    description: 'Inspect agreement details.',
  };
}

export interface FreshnessMeta {
  label: string;
  tone: 'success' | 'info' | 'warning' | 'danger';
  description: string;
  requiresRefresh: boolean;
}

export function deriveFreshnessMeta(
  freshness: InboxFreshnessState,
  syncedAt?: string | null,
  staleReason?: string | null,
): FreshnessMeta {
  const safeReason = staleReason ? redactDiagnosticError(staleReason) : null;
  const syncSuffix = syncedAt ? ` Last synced ${syncedAt}.` : '';

  switch (freshness) {
    case 'fresh':
      return {
        label: 'Live',
        tone: 'success',
        description: `Indexer state is up to date.${syncSuffix}`,
        requiresRefresh: false,
      };
    case 'reconciling':
      return {
        label: 'Reconciling',
        tone: 'info',
        description: `On-chain settlement events are being reconciled.${syncSuffix}`,
        requiresRefresh: false,
      };
    case 'stale':
      return {
        label: 'Stale snapshot',
        tone: 'warning',
        description:
          safeReason ??
          `Displayed statuses may lag behind Stellar ledger state. Refresh before signing.${syncSuffix}`,
        requiresRefresh: true,
      };
    case 'unavailable':
      return {
        label: 'Freshness unavailable',
        tone: 'danger',
        description:
          safeReason ??
          'Unable to verify ledger freshness. Refresh before taking money-moving actions.',
        requiresRefresh: true,
      };
  }
}

export function formatInboxStatusLabel(status: InboxPactStatus): string {
  switch (status) {
    case 'draft':
      return 'Draft';
    case 'awaiting_acceptance':
      return 'Awaiting acceptance';
    case 'awaiting_funding':
      return 'Awaiting funding';
    case 'funded':
      return 'Funded';
    case 'delivered':
      return 'Delivered';
    case 'revision_requested':
      return 'Revision requested';
    case 'approved':
      return 'Approved';
    case 'disputed':
      return 'Disputed';
    case 'released':
      return 'Released';
    case 'refunded':
      return 'Refunded';
    case 'cancelled':
      return 'Cancelled';
  }
}

export function truncateAddress(address: string): string {
  if (address.length <= 12) return address;
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

export function formatInboxAmount(amountStroops: string, assetCode: string): string {
  try {
    return formatStroops(BigInt(amountStroops), assetCode);
  } catch {
    return `${amountStroops} ${assetCode}`;
  }
}

/**
 * Projects only safe public operational fields onto an InboxAgreementItem,
 * preventing private terms, signing material, or raw tokens from entering UI state.
 */
export function sanitizeInboxItem(raw: InboxAgreementItem): InboxAgreementItem {
  return {
    pactId: raw.pactId,
    title: redactDiagnosticError(raw.title),
    role: raw.role,
    status: raw.status,
    counterpartyAddress: raw.counterpartyAddress,
    amountStroops: raw.amountStroops,
    assetCode: raw.assetCode,
    updatedAt: raw.updatedAt,
    dueAt: raw.dueAt ?? null,
    freshness: raw.freshness,
    lastSyncedAt: raw.lastSyncedAt ?? null,
    snapshotLedger: raw.snapshotLedger ?? null,
    staleReason: raw.staleReason ? redactDiagnosticError(raw.staleReason) : null,
  };
}

interface KeysetCursorPayload {
  updatedAt: string;
  pactId: string;
  snapshotId: string;
}

export function encodeInboxCursor(payload: KeysetCursorPayload): string {
  return btoa(JSON.stringify(payload));
}

export function decodeInboxCursor(cursor: string): KeysetCursorPayload | null {
  try {
    const parsed = JSON.parse(atob(cursor)) as Partial<KeysetCursorPayload>;
    if (
      typeof parsed.updatedAt === 'string' &&
      typeof parsed.pactId === 'string' &&
      typeof parsed.snapshotId === 'string'
    ) {
      return {
        updatedAt: parsed.updatedAt,
        pactId: parsed.pactId,
        snapshotId: parsed.snapshotId,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function compareInboxItems(a: InboxAgreementItem, b: InboxAgreementItem): number {
  const timeA = Date.parse(a.updatedAt);
  const timeB = Date.parse(b.updatedAt);
  if (!Number.isNaN(timeA) && !Number.isNaN(timeB)) {
    if (timeB !== timeA) return timeB - timeA;
  } else {
    const timeCmp = b.updatedAt.localeCompare(a.updatedAt);
    if (timeCmp !== 0) return timeCmp;
  }
  return a.pactId.localeCompare(b.pactId);
}

/**
 * Deterministic keyset-paginated data source for tests and offline verification.
 * Ordering is strictly deterministic (`updatedAt DESC, pactId ASC`) so pages
 * never duplicate or skip agreements even across cursor navigation.
 */
export function createDeterministicInboxDataSource(
  items: readonly InboxAgreementItem[],
  options: {
    snapshotId?: string;
    freshness?: InboxFreshnessState;
    syncedAt?: string;
    staleReason?: string | null;
  } = {},
): InboxDataSource {
  const snapshotId = options.snapshotId ?? 'snap-deterministic-001';
  const freshness = options.freshness ?? 'fresh';
  const syncedAt = options.syncedAt ?? '2026-12-19T12:00:00Z';
  const staleReason = options.staleReason ?? null;

  return {
    async fetchPage(request: InboxPageRequest): Promise<InboxPageResponse> {
      if (request.signal?.aborted) {
        throw new InboxApiError('ABORTED', 'Inbox request was aborted.', { retryable: false });
      }

      const pageSize = normalizeInboxPageSize(request.pageSize);
      const roleItems = items
        .filter((item) => item.role === request.role)
        .map(sanitizeInboxItem)
        .sort(compareInboxItems);

      const actionRequiredCount = roleItems.filter(
        (item) => deriveNextAction(item).urgency === 'action_required',
      ).length;

      const filter = request.statusFilter ?? 'action_required';
      const filtered =
        filter === 'all'
          ? roleItems
          : filter === 'action_required'
            ? roleItems.filter((item) => deriveNextAction(item).urgency === 'action_required')
            : roleItems.filter((item) => item.status === filter);

      let startIndex = 0;
      if (request.cursor) {
        const decoded = decodeInboxCursor(request.cursor);
        if (!decoded || decoded.snapshotId !== snapshotId) {
          throw new InboxApiError(
            'STALE_CURSOR',
            'Pagination cursor expired because the inbox snapshot changed. Reload from page 1.',
            { status: 409, retryable: false },
          );
        }
        startIndex = filtered.findIndex(
          (item) =>
            compareInboxItems(item, {
              ...item,
              updatedAt: decoded.updatedAt,
              pactId: decoded.pactId,
            }) > 0,
        );
        if (startIndex === -1) {
          startIndex = filtered.length;
        }
      }

      const pageItems = filtered.slice(startIndex, startIndex + pageSize);
      const hasMore = startIndex + pageSize < filtered.length;
      const lastItem = pageItems[pageItems.length - 1];
      const nextCursor =
        hasMore && lastItem
          ? encodeInboxCursor({
              updatedAt: lastItem.updatedAt,
              pactId: lastItem.pactId,
              snapshotId,
            })
          : null;

      return {
        items: pageItems,
        nextCursor,
        totalCount: filtered.length,
        actionRequiredCount,
        snapshotId,
        freshness,
        syncedAt,
        staleReason,
      };
    },
  };
}

/**
 * Live HTTP data source targeting `/api/v1/pacts/inbox` with credentialed
 * session reads and redacted error diagnostics.
 */
export function createHttpInboxDataSource(
  baseUrl: string = '',
  fetchImpl: typeof fetch = fetch,
): InboxDataSource {
  const normalizedBase = baseUrl.replace(/\/+$/, '');

  return {
    async fetchPage(request: InboxPageRequest): Promise<InboxPageResponse> {
      const params = new URLSearchParams();
      params.set('role', request.role);
      params.set('limit', String(normalizeInboxPageSize(request.pageSize)));
      if (request.statusFilter && request.statusFilter !== 'all') {
        params.set('status', request.statusFilter);
      }
      if (request.cursor) {
        params.set('cursor', request.cursor);
      }
      if (request.snapshotId) {
        params.set('snapshotId', request.snapshotId);
      }

      let response: Response;
      try {
        response = await fetchImpl(`${normalizedBase}/api/v1/pacts/inbox?${params.toString()}`, {
          method: 'GET',
          credentials: 'include',
          headers: {
            Accept: 'application/json',
            'X-Pactum-Wallet': request.walletAddress,
          },
          signal: request.signal,
        });
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          throw new InboxApiError('ABORTED', 'Inbox request was cancelled.', { retryable: false });
        }
        throw new InboxApiError(
          'NETWORK',
          redactDiagnosticError(
            err instanceof Error ? err.message : 'Unable to reach the Pactum inbox API.',
          ),
          { retryable: true },
        );
      }

      if (!response.ok) {
        const code =
          response.status === 401
            ? 'UNAUTHORIZED'
            : response.status === 403
              ? 'FORBIDDEN'
              : response.status === 409
                ? 'STALE_CURSOR'
                : 'SERVER';
        throw new InboxApiError(
          code,
          `Inbox request failed (HTTP ${response.status}).`,
          { status: response.status },
        );
      }

      const payload = (await response.json()) as InboxPageResponse;
      return {
        ...payload,
        items: Array.isArray(payload.items) ? payload.items.map(sanitizeInboxItem) : [],
        staleReason: payload.staleReason ? redactDiagnosticError(payload.staleReason) : null,
      };
    },
  };
}

export function getRoleEmptyMessage(role: InboxRole, filter: string): string {
  if (filter === 'action_required') {
    return role === 'buyer'
      ? 'No buyer agreements need your action right now.'
      : 'No seller agreements need your action right now.';
  }
  return role === 'buyer'
    ? 'No buyer agreements match this filter.'
    : 'No seller agreements match this filter.';
}
