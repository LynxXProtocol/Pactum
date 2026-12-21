import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { redactDiagnosticError } from './disputeJourney';
import {
  DEFAULT_INBOX_PAGE_SIZE,
  deriveFreshnessMeta,
  deriveNextAction,
  formatInboxAmount,
  formatInboxStatusLabel,
  getRoleEmptyMessage,
  normalizeInboxPageSize,
  truncateAddress,
} from './inboxLogic';
import {
  InboxApiError,
  type InboxAgreementItem,
  type InboxDataSource,
  type InboxFreshnessState,
  type InboxNextAction,
  type InboxPageResponse,
  type InboxRole,
  type InboxStatusFilter,
} from './inboxTypes';

export interface RoleAwareHomeInboxProps {
  /** Connected Stellar wallet address, or null/undefined when disconnected */
  walletAddress?: string | null;
  /** Data source fetching paginated buyer/seller inbox snapshots */
  dataSource: InboxDataSource;
  /** Initial active role tab (default: 'buyer') */
  initialRole?: InboxRole;
  /** Page size for stable keyset pagination (default: 5) */
  pageSize?: number;
  /** Optional handler invoked when user clicks Connect Wallet in disconnected state */
  onConnectWallet?: () => void;
  /** Handler invoked when user selects an agreement or clicks its next-action button */
  onSelectAgreement?: (item: InboxAgreementItem, nextAction: InboxNextAction) => void;
  /** Optional extra CSS class */
  className?: string;
}

interface RolePaginationState {
  /** Cursor stack where index 0 is null (page 1), index 1 is cursor for page 2, etc. */
  cursors: Array<string | null>;
  pageIndex: number;
}

const INITIAL_PAGINATION: RolePaginationState = {
  cursors: [null],
  pageIndex: 0,
};

interface InboxPaginationStore {
  ownerWallet: string | null | undefined;
  ownerSource: InboxDataSource;
  buyer: RolePaginationState;
  seller: RolePaginationState;
}

const FRESHNESS_TONE_CLASSES: Record<'success' | 'info' | 'warning' | 'danger', string> = {
  success: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  info: 'bg-sky-50 text-sky-800 border-sky-200',
  warning: 'bg-amber-50 text-amber-900 border-amber-300',
  danger: 'bg-rose-50 text-rose-800 border-rose-300',
};

export function RoleAwareHomeInbox({
  walletAddress,
  dataSource,
  initialRole = 'buyer',
  pageSize = DEFAULT_INBOX_PAGE_SIZE,
  onConnectWallet,
  onSelectAgreement,
  className = '',
}: RoleAwareHomeInboxProps): React.ReactElement {
  const [activeRole, setActiveRole] = useState<InboxRole>(initialRole);
  const [statusFilter, setStatusFilter] = useState<InboxStatusFilter>('action_required');
  const [paginationByRole, setPaginationByRole] = useState<InboxPaginationStore>(() => ({
    ownerWallet: walletAddress,
    ownerSource: dataSource,
    buyer: INITIAL_PAGINATION,
    seller: INITIAL_PAGINATION,
  }));

  const [pageData, setPageData] = useState<InboxPageResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; code: string; retryable: boolean } | null>(
    null,
  );
  const [refreshNonce, setRefreshNonce] = useState(0);

  const headingId = useId();
  const panelId = useId();
  const abortRef = useRef<AbortController | null>(null);
  const snapshotIdByRoleRef = useRef<Record<InboxRole, string | null>>({
    buyer: null,
    seller: null,
  });
  const effectivePageSize = normalizeInboxPageSize(pageSize);

  const isSourceCurrent =
    paginationByRole.ownerWallet === walletAddress && paginationByRole.ownerSource === dataSource;
  const currentPagination = isSourceCurrent ? paginationByRole[activeRole] : INITIAL_PAGINATION;
  const currentCursor = currentPagination.cursors[currentPagination.pageIndex] ?? null;

  const resetRolePagination = useCallback(
    (role: InboxRole) => {
      snapshotIdByRoleRef.current[role] = null;
      setPaginationByRole((prev) => ({
        ...prev,
        ownerWallet: walletAddress,
        ownerSource: dataSource,
        [role]: INITIAL_PAGINATION,
      }));
    },
    [walletAddress, dataSource],
  );

  const resetAllPagination = useCallback(() => {
    snapshotIdByRoleRef.current = { buyer: null, seller: null };
    setPaginationByRole({
      ownerWallet: walletAddress,
      ownerSource: dataSource,
      buyer: INITIAL_PAGINATION,
      seller: INITIAL_PAGINATION,
    });
  }, [walletAddress, dataSource]);

  useEffect(() => {
    if (!isSourceCurrent) {
      resetAllPagination();
    }
  }, [isSourceCurrent, resetAllPagination]);

  useEffect(() => {
    if (!walletAddress) {
      abortRef.current?.abort();
      setPageData(null);
      setError(null);
      setLoading(false);
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    let active = true;
    setLoading(true);
    setError(null);

    void dataSource
      .fetchPage({
        walletAddress,
        role: activeRole,
        cursor: currentCursor,
        pageSize: effectivePageSize,
        statusFilter,
        snapshotId: isSourceCurrent ? snapshotIdByRoleRef.current[activeRole] : null,
        signal: controller.signal,
      })
      .then((res) => {
        if (!active) return;
        snapshotIdByRoleRef.current[activeRole] = res.snapshotId;
        setPageData(res);
      })
      .catch((err: unknown) => {
        if (!active) return;
        if (err instanceof InboxApiError && err.code === 'ABORTED') return;
        if (err instanceof InboxApiError) {
          setError({
            code: err.code,
            message: redactDiagnosticError(err.message),
            retryable: err.retryable,
          });
        } else {
          setError({
            code: 'SERVER',
            message: redactDiagnosticError(
              err instanceof Error ? err.message : 'Unable to load inbox agreements.',
            ),
            retryable: true,
          });
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [
    walletAddress,
    dataSource,
    activeRole,
    currentCursor,
    effectivePageSize,
    isSourceCurrent,
    statusFilter,
    refreshNonce,
  ]);

  const handleRoleSwitch = (nextRole: InboxRole) => {
    if (nextRole === activeRole) return;
    setActiveRole(nextRole);
  };

  const handleFilterChange = (nextFilter: InboxStatusFilter) => {
    if (nextFilter === statusFilter) return;
    setStatusFilter(nextFilter);
    resetAllPagination();
  };

  const handleRefresh = () => {
    resetRolePagination(activeRole);
    setRefreshNonce((n) => n + 1);
  };

  const handleNextPage = () => {
    if (!pageData?.nextCursor || loading) return;
    const nextCursor = pageData.nextCursor;
    setPaginationByRole((prev) => {
      const roleState = prev[activeRole];
      const nextIndex = roleState.pageIndex + 1;
      const nextCursors = roleState.cursors.slice(0, nextIndex);
      nextCursors.push(nextCursor);
      return {
        ...prev,
        [activeRole]: {
          ...roleState,
          cursors: nextCursors,
          pageIndex: nextIndex,
        },
      };
    });
  };

  const handlePrevPage = () => {
    if (currentPagination.pageIndex <= 0 || loading) return;
    setPaginationByRole((prev) => {
      const roleState = prev[activeRole];
      return {
        ...prev,
        [activeRole]: {
          ...roleState,
          pageIndex: Math.max(0, roleState.pageIndex - 1),
        },
      };
    });
  };

  if (!walletAddress) {
    return (
      <section
        aria-labelledby={headingId}
        data-testid="pact-inbox-disconnected"
        className={`rounded-2xl border border-slate-200 bg-white p-6 shadow-sm ${className}`.trim()}
      >
        <h2 id={headingId} className="text-lg font-semibold text-slate-900">
          Payment Pacts Inbox
        </h2>
        <p className="mt-2 text-sm text-slate-600">
          Connect your Stellar wallet to see which buyer and seller agreements need your next
          action.
        </p>
        {onConnectWallet && (
          <button
            type="button"
            onClick={onConnectWallet}
            className="mt-4 inline-flex items-center rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600"
          >
            Connect Wallet
          </button>
        )}
      </section>
    );
  }

  const freshnessState: InboxFreshnessState = pageData?.freshness ?? 'fresh';
  const freshnessMeta = deriveFreshnessMeta(
    freshnessState,
    pageData?.syncedAt,
    pageData?.staleReason,
  );
  const items = pageData?.items ?? [];
  const currentPageNumber = currentPagination.pageIndex + 1;
  const totalPages = pageData
    ? Math.max(1, Math.ceil(pageData.totalCount / effectivePageSize))
    : 1;

  return (
    <section
      aria-labelledby={headingId}
      data-testid="pact-home-inbox"
      className={`rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 shadow-sm space-y-4 ${className}`.trim()}
    >
      {/* Header + Freshness Indicator */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 id={headingId} className="text-lg font-semibold text-slate-900">
            Payment Pacts Inbox
          </h2>
          <p className="text-xs text-slate-500 font-mono truncate" title={walletAddress}>
            Wallet: {truncateAddress(walletAddress)}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {pageData && (
            <span
              data-testid="inbox-freshness-badge"
              data-freshness={freshnessState}
              title={freshnessMeta.description}
              className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-medium ${FRESHNESS_TONE_CLASSES[freshnessMeta.tone]}`}
            >
              {freshnessMeta.label}
            </span>
          )}
          <button
            type="button"
            onClick={handleRefresh}
            disabled={loading}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {loading ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* Stale / Unavailable Freshness Alert */}
      {pageData && freshnessMeta.requiresRefresh && (
        <div
          role="alert"
          data-testid="inbox-stale-banner"
          className="flex flex-col gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 sm:flex-row sm:items-center sm:justify-between"
        >
          <span>{freshnessMeta.description}</span>
          <button
            type="button"
            onClick={handleRefresh}
            className="self-start rounded-md border border-amber-400 bg-white px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100 sm:self-auto"
          >
            Refresh snapshot
          </button>
        </div>
      )}

      {/* Role Tabs + Filter Controls */}
      <div className="flex flex-col gap-3 border-b border-slate-200 pb-3 sm:flex-row sm:items-center sm:justify-between">
        <div role="tablist" aria-label="Agreement role views" className="inline-flex gap-2">
          {(['buyer', 'seller'] as const).map((role) => {
            const isSelected = activeRole === role;
            return (
              <button
                key={role}
                type="button"
                role="tab"
                aria-selected={isSelected}
                aria-controls={panelId}
                onClick={() => handleRoleSwitch(role)}
                className={`rounded-lg px-3.5 py-2 text-sm font-medium transition-colors ${
                  isSelected
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {role === 'buyer' ? 'Buyer Inbox' : 'Seller Inbox'}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Status filter">
          <button
            type="button"
            aria-pressed={statusFilter === 'action_required'}
            onClick={() => handleFilterChange('action_required')}
            className={`rounded-full px-3 py-1 text-xs font-medium border ${
              statusFilter === 'action_required'
                ? 'border-indigo-600 bg-indigo-50 text-indigo-700'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            Needs my action
            {pageData ? ` (${pageData.actionRequiredCount})` : ''}
          </button>
          <button
            type="button"
            aria-pressed={statusFilter === 'all'}
            onClick={() => handleFilterChange('all')}
            className={`rounded-full px-3 py-1 text-xs font-medium border ${
              statusFilter === 'all'
                ? 'border-indigo-600 bg-indigo-50 text-indigo-700'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            All agreements
          </button>
        </div>
      </div>

      {/* Tab Panel Body */}
      <div id={panelId} role="tabpanel" aria-label={`${activeRole} agreements`}>
        {loading && (
          <div
            role="status"
            aria-busy="true"
            data-testid="inbox-loading"
            className="space-y-3 py-4"
          >
            <p className="text-sm text-slate-600">Loading {activeRole} agreements...</p>
            <div className="h-16 rounded-xl bg-slate-100 animate-pulse" aria-hidden="true" />
            <div className="h-16 rounded-xl bg-slate-100 animate-pulse" aria-hidden="true" />
          </div>
        )}

        {!loading && error && (
          <div
            role="alert"
            data-testid="inbox-error"
            className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900 space-y-2"
          >
            <p className="font-medium">Unable to load {activeRole} inbox</p>
            <p className="text-xs text-rose-800">{error.message}</p>
            <div className="flex flex-wrap gap-2 pt-1">
              {error.code === 'STALE_CURSOR' ? (
                <button
                  type="button"
                  onClick={handleRefresh}
                  className="rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-800"
                >
                  Reset to page 1
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setRefreshNonce((n) => n + 1)}
                  className="rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-800"
                >
                  Retry
                </button>
              )}
            </div>
          </div>
        )}

        {!loading && !error && items.length === 0 && (
          <div
            data-testid="inbox-empty"
            className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-sm text-slate-600"
          >
            {getRoleEmptyMessage(activeRole, statusFilter)}
          </div>
        )}

        {!loading && !error && items.length > 0 && (
          <ul data-testid="inbox-agreement-list" className="divide-y divide-slate-200">
            {items.map((item) => {
              const nextAction = deriveNextAction(item);
              const itemFreshness = deriveFreshnessMeta(
                item.freshness,
                item.lastSyncedAt,
                item.staleReason,
              );

              return (
                <li
                  key={item.pactId}
                  data-testid={`inbox-row-${item.pactId}`}
                  className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-slate-900 truncate">{item.title}</span>
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                        {formatInboxStatusLabel(item.status)}
                      </span>
                      <span
                        data-testid={`row-freshness-${item.pactId}`}
                        className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${FRESHNESS_TONE_CLASSES[itemFreshness.tone]}`}
                      >
                        {itemFreshness.label}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                      <span className="font-mono">{item.pactId}</span>
                      <span>
                        {item.role === 'buyer' ? 'Seller' : 'Buyer'}:{' '}
                        <span className="font-mono" title={item.counterpartyAddress}>
                          {truncateAddress(item.counterpartyAddress)}
                        </span>
                      </span>
                      <span className="font-medium text-slate-700">
                        {formatInboxAmount(item.amountStroops, item.assetCode)}
                      </span>
                      {item.dueAt && <span>Due: {item.dueAt}</span>}
                    </div>

                    <p className="text-xs text-slate-600">{nextAction.description}</p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onSelectAgreement?.(item, nextAction)}
                      className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
                        nextAction.urgency === 'action_required'
                          ? 'bg-indigo-600 text-white hover:bg-indigo-700'
                          : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {nextAction.label}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Stable Keyset Pagination Footer */}
      {!error && pageData && pageData.totalCount > 0 && (
        <nav
          aria-label="Inbox pagination"
          className="flex flex-col gap-2 border-t border-slate-200 pt-3 text-xs text-slate-600 sm:flex-row sm:items-center sm:justify-between"
        >
          <span data-testid="inbox-page-indicator">
            Page {currentPageNumber} of {totalPages} ({pageData.totalCount} total)
          </span>
          <div className="inline-flex items-center gap-2">
            <button
              type="button"
              onClick={handlePrevPage}
              disabled={currentPagination.pageIndex <= 0 || loading}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              Previous
            </button>
            <button
              type="button"
              onClick={handleNextPage}
              disabled={!pageData.nextCursor || loading}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </nav>
      )}
    </section>
  );
}
