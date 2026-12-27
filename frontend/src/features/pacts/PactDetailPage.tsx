/**
 * PactDetailPage
 *
 * Shows the authoritative ledger record for a single pact alongside a
 * chronological event timeline that distinguishes:
 *   - work updates  (created / attested / disputed / resolved)
 *   - money movement (payment)
 *   - off-chain notifications (notification)
 *
 * Explicit states handled: wallet-disconnected, loading, empty, error,
 * stale (shown via refetch banner), and narrow-screen (responsive layout).
 *
 * No private terms or signing material is ever rendered.
 */

import { usePactDetail } from '@/hooks/usePactDetail'
import { usePactEvents } from '@/hooks/usePactEvents'
import type { PactEvent, PactEventKind, CommitmentStatus } from '@/lib/api'

// ─── helpers ─────────────────────────────────────────────────────────────────

/** Redacts a Stellar address to the first 4 + last 4 characters. */
function redactAddress(addr: string): string {
  if (addr.length <= 10) return addr
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`
}

function formatTimestamp(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return iso
  }
}

function statusBadgeClass(status: CommitmentStatus): string {
  switch (status) {
    case 'Fulfilled': return 'badge fulfilled'
    case 'Late':      return 'badge late'
    case 'Breached':  return 'badge breached'
    default:          return 'badge pending'
  }
}

/** Returns the CSS colour variable for a given event kind. */
function eventDotColor(kind: PactEventKind): string {
  switch (kind) {
    case 'created':      return 'var(--accent)'
    case 'attested':     return 'var(--green)'
    case 'disputed':     return 'var(--orange)'
    case 'resolved':     return 'var(--purple)'
    case 'payment':      return 'var(--green)'
    case 'notification': return 'var(--gray)'
  }
}

/** Returns the category label for a given event kind. */
function eventCategory(kind: PactEventKind): string {
  switch (kind) {
    case 'payment':      return 'Money movement'
    case 'notification': return 'Notification'
    default:             return 'Work update'
  }
}

/** Returns an accessible aria-label for the timeline dot. */
function eventAriaLabel(event: PactEvent): string {
  return `${eventCategory(event.kind)}: ${event.label} at ${formatTimestamp(event.timestamp)}`
}

// ─── sub-components ───────────────────────────────────────────────────────────

interface TimelineEventProps {
  event: PactEvent
  isLast: boolean
}

function TimelineEvent({ event, isLast }: TimelineEventProps) {
  const color = eventDotColor(event.kind)
  const shadow = `0 0 0 3px ${color}22`

  return (
    <div
      className="timeline-item"
      data-event-kind={event.kind}
      data-testid={`pact-event-${event.id}`}
      role="listitem"
      aria-label={eventAriaLabel(event)}
    >
      <div className="timeline-dot-wrap">
        <div
          className="timeline-dot"
          style={{ background: color, boxShadow: shadow }}
        />
        {!isLast && <div className="timeline-line" />}
      </div>

      <div className="timeline-body">
        <div className="timeline-label">{event.label}</div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '4px', alignItems: 'center' }}>
          {/* Category pill */}
          <span
            style={{
              fontSize: '11px',
              fontWeight: 600,
              padding: '2px 7px',
              borderRadius: 'var(--radius-full)',
              background: `${color}18`,
              color,
              textTransform: 'uppercase',
              letterSpacing: '0.04em',
            }}
          >
            {eventCategory(event.kind)}
          </span>

          {/* On-chain indicator */}
          {event.is_on_chain && (
            <span
              style={{
                fontSize: '11px',
                fontWeight: 500,
                padding: '2px 7px',
                borderRadius: 'var(--radius-full)',
                background: 'var(--green-bg)',
                color: 'var(--green)',
              }}
            >
              On-chain
            </span>
          )}
        </div>

        <div className="timeline-date" style={{ marginTop: '4px' }}>
          {formatTimestamp(event.timestamp)}
          {event.actor && (
            <span style={{ marginLeft: '8px', color: 'var(--text-tertiary)', fontFamily: 'monospace', fontSize: '11px' }}>
              {redactAddress(event.actor)}
            </span>
          )}
        </div>

        {event.ledger_ref && (
          <div
            style={{
              marginTop: '4px',
              fontSize: '11px',
              color: 'var(--text-tertiary)',
              fontFamily: 'monospace',
              wordBreak: 'break-all',
            }}
          >
            Ledger ref: {event.ledger_ref}
          </div>
        )}
      </div>
    </div>
  )
}

// ─── main component ───────────────────────────────────────────────────────────

export interface PactDetailPageProps {
  pactId: string | number | null
  onBack?: () => void
}

export function PactDetailPage({ pactId, onBack }: PactDetailPageProps) {
  const pactQuery  = usePactDetail(pactId)
  const eventsQuery = usePactEvents(pactId)

  // ── wallet disconnected / no ID selected ─────────────────────────────────
  if (pactId === null) {
    return (
      <div
        className="inline-alert info"
        data-testid="pact-detail-no-selection"
        style={{ margin: '24px 0' }}
      >
        Select a commitment from the list to view its details and event timeline.
      </div>
    )
  }

  // ── loading skeleton ──────────────────────────────────────────────────────
  if (pactQuery.isLoading) {
    return (
      <div data-testid="pact-detail-loading" aria-busy="true" aria-label="Loading pact details">
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', padding: '24px 0' }}>
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              style={{
                height: '64px',
                borderRadius: 'var(--radius-md)',
                background: 'var(--bg-tag)',
                animation: 'pulse 1.4s ease-in-out infinite',
              }}
            />
          ))}
        </div>
      </div>
    )
  }

  // ── fetch error ───────────────────────────────────────────────────────────
  if (pactQuery.isError || !pactQuery.data) {
    return (
      <div
        className="inline-alert warning"
        data-testid="pact-detail-error"
        role="alert"
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 2L1 14h14L8 2z" /><path d="M8 6v4M8 11.5v.5" />
        </svg>
        Failed to load pact #{pactId}. The commitment may not exist or the backend is unreachable.
        <button
          onClick={() => pactQuery.refetch()}
          className="btn btn-secondary btn-sm"
          style={{ marginLeft: '12px' }}
        >
          Retry
        </button>
      </div>
    )
  }

  const pact = pactQuery.data
  const isStale = pactQuery.isStale

  // ── success ───────────────────────────────────────────────────────────────
  return (
    <div data-testid="pact-detail-page">
      {/* Back navigation */}
      {onBack && (
        <button
          className="btn btn-ghost btn-sm"
          onClick={onBack}
          style={{ marginBottom: '16px' }}
          data-testid="pact-detail-back"
        >
          ← Back
        </button>
      )}

      {/* Stale data banner */}
      {isStale && (
        <div
          className="inline-alert info"
          data-testid="pact-detail-stale"
          style={{ marginBottom: '16px' }}
          role="status"
        >
          Showing cached data.
          <button
            onClick={() => { void pactQuery.refetch(); void eventsQuery.refetch() }}
            className="btn btn-ghost btn-sm"
            style={{ marginLeft: '8px' }}
          >
            Refresh
          </button>
        </div>
      )}

      <div
        className="two-col"
        style={{ gap: '16px' }}
      >
        {/* ── Left: Pact detail card ─────────────────────────────────────── */}
        <div className="card" data-testid="pact-detail-card">
          <div className="card-header">
            <div className="card-title">Pact #{pact.id}</div>
            <span className={statusBadgeClass(pact.status)}>
              <span className="badge-dot" />
              {pact.status}
            </span>
          </div>

          <div className="card-body" style={{ paddingTop: '14px' }}>
            <div className="detail-panel">
              <div className="detail-row">
                <span className="detail-key">Issuer</span>
                <span className="detail-val mono" style={{ fontSize: '12px', wordBreak: 'break-all' }}>
                  {pact.issuer}
                </span>
              </div>
              <div className="detail-row">
                <span className="detail-key">Counterparty</span>
                <span className="detail-val mono" style={{ fontSize: '12px', wordBreak: 'break-all' }}>
                  {pact.counterparty}
                </span>
              </div>
              <div className="detail-row">
                <span className="detail-key">Terms hash</span>
                <span className="detail-val mono" style={{ fontSize: '11px', wordBreak: 'break-all' }}>
                  {pact.terms_hash}
                </span>
              </div>
              <div className="detail-row">
                <span className="detail-key">Due date</span>
                <span className="detail-val">
                  {new Date(pact.due_at * 1000).toLocaleDateString(undefined, {
                    year: 'numeric', month: 'long', day: 'numeric'
                  })}
                </span>
              </div>
              {pact.outcome && (
                <div className="detail-row">
                  <span className="detail-key">Outcome</span>
                  <span className={statusBadgeClass(pact.outcome)}>
                    <span className="badge-dot" />
                    {pact.outcome}
                  </span>
                </div>
              )}
            </div>

            {/* Pending operations indicator */}
            {pact.status === 'Pending' && (
              <div
                className="inline-alert info"
                data-testid="pact-detail-pending-ops"
                style={{ marginTop: '14px' }}
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="8" cy="8" r="6" /><path d="M8 5v3l2 2" />
                </svg>
                Awaiting attestation. Either party may record the outcome after the due date.
              </div>
            )}
          </div>
        </div>

        {/* ── Right: Event timeline card ─────────────────────────────────── */}
        <div className="card" data-testid="pact-events-card">
          <div className="card-header">
            <div className="card-title">Event Timeline</div>
            {eventsQuery.isFetching && (
              <span style={{ fontSize: '12px', color: 'var(--text-tertiary)' }}>Refreshing…</span>
            )}
          </div>

          <div className="card-body" style={{ paddingTop: '14px' }}>
            {/* Legend */}
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: '8px',
                marginBottom: '16px',
              }}
              aria-label="Event category legend"
            >
              {([
                ['Work update',    'var(--accent)'],
                ['Money movement', 'var(--green)'],
                ['Notification',   'var(--gray)'],
              ] as [string, string][]).map(([label, color]) => (
                <span
                  key={label}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    fontSize: '12px',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <span
                    style={{
                      width: '8px',
                      height: '8px',
                      borderRadius: '50%',
                      background: color,
                      display: 'inline-block',
                    }}
                    aria-hidden="true"
                  />
                  {label}
                </span>
              ))}
            </div>

            {/* Events loading */}
            {eventsQuery.isLoading && (
              <div
                data-testid="pact-events-loading"
                aria-busy="true"
                aria-label="Loading events"
                style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}
              >
                {[1, 2].map((i) => (
                  <div
                    key={i}
                    style={{
                      height: '48px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-tag)',
                      animation: 'pulse 1.4s ease-in-out infinite',
                    }}
                  />
                ))}
              </div>
            )}

            {/* Events error */}
            {eventsQuery.isError && !eventsQuery.isLoading && (
              <div
                className="inline-alert warning"
                data-testid="pact-events-error"
                role="alert"
              >
                Could not load event timeline.
                <button
                  onClick={() => eventsQuery.refetch()}
                  className="btn btn-ghost btn-sm"
                  style={{ marginLeft: '8px' }}
                >
                  Retry
                </button>
              </div>
            )}

            {/* Empty state */}
            {!eventsQuery.isLoading && !eventsQuery.isError && eventsQuery.data?.length === 0 && (
              <div
                className="inline-alert info"
                data-testid="pact-events-empty"
              >
                No events recorded for this pact yet.
              </div>
            )}

            {/* Timeline */}
            {eventsQuery.data && eventsQuery.data.length > 0 && (
              <div
                className="timeline"
                data-testid="pact-events-timeline"
                role="list"
                aria-label="Pact event timeline"
              >
                {eventsQuery.data.map((event, index) => (
                  <TimelineEvent
                    key={event.id}
                    event={event}
                    isLast={index === eventsQuery.data!.length - 1}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
