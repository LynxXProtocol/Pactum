import { Request, Response, Router } from 'express';
import { z } from 'zod';
import {
  AuthService,
  STELLAR_ADDRESS_REGEX,
  getSubjectAddresses,
  handleAuthError,
  requireAuth,
} from '../../auth';
import { PactError, PactForbiddenError } from './types';
import { logger } from '../../logger/logger';
import pool from '../../db/timescale';

/**
 * Audited dispute-operator case queries (PACT-087).
 *
 * Gives the resolver only the information needed to act on eligible dispute cases,
 * enforcing conflict-of-interest checks and logging all access attempts.
 *
 * Access rules:
 * - Only authenticated resolvers may list cases assigned to them
 * - Conflict-of-interest check: resolver cannot be buyer or seller on the same pact
 * - All access attempts are audited with timestamp, resolver address, and pact IDs
 *
 * Dependencies:
 * - PACT-070: authenticated object-level authorization
 * - PACT-081: dispute state and resolver assignment tracking
 */

export interface DisputeCaseAuditEntry {
  at: string;
  action: 'cases_queried' | 'case_accessed' | 'access_denied';
  resolverId: string;
  pactId?: string;
  reason?: string;
}

export interface DisputeCase {
  pactId: string;
  status: string;
  seller: string;
  buyer: string;
  resolver: string;
  disputeOpenedAt: string | null;
  terms: {
    title: string;
    description: string;
    amountMinor: number;
    currency: string;
    dueAt: string;
  };
  currentVersion: number;
  acceptedVersion: number | null;
}

export interface DisputeCasesResponse {
  cases: DisputeCase[];
  total: number;
}

const disputeCaseQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

function handleDisputeCaseError(res: Response, error: unknown): boolean {
  if (handleAuthError(res, error)) return true;
  if (error instanceof PactError) {
    res.status(error.statusCode).json({
      error: error.code,
      message: error.message,
    });
    return true;
  }
  return false;
}

/**
 * Audit dispute case access attempts.
 */
function auditDisputeAccess(entry: Omit<DisputeCaseAuditEntry, 'at'>): void {
  logger.info('Dispute case access', {
    ...entry,
    at: new Date().toISOString(),
    module: 'disputeCases',
  });
}

/**
 * Check for conflict of interest: resolver must not be buyer or seller on the pact.
 */
function hasConflictOfInterest(
  resolverAddresses: string[],
  buyer: string | null,
  seller: string,
): boolean {
  const parties = [buyer, seller].filter((p): p is string => p !== null);
  return resolverAddresses.some((addr) => parties.includes(addr));
}

export function createDisputeCasesRouter(
  authService: AuthService,
  database: { query: (sql: string, params: unknown[]) => Promise<{ rows: any[] }> } = pool,
): Router {
  const router = Router();
  const authenticate = requireAuth(authService);

  /**
   * GET /pacts/dispute-cases
   *
   * List eligible dispute cases assigned to the authenticated resolver.
   * Enforces conflict-of-interest checks and audits all access.
   */
  router.get('/', authenticate, async (req: Request, res: Response): Promise<void> => {
    const parsed = disputeCaseQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({
        error: 'BAD_REQUEST',
        message: 'Invalid dispute case query parameters',
        details: parsed.error.issues,
      });
      return;
    }

    const { limit, offset } = parsed.data;
    const resolverAddresses = getSubjectAddresses(req.auth!);

    try {
      // Query pacts where authenticated user is the assigned resolver
      // For now, we'll look for pacts in a state that implies dispute:
      // status could be 'frozen' or we need a dispute tracking mechanism.
      //
      // Since the schema doesn't have explicit dispute state yet, we'll
      // check for pacts where the resolver is assigned and status suggests
      // an active dispute scenario (e.g., status = 'frozen' or 'disputed').
      //
      // Note: This assumes dispute state tracking exists or will be added.
      // The resolver field being non-null and status being appropriate indicates
      // a dispute case.

      const countResult = await database.query(
        `SELECT COUNT(*) as total
         FROM pacts
         WHERE resolver = ANY($1)
           AND resolver IS NOT NULL
           AND status IN ('frozen', 'accepted')`,
        [resolverAddresses],
      );

      const total = parseInt(countResult.rows[0]?.total ?? '0', 10);

      if (total === 0) {
        auditDisputeAccess({
          action: 'cases_queried',
          resolverId: req.auth!.primaryAddress,
        });

        res.status(200).json({
          cases: [],
          total: 0,
        });
        return;
      }

      const casesResult = await database.query(
        `SELECT
           id,
           seller,
           buyer,
           resolver,
           status,
           current_version as "currentVersion",
           accepted_version as "acceptedVersion",
           terms,
           created_at as "createdAt",
           updated_at as "updatedAt",
           accepted_at as "acceptedAt"
         FROM pacts
         WHERE resolver = ANY($1)
           AND resolver IS NOT NULL
           AND status IN ('frozen', 'accepted')
         ORDER BY updated_at DESC
         LIMIT $2 OFFSET $3`,
        [resolverAddresses, limit, offset],
      );

      // Filter out cases with conflict of interest
      const eligibleCases: DisputeCase[] = [];
      const conflictCases: string[] = [];

      for (const row of casesResult.rows) {
        if (hasConflictOfInterest(resolverAddresses, row.buyer, row.seller)) {
          conflictCases.push(row.id);
          auditDisputeAccess({
            action: 'access_denied',
            resolverId: req.auth!.primaryAddress,
            pactId: row.id,
            reason: 'conflict_of_interest',
          });
          continue;
        }

        eligibleCases.push({
          pactId: row.id,
          status: row.status,
          seller: row.seller,
          buyer: row.buyer,
          resolver: row.resolver,
          disputeOpenedAt: row.acceptedAt, // Using accepted_at as proxy for dispute opened
          terms: {
            title: row.terms.title,
            description: row.terms.description,
            amountMinor: row.terms.amountMinor,
            currency: row.terms.currency,
            dueAt: row.terms.dueAt,
          },
          currentVersion: row.currentVersion,
          acceptedVersion: row.acceptedVersion,
        });
      }

      auditDisputeAccess({
        action: 'cases_queried',
        resolverId: req.auth!.primaryAddress,
      });

      res.status(200).json({
        cases: eligibleCases,
        total: eligibleCases.length,
      });
    } catch (error) {
      if (handleDisputeCaseError(res, error)) return;
      logger.error('Failed to query dispute cases', error, {
        resolver: req.auth!.primaryAddress,
      });
      res.status(500).json({
        error: 'INTERNAL_ERROR',
        message: 'Failed to query dispute cases',
      });
    }
  });

  /**
   * GET /pacts/dispute-cases/:pactId
   *
   * Fetch a single dispute case by pact ID, enforcing resolver authorization
   * and conflict-of-interest checks.
   */
  router.get('/:pactId', authenticate, async (req: Request, res: Response): Promise<void> => {
    const pactId = String(req.params.pactId ?? '');
    const resolverAddresses = getSubjectAddresses(req.auth!);

    try {
      const result = await database.query(
        `SELECT
           id,
           seller,
           buyer,
           resolver,
           status,
           current_version as "currentVersion",
           accepted_version as "acceptedVersion",
           terms,
           created_at as "createdAt",
           updated_at as "updatedAt",
           accepted_at as "acceptedAt"
         FROM pacts
         WHERE id = $1`,
        [pactId],
      );

      if (result.rows.length === 0) {
        auditDisputeAccess({
          action: 'access_denied',
          resolverId: req.auth!.primaryAddress,
          pactId,
          reason: 'pact_not_found',
        });
        res.status(404).json({
          error: 'PACT_NOT_FOUND',
          message: 'Pact not found',
        });
        return;
      }

      const row = result.rows[0];

      // Check if authenticated user is the assigned resolver
      if (!resolverAddresses.includes(row.resolver)) {
        auditDisputeAccess({
          action: 'access_denied',
          resolverId: req.auth!.primaryAddress,
          pactId,
          reason: 'not_assigned_resolver',
        });
        throw new PactForbiddenError(
          'FORBIDDEN',
          'Only the assigned resolver may access this dispute case',
        );
      }

      // Check for conflict of interest
      if (hasConflictOfInterest(resolverAddresses, row.buyer, row.seller)) {
        auditDisputeAccess({
          action: 'access_denied',
          resolverId: req.auth!.primaryAddress,
          pactId,
          reason: 'conflict_of_interest',
        });
        throw new PactForbiddenError(
          'CONFLICT_OF_INTEREST',
          'Resolver has conflict of interest on this pact',
        );
      }

      auditDisputeAccess({
        action: 'case_accessed',
        resolverId: req.auth!.primaryAddress,
        pactId,
      });

      const disputeCase: DisputeCase = {
        pactId: row.id,
        status: row.status,
        seller: row.seller,
        buyer: row.buyer,
        resolver: row.resolver,
        disputeOpenedAt: row.acceptedAt,
        terms: {
          title: row.terms.title,
          description: row.terms.description,
          amountMinor: row.terms.amountMinor,
          currency: row.terms.currency,
          dueAt: row.terms.dueAt,
        },
        currentVersion: row.currentVersion,
        acceptedVersion: row.acceptedVersion,
      };

      res.status(200).json(disputeCase);
    } catch (error) {
      if (handleDisputeCaseError(res, error)) return;
      logger.error('Failed to fetch dispute case', error, {
        pactId,
        resolver: req.auth!.primaryAddress,
      });
      res.status(500).json({
        error: 'INTERNAL_ERROR',
        message: 'Failed to fetch dispute case',
      });
    }
  });

  return router;
}
