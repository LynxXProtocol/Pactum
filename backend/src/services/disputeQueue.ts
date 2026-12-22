/**
 * Operational dispute queue and escalation alerts (PACT-139, issue #463).
 *
 * Disputes used to be resolvable only by manual database intervention:
 * nothing listed them in priority order, nothing assigned them, and a
 * critical dispute nobody picked up sat silently. This queue is the
 * operator-facing work list:
 *
 * - `enqueue` is idempotent by dispute id, so indexer replays and retried
 *   requests cannot duplicate a dispute.
 * - Only allowlisted operators may assign/resolve; everyone else fails
 *   closed. Assignment is idempotent for the same operator.
 * - `sweep(now)` escalates unattended disputes past their severity
 *   threshold and emits an alert per escalation (then re-alerts on an
 *   interval until attended). Alert payloads carry ids, severity and age
 *   only — never claim contents, evidence, or personal data.
 *
 * The queue is storage-agnostic (in-memory here; the same interface backs
 * a persisted store) and clock-injected so escalation timing is testable.
 * LIMITATION: this in-memory implementation is not durable — a restart
 * loses assignments, audit history and acknowledged alerts. It must not be
 * the sole owner of operator follow-up until backed by a persisted store;
 * re-enqueue from the indexer rebuilds open disputes after a restart.
 */

export type DisputeSeverity = 'critical' | 'high' | 'normal' | 'low';
export type DisputeQueueStatus = 'queued' | 'assigned' | 'escalated' | 'resolved';

export interface DisputeQueueItem {
  disputeId: string;
  pactId: string;
  severity: DisputeSeverity;
  openedAt: number;
  status: DisputeQueueStatus;
  assignee?: string;
  assignedAt?: number;
  escalatedAt?: number;
  lastAlertAt?: number;
  resolvedAt?: number;
  resolvedBy?: string;
  /** Append-only transition history (assign/reassign/resolve/escalate). */
  history: DisputeAuditEntry[];
}

export interface DisputeAuditEntry {
  action: 'enqueued' | 'assigned' | 'reassigned' | 'resolved' | 'escalated';
  actor?: string;
  at: number;
}

export interface EscalationAlert {
  disputeId: string;
  pactId: string;
  severity: DisputeSeverity;
  /** How long the dispute has been unattended, in milliseconds. */
  ageMs: number;
  /** The threshold that was crossed, in milliseconds. */
  thresholdMs: number;
  escalatedAt: number;
}

export interface DisputeQueueOptions {
  /** Operator ids allowed to assign/resolve. Empty means nobody (fail closed). */
  operators: string[];
  /** Unattended age at which each severity escalates. */
  escalationThresholdMs?: Partial<Record<DisputeSeverity, number>>;
  /** Minimum gap between repeat alerts for the same escalated dispute. */
  realertIntervalMs?: number;
  /** Alert sink (pager, chat webhook, ...). Sync and async errors are swallowed per alert. */
  onAlert?: (alert: EscalationAlert) => void | Promise<void>;
  /**
   * How long an assignment may sit unresolved before sweep escalates it as
   * stalled (assignee unavailable/conflicted). Default: severity threshold.
   */
  assignmentStallMs?: Partial<Record<DisputeSeverity, number>>;
  now?: () => number;
}

export class DisputeQueueError extends Error {
  constructor(
    readonly code: 'FORBIDDEN' | 'NOT_FOUND' | 'INVALID_STATE' | 'VALIDATION',
    message: string,
  ) {
    super(message);
    this.name = 'DisputeQueueError';
  }
}

const SEVERITY_RANK: Record<DisputeSeverity, number> = {
  critical: 0,
  high: 1,
  normal: 2,
  low: 3,
};

const DEFAULT_THRESHOLDS: Record<DisputeSeverity, number> = {
  critical: 15 * 60_000, // 15 minutes unattended
  high: 60 * 60_000, // 1 hour
  normal: 24 * 60 * 60_000, // 1 day
  low: 72 * 60 * 60_000, // 3 days
};

export class DisputeQueue {
  readonly #operators: Set<string>;
  readonly #thresholds: Record<DisputeSeverity, number>;
  readonly #realertIntervalMs: number;
  readonly #onAlert?: (alert: EscalationAlert) => void | Promise<void>;
  readonly #assignmentStallMs: Partial<Record<DisputeSeverity, number>>;
  readonly #now: () => number;
  readonly #items = new Map<string, DisputeQueueItem>();

  constructor(options: DisputeQueueOptions) {
    this.#operators = new Set(options.operators);
    this.#thresholds = { ...DEFAULT_THRESHOLDS, ...options.escalationThresholdMs };
    this.#realertIntervalMs = options.realertIntervalMs ?? 30 * 60_000;
    this.#onAlert = options.onAlert;
    this.#assignmentStallMs = options.assignmentStallMs ?? {};
    this.#now = options.now ?? Date.now;
  }

  /**
   * Add a dispute to the queue. Idempotent: re-enqueueing the same dispute
   * id returns the existing item unchanged (indexer replays are safe).
   */
  enqueue(input: {
    disputeId: string;
    pactId: string;
    severity: DisputeSeverity;
    openedAt?: number;
  }): DisputeQueueItem {
    if (!input.disputeId || !input.pactId) {
      throw new DisputeQueueError('VALIDATION', 'disputeId and pactId are required');
    }
    if (!(input.severity in SEVERITY_RANK)) {
      throw new DisputeQueueError('VALIDATION', `Unknown severity: ${input.severity}`);
    }
    const existing = this.#items.get(input.disputeId);
    if (existing) return { ...existing, history: [...existing.history] };
    const item: DisputeQueueItem = {
      disputeId: input.disputeId,
      pactId: input.pactId,
      severity: input.severity,
      openedAt: input.openedAt ?? this.#now(),
      status: 'queued',
      history: [{ action: 'enqueued', at: this.#now() }],
    };
    this.#items.set(item.disputeId, item);
    return { ...item, history: [...item.history] };
  }

  /** Open disputes in operator priority order: severity, then oldest first. */
  listOpen(): DisputeQueueItem[] {
    return [...this.#items.values()]
      .filter((i) => i.status !== 'resolved')
      .sort(
        (a, b) =>
          SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.openedAt - b.openedAt,
      )
      .map((i) => ({ ...i, history: [...i.history] }));
  }

  get(disputeId: string): DisputeQueueItem | undefined {
    const item = this.#items.get(disputeId);
    return item ? { ...item } : undefined;
  }

  /**
   * Assign a dispute to an operator. Only allowlisted operators may take
   * work; re-assigning to the same operator is a no-op (idempotent retry).
   */
  assign(disputeId: string, operatorId: string): DisputeQueueItem {
    this.#assertOperator(operatorId);
    const item = this.#mustFind(disputeId);
    if (item.status === 'resolved') {
      throw new DisputeQueueError('INVALID_STATE', `Dispute ${disputeId} is already resolved`);
    }
    if (item.assignee === operatorId && item.status === 'assigned') {
      return { ...item, history: [...item.history] };
    }
    const reassignment = item.assignee !== undefined && item.assignee !== operatorId;
    item.assignee = operatorId;
    item.assignedAt = this.#now();
    item.status = 'assigned';
    item.history.push({
      action: reassignment ? 'reassigned' : 'assigned',
      actor: operatorId,
      at: item.assignedAt,
    });
    return { ...item, history: [...item.history] };
  }

  /** Mark a dispute resolved. Only the assignee (or any operator if unassigned). */
  resolve(disputeId: string, operatorId: string): DisputeQueueItem {
    this.#assertOperator(operatorId);
    const item = this.#mustFind(disputeId);
    if (item.status === 'resolved') return { ...item, history: [...item.history] }; // idempotent
    if (item.assignee && item.assignee !== operatorId) {
      throw new DisputeQueueError(
        'FORBIDDEN',
        `Dispute ${disputeId} is assigned to another operator`,
      );
    }
    item.status = 'resolved';
    item.resolvedAt = this.#now();
    item.resolvedBy = operatorId;
    item.history.push({ action: 'resolved', actor: operatorId, at: item.resolvedAt });
    return { ...item, history: [...item.history] };
  }

  /**
   * Escalate every unattended dispute past its severity threshold and emit
   * alerts (first escalation, then re-alerts on the configured interval).
   * Resolved disputes never escalate. Assigned disputes escalate when the
   * assignment stalls past its deadline. Returns the alerts sent.
   */
  sweep(now: number = this.#now()): EscalationAlert[] {
    const alerts: EscalationAlert[] = [];
    for (const item of this.#items.values()) {
      if (item.status === 'resolved') continue;
      const thresholdMs = this.#thresholds[item.severity];
      const ageMs = now - item.openedAt;
      if (item.status === 'assigned') {
        const stallMs = this.#assignmentStallMs[item.severity] ?? thresholdMs;
        const assignedForMs = now - (item.assignedAt ?? item.openedAt);
        if (assignedForMs < stallMs) continue;
        // Stalled assignment: fall through to escalation below.
      } else if (ageMs < thresholdMs) {
        continue;
      }
      const firstEscalation = item.status !== 'escalated';
      const realertDue =
        item.lastAlertAt !== undefined && now - item.lastAlertAt >= this.#realertIntervalMs;
      if (!firstEscalation && !realertDue) continue;
      item.status = 'escalated';
      item.escalatedAt ??= now;
      if (firstEscalation) item.history.push({ action: 'escalated', at: now });
      item.lastAlertAt = now;
      const alert: EscalationAlert = {
        disputeId: item.disputeId,
        pactId: item.pactId,
        severity: item.severity,
        ageMs,
        thresholdMs,
        escalatedAt: now,
      };
      alerts.push(alert);
      try {
        const maybePromise = this.#onAlert?.(alert);
        if (maybePromise && typeof maybePromise.catch === 'function') {
          maybePromise.catch(() => {
            // Async alert-sink failure must not crash the worker.
          });
        }
      } catch {
        // A broken alert sink must not stop the sweep or lose the escalation.
      }
    }
    return alerts;
  }

  #assertOperator(operatorId: string): void {
    if (!operatorId || !this.#operators.has(operatorId)) {
      throw new DisputeQueueError('FORBIDDEN', 'Operator is not authorized for the dispute queue');
    }
  }

  #mustFind(disputeId: string): DisputeQueueItem {
    const item = this.#items.get(disputeId);
    if (!item) throw new DisputeQueueError('NOT_FOUND', `Unknown dispute: ${disputeId}`);
    return item;
  }
}
