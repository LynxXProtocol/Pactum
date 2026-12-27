import { isPactId, type PactFundingState } from '@pactum/domain';
import type { AuthenticatedSubject } from '../../auth/types';
import { LedgerEvent } from '../types';
import { decodeCanonicalPaymentEvent } from './decoder';
import { ApplyPaymentEventResult, PaymentProjectionStore } from './store';
import {
  PaymentEventDecodeError,
  PaymentProjectionAuthError,
  PaymentProjectionRecord,
} from './types';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PactParticipantRecord {
  readonly id: string;
  readonly seller: string;
  readonly buyer: string | null;
  readonly resolver: string | null;
}

export interface PactParticipantLookup {
  getParticipants(pactId: string): Promise<PactParticipantRecord | null>;
}

export interface AuthorizedIndexerCaller {
  readonly role: 'indexer_worker';
  readonly serviceId: string;
}

export interface SanitizedPaymentStatusView {
  readonly pactId: string;
  readonly paymentState: PactFundingState;
  readonly escrowStatus: string;
  readonly lastEventLedger: number;
  readonly updatedAt: string;
}

function isValidPactReference(pactId: unknown): pactId is string {
  if (typeof pactId !== 'string') return false;
  const trimmed = pactId.trim();
  return isPactId(trimmed) || UUID_PATTERN.test(trimmed);
}

function subjectAddresses(subject: AuthenticatedSubject): Set<string> {
  return new Set([subject.primaryAddress, ...subject.linkedAddresses]);
}

function isParticipant(
  subject: AuthenticatedSubject,
  pact: PactParticipantRecord,
): boolean {
  const addresses = subjectAddresses(subject);
  if (addresses.has(pact.seller)) return true;
  if (pact.buyer && addresses.has(pact.buyer)) return true;
  if (pact.resolver && addresses.has(pact.resolver)) return true;
  return false;
}

/**
 * Service boundary for reading and projecting Pact payment state.
 *
 * Enforces:
 * - Caller authentication and pact-participant authorization for reads.
 * - Explicit indexer-worker authorization for projection writes.
 * - Strict pact-reference validation before accessing persistence.
 * - Redacted views and diagnostics (never logs amounts, terms, or addresses).
 */
export class PaymentProjectionService {
  constructor(
    private readonly store: PaymentProjectionStore,
    private readonly pacts: PactParticipantLookup,
  ) {}

  async getPaymentStatus(
    subject: AuthenticatedSubject | null | undefined,
    pactId: string,
  ): Promise<SanitizedPaymentStatusView | null> {
    if (!subject || !subject.primaryAddress) {
      throw new PaymentProjectionAuthError(401, 'UNAUTHORIZED', 'Authentication required.');
    }
    if (!isValidPactReference(pactId)) {
      throw new PaymentEventDecodeError('INVALID_PACT_REFERENCE', 'Invalid pact reference.');
    }

    const pact = await this.pacts.getParticipants(pactId);
    if (!pact) {
      throw new PaymentProjectionAuthError(404, 'PACT_NOT_FOUND', 'Pact not found.');
    }
    if (!isParticipant(subject, pact)) {
      throw new PaymentProjectionAuthError(
        403,
        'FORBIDDEN',
        'Caller is not authorized to access this pact.',
      );
    }

    const projection = await this.store.getProjection(pactId);
    if (!projection) return null;

    return {
      pactId: projection.pactId,
      paymentState: projection.paymentState,
      escrowStatus: projection.escrowStatus,
      lastEventLedger: projection.lastEventLedger,
      updatedAt: projection.updatedAt,
    };
  }

  async projectConfirmedEvent(
    caller: AuthorizedIndexerCaller | null | undefined,
    event: LedgerEvent,
    context: { ledgerSequence: number; ledgerHash?: string; txHash?: string; confirmed?: boolean },
  ): Promise<ApplyPaymentEventResult> {
    if (!caller || caller.role !== 'indexer_worker' || !caller.serviceId.trim()) {
      throw new PaymentProjectionAuthError(
        403,
        'FORBIDDEN',
        'Only authorized indexer workers may project confirmed payment events.',
      );
    }

    const decoded = await decodeCanonicalPaymentEvent(event, context);
    const pact = await this.pacts.getParticipants(decoded.pactId);
    if (!pact) {
      throw new PaymentProjectionAuthError(
        404,
        'PACT_NOT_FOUND',
        `Cannot project event for unknown pact ${decoded.pactId}.`,
      );
    }

    return this.store.applyEvent(decoded);
  }
}

/**
 * Adapter for `PactInboxProjectionProvider` (`backend/src/routes/pacts/inbox.ts`).
 * Reads persisted payment state when available and falls back to the provided
 * conservative default when no confirmed escrow event has been projected yet.
 */
export function createProjectedPaymentStatusLookup(
  store: Pick<PaymentProjectionStore, 'getProjection'>,
): {
  getPaymentState(pactId: string, fallback: PactFundingState): Promise<PactFundingState>;
  getProjection(pactId: string): Promise<PaymentProjectionRecord | null>;
} {
  return {
    async getPaymentState(pactId: string, fallback: PactFundingState): Promise<PactFundingState> {
      const projected = await store.getProjection(pactId);
      return projected ? projected.paymentState : fallback;
    },
    getProjection(pactId: string): Promise<PaymentProjectionRecord | null> {
      return store.getProjection(pactId);
    },
  };
}
