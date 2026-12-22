import { Request, Response, Router } from 'express';
import { z } from 'zod';
import {
  AuthService,
  STELLAR_ADDRESS_REGEX,
  assertPactAccess,
  getSubjectAddresses,
  handleAuthError,
  requireAuth,
} from '../../auth';
import logger from '../../logger/logger';
import {
  PACT_INBOX_DEFAULT_MAX_FRESHNESS_AGE_SECONDS,
  PactInboxAsOfProvider,
  PactInboxProjectionProvider,
  pactInboxQuerySchema,
  queryPactInbox,
} from './inbox';
import { assertRoleChangeAllowed, PactStore } from './store';
import { PactDisputeService, type ResolverCaseAccessAuditEntry } from './disputes';
import { pactTermsSchema } from './terms';
import { PactError, PactTerms, PactValidationError } from './types';

const createDraftSchema = z.object({
  terms: pactTermsSchema,
  resolver: z.string().regex(STELLAR_ADDRESS_REGEX).nullable().optional(),
});

const updateDraftSchema = z.object({
  expectedVersion: z.number().int().positive(),
  terms: pactTermsSchema,
});

const createInvitationSchema = z.object({
  expiresInSeconds: z
    .number()
    .int()
    .min(60)
    .max(60 * 60 * 24 * 30)
    .default(86400),
  intendedBuyer: z.string().regex(STELLAR_ADDRESS_REGEX).nullable().optional(),
});

const acceptInvitationSchema = z.object({
  expectedVersion: z.number().int().positive().optional(),
});

const changeRoleSchema = z.object({
  targetRole: z.enum(['buyer', 'seller', 'resolver']),
  newAddress: z.string().regex(STELLAR_ADDRESS_REGEX),
  challengeId: z.string().min(1).optional(),
  signature: z.string().min(1).optional(),
});

const openDisputeSchema = z.object({
  reason: z.string().min(1).max(2000),
  feeRecipient: z.string().regex(STELLAR_ADDRESS_REGEX).nullable().optional(),
  fixedFeeMinor: z.number().int().nonnegative().optional(),
  idempotencyKey: z.string().min(1).max(128).optional(),
});

const submitEvidenceSchema = z.object({
  contentType: z.enum(['application/pdf', 'image/png', 'image/jpeg', 'text/plain']),
  contentBase64: z.string().min(1),
  idempotencyKey: z.string().min(1).max(128).optional(),
});

const appendRationaleSchema = z.object({
  rationaleSummary: z.string().min(1).max(4000),
  outcomeKind: z.enum(['note', 'paid', 'refunded', 'split_resolved', 'cancelled']).optional(),
  idempotencyKey: z.string().min(1).max(128).optional(),
});

const consentCancelSchema = z.object({
  expectedVersion: z.number().int().positive(),
  reasonDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/, 'reasonDigest must be a 64-char lowercase hex sha256'),
  idempotencyKey: z.string().min(1).max(128).optional(),
});

const executeCancelSchema = z.object({
  expectedVersion: z.number().int().positive(),
  reasonDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/, 'reasonDigest must be a 64-char lowercase hex sha256'),
  idempotencyKey: z.string().min(1).max(128).optional(),
});

const approveReleaseSchema = z.object({
  expectedVersion: z.number().int().positive(),
  revision: z.number().int().positive(),
  contentDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/i, 'contentDigest must be a 64-char hex sha256'),
  evidenceDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/i, 'evidenceDigest must be a 64-char hex sha256')
    .optional(),
  idempotencyKey: z.string().min(1).max(128).optional(),
});

const resolverAllocationSchema = z.object({
  sellerRecipient: z.string().regex(STELLAR_ADDRESS_REGEX),
  buyerRecipient: z.string().regex(STELLAR_ADDRESS_REGEX),
  sellerAmountMinor: z.number().int().nonnegative(),
  buyerAmountMinor: z.number().int().nonnegative(),
  fixedFeeMinor: z.number().int().nonnegative().optional(),
  feeRecipient: z.string().regex(STELLAR_ADDRESS_REGEX).nullable().optional(),
  rationaleSummary: z.string().min(1).max(4000),
  idempotencyKey: z.string().min(1).max(128).optional(),
});

function readIdempotencyKey(req: Request, bodyKey?: string): string | undefined {
  const headerVal = req.headers['idempotency-key'];
  const headerStr = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  return (typeof headerStr === 'string' && headerStr.trim()) || bodyKey;
}

function handlePactError(res: Response, error: unknown): boolean {
  if (handleAuthError(res, error)) return true;
  if (error instanceof PactError) {
    res.status(error.statusCode).json({
      error: error.code,
      message: error.message,
      ...(error instanceof PactValidationError && error.details !== undefined
        ? { details: error.details }
        : {}),
    });
    return true;
  }
  return false;
}

function parseVersionQuery(value: unknown): number | null {
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/u.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export interface PactsRouterOptions {
  inboxProjectionProvider?: PactInboxProjectionProvider;
  inboxAsOfProvider?: PactInboxAsOfProvider;
  now?: () => number;
  inboxFreshnessMaxAgeSeconds?: number;
  disputeService?: PactDisputeService;
  disputeAccessAudit?: (entry: ResolverCaseAccessAuditEntry) => void;
}

export function createPactsRouter(
  store: PactStore,
  authService: AuthService,
  configuration: PactsRouterOptions | PactDisputeService = {},

): Router {
  const router = Router();
  const authenticate = requireAuth(authService);
  const options = configuration instanceof PactDisputeService ? {} : configuration;
  const disputes =
    (configuration instanceof PactDisputeService ? configuration : options.disputeService) ??
    new PactDisputeService({
      pactStore: store,
      onAccessAudit:
        options.disputeAccessAudit ??
        ((entry) => logger.info('Resolver case access audit', { ...entry })),
    });

  // POST /pacts - Create a new draft pact as seller
  router.post('/', authenticate, async (req: Request, res: Response): Promise<void> => {
    const parsed = createDraftSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'BAD_REQUEST', details: parsed.error.issues });
      return;
    }

    try {
      const pact = await store.createDraft({
        seller: req.auth!.primaryAddress,
        terms: parsed.data.terms as PactTerms,
        resolver: parsed.data.resolver ?? null,
      });
      res.status(201).json(pact);
    } catch (error) {
      if (handlePactError(res, error)) return;
      res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to create pact draft' });
    }
  });

  // GET /pacts - Paginated inbox of pacts where authenticated subject is buyer, seller, or resolver
  router.get('/', authenticate, async (req: Request, res: Response): Promise<void> => {
    const parsed = pactInboxQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({
        error: 'BAD_REQUEST',
        message: 'Invalid pact inbox query',
        details: parsed.error.issues,
      });
      return;
    }

    try {
      const page = await queryPactInbox({
        store,
        addresses: getSubjectAddresses(req.auth!),
        query: parsed.data,
        projectionProvider: options.inboxProjectionProvider,
        asOfProvider: options.inboxAsOfProvider,
        now: options.now,
        maxFreshnessAgeSeconds:
          options.inboxFreshnessMaxAgeSeconds ?? PACT_INBOX_DEFAULT_MAX_FRESHNESS_AGE_SECONDS,
        // Pre-PACT-077 clients sent no query parameters and expected every
        // visible pact. Any explicit query parameter opts into the inbox page.
        legacyUnpaged: Object.keys(req.query).length === 0,
      });
      res.status(200).json(page);
    } catch (error) {
      if (handlePactError(res, error)) return;
      res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to list pacts' });
    }
  });

  // GET /pacts/disputes/cases - Active disputes assigned to the authenticated resolver
  router.get(
    '/disputes/cases',
    authenticate,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const cases = await disputes.listResolverCases({
          actorAddress: req.auth!.primaryAddress,
          actorAddresses: getSubjectAddresses(req.auth!),
        });
        res.status(200).json({ cases });
      } catch (error) {
        if (handlePactError(res, error)) return;
        res
          .status(500)
          .json({ error: 'INTERNAL_ERROR', message: 'Failed to query resolver cases' });
      }
    },
  );

  // GET /pacts/invitations/:token - Preview pinned version terms for a high-entropy invitation
  router.get(
    '/invitations/:token',
    authenticate,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const preview = await store.inspectInvitation({
          rawToken: String(req.params.token ?? ''),
          actorAddresses: getSubjectAddresses(req.auth!),
        });
        res.status(200).json(preview);
      } catch (error) {
        if (handlePactError(res, error)) return;
        res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to inspect invitation' });
      }
    },
  );

  // POST /pacts/invitations/:token/accept - Accept invitation and freeze pact version
  router.post(
    '/invitations/:token/accept',
    authenticate,
    async (req: Request, res: Response): Promise<void> => {
      const parsed = acceptInvitationSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'BAD_REQUEST', details: parsed.error.issues });
        return;
      }

      try {
        const pact = await store.acceptInvitation({
          rawToken: String(req.params.token ?? ''),
          buyerAddress: req.auth!.primaryAddress,
          actorAddresses: getSubjectAddresses(req.auth!),
          expectedVersion: parsed.data.expectedVersion,
        });
        res.status(200).json(pact);
      } catch (error) {
        if (handlePactError(res, error)) return;
        res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to accept invitation' });
      }
    },
  );

  // GET /pacts/:id - Fetch a pact (buyer/seller/resolver only)
  router.get('/:id', authenticate, async (req: Request, res: Response): Promise<void> => {
    try {
      const pact = await store.getPact(String(req.params.id ?? ''));
      if (!pact) {
        res.status(404).json({ error: 'PACT_NOT_FOUND', message: 'Pact not found' });
        return;
      }
      assertPactAccess(req.auth, {
        seller: pact.seller,
        buyer: pact.buyer,
        resolver: pact.resolver,
      });
      res.status(200).json(pact);
    } catch (error) {
      if (handlePactError(res, error)) return;
      res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to fetch pact' });
    }
  });

  // PATCH /pacts/:id - Update draft terms with optimistic version concurrency check
  router.patch('/:id', authenticate, async (req: Request, res: Response): Promise<void> => {
    const parsed = updateDraftSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'BAD_REQUEST', details: parsed.error.issues });
      return;
    }

    try {
      const updated = await store.updateDraft({
        pactId: String(req.params.id ?? ''),
        actorAddresses: getSubjectAddresses(req.auth!),
        expectedVersion: parsed.data.expectedVersion,
        terms: parsed.data.terms as PactTerms,
      });
      res.status(200).json(updated);
    } catch (error) {
      if (handlePactError(res, error)) return;
      res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to update pact draft' });
    }
  });

  // GET /pacts/:id/versions/compare?from=1&to=2 - Compare two pinned versions
  router.get(
    '/:id/versions/compare',
    authenticate,
    async (req: Request, res: Response): Promise<void> => {
      const fromVersion = parseVersionQuery(req.query.from ?? req.query.fromVersion);
      const toVersion = parseVersionQuery(req.query.to ?? req.query.toVersion);
      if (fromVersion === null || toVersion === null) {
        res.status(400).json({
          error: 'BAD_REQUEST',
          message: 'fromVersion and toVersion must be positive integers',
        });
        return;
      }

      try {
        const pact = await store.getPact(String(req.params.id ?? ''));
        if (!pact) {
          res.status(404).json({ error: 'PACT_NOT_FOUND', message: 'Pact not found' });
          return;
        }
        assertPactAccess(req.auth, {
          seller: pact.seller,
          buyer: pact.buyer,
          resolver: pact.resolver,
        });
        const comparison = await store.compareVersions({
          pactId: pact.id,
          fromVersion,
          toVersion,
          actorAddresses: getSubjectAddresses(req.auth!),
        });
        res.status(200).json(comparison);
      } catch (error) {
        if (handlePactError(res, error)) return;
        res.status(500).json({
          error: 'INTERNAL_ERROR',
          message: 'Failed to compare pact versions',
        });
      }
    },
  );

  // GET /pacts/:id/versions - List version history (buyer/seller/resolver only)
  router.get('/:id/versions', authenticate, async (req: Request, res: Response): Promise<void> => {
    try {
      const pact = await store.getPact(String(req.params.id ?? ''));
      if (!pact) {
        res.status(404).json({ error: 'PACT_NOT_FOUND', message: 'Pact not found' });
        return;
      }
      assertPactAccess(req.auth, {
        seller: pact.seller,
        buyer: pact.buyer,
        resolver: pact.resolver,
      });
      const versions = await store.listVersions(pact.id);
      res.status(200).json({ pactId: pact.id, versions });
    } catch (error) {
      if (handlePactError(res, error)) return;
      res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to list pact versions' });
    }
  });

  // POST /pacts/:id/invitations - Create high-entropy revocable invitation pinned to current version
  router.post(
    '/:id/invitations',
    authenticate,
    async (req: Request, res: Response): Promise<void> => {
      const parsed = createInvitationSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'BAD_REQUEST', details: parsed.error.issues });
        return;
      }

      try {
        const result = await store.createInvitation({
          pactId: String(req.params.id ?? ''),
          actorAddresses: getSubjectAddresses(req.auth!),
          createdBy: req.auth!.primaryAddress,
          expiresInSeconds: parsed.data.expiresInSeconds,
          intendedBuyer: parsed.data.intendedBuyer ?? null,
        });
        res.status(201).json(result);
      } catch (error) {
        if (handlePactError(res, error)) return;
        res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to create invitation' });
      }
    },
  );

  // GET /pacts/:id/invitations - List invitations (seller only, hashes stripped)
  router.get(
    '/:id/invitations',
    authenticate,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const invitations = await store.listInvitations(
          String(req.params.id ?? ''),
          getSubjectAddresses(req.auth!),
        );
        res.status(200).json({ invitations });
      } catch (error) {
        if (handlePactError(res, error)) return;
        res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to list invitations' });
      }
    },
  );

  // DELETE /pacts/:id/invitations/:invitationId - Revoke an unaccepted invitation
  router.delete(
    '/:id/invitations/:invitationId',
    authenticate,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const revoked = await store.revokeInvitation({
          pactId: String(req.params.id ?? ''),
          invitationId: String(req.params.invitationId ?? ''),
          actorAddresses: getSubjectAddresses(req.auth!),
        });
        res.status(200).json(revoked);
      } catch (error) {
        if (handlePactError(res, error)) return;
        res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to revoke invitation' });
      }
    },
  );

  // POST /pacts/:id/roles - Bind role changes to verified control (#495)
  router.post('/:id/roles', authenticate, async (req: Request, res: Response): Promise<void> => {
    const parsed = changeRoleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'BAD_REQUEST', details: parsed.error.issues });
      return;
    }

    try {
      const pact = await store.getPact(String(req.params.id ?? ''));
      if (!pact) {
        res.status(404).json({ error: 'PACT_NOT_FOUND', message: 'Pact not found' });
        return;
      }

      const actorAddresses = getSubjectAddresses(req.auth!);
      assertRoleChangeAllowed(pact, parsed.data.targetRole, actorAddresses);

      const verified = await authService.authorizeRoleChange(
        req.auth!,
        {
          seller: pact.seller,
          buyer: pact.buyer,
          resolver: pact.resolver,
        },
        {
          pactId: pact.id,
          targetRole: parsed.data.targetRole,
          newAddress: parsed.data.newAddress,
          challengeId: parsed.data.challengeId,
          signature: parsed.data.signature,
        },
      );

      const updated = await store.updateRole({
        pactId: pact.id,
        targetRole: parsed.data.targetRole,
        newAddress: verified.newAddress,
        actorAddresses,
      });

      res.status(200).json({ pact: updated, verifiedBy: verified.verifiedBy });
    } catch (error) {
      if (handlePactError(res, error)) return;
      res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to update pact role' });
    }
  });

  // ── Dispute Evidence & Resolver Command APIs (PACT-081 / #432) ─────────────

  // POST /pacts/:id/disputes/open - Open a dispute on an accepted pact (buyer or seller)
  router.post(
    '/:id/disputes/open',
    authenticate,
    async (req: Request, res: Response): Promise<void> => {
      const parsed = openDisputeSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'BAD_REQUEST', details: parsed.error.issues });
        return;
      }

      try {
        const result = await disputes.openDispute({
          pactId: String(req.params.id ?? ''),
          actorAddress: req.auth!.primaryAddress,
          actorAddresses: getSubjectAddresses(req.auth!),
          reason: parsed.data.reason,
          feeRecipient: parsed.data.feeRecipient ?? null,
          fixedFeeMinor: parsed.data.fixedFeeMinor,
          idempotencyKey: readIdempotencyKey(req, parsed.data.idempotencyKey),
        });
        res.status(result.duplicate ? 200 : 201).json({
          dispute: result.data,
          duplicate: result.duplicate,
        });
      } catch (error) {
        if (handlePactError(res, error)) return;
        res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to open dispute' });
      }
    },
  );

  // POST /pacts/:id/disputes/evidence - Participant evidence submission (buyer or seller only)
  router.post(
    '/:id/disputes/evidence',
    authenticate,
    async (req: Request, res: Response): Promise<void> => {
      const parsed = submitEvidenceSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'BAD_REQUEST', details: parsed.error.issues });
        return;
      }

      try {
        const result = await disputes.submitEvidence({
          pactId: String(req.params.id ?? ''),
          actorAddress: req.auth!.primaryAddress,
          actorAddresses: getSubjectAddresses(req.auth!),
          contentType: parsed.data.contentType,
          contentBase64: parsed.data.contentBase64,
          idempotencyKey: readIdempotencyKey(req, parsed.data.idempotencyKey),
        });
        res.status(result.duplicate ? 200 : 201).json({
          evidence: result.data,
          duplicate: result.duplicate,
        });
      } catch (error) {
        if (handlePactError(res, error)) return;
        res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to submit evidence' });
      }
    },
  );

  // GET /pacts/:id/disputes/evidence - List restricted evidence metadata
  router.get(
    '/:id/disputes/evidence',
    authenticate,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const items = await disputes.listEvidence({
          pactId: String(req.params.id ?? ''),
          actorAddresses: getSubjectAddresses(req.auth!),
        });
        res.status(200).json({ pactId: String(req.params.id ?? ''), items });
      } catch (error) {
        if (handlePactError(res, error)) return;
        res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to list evidence' });
      }
    },
  );

  // POST /pacts/:id/disputes/evidence/:evidenceId/read-token - Short-lived read token
  router.post(
    '/:id/disputes/evidence/:evidenceId/read-token',
    authenticate,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const token = await disputes.issueEvidenceReadToken({
          pactId: String(req.params.id ?? ''),
          evidenceId: String(req.params.evidenceId ?? ''),
          actorAddresses: getSubjectAddresses(req.auth!),
        });
        res.status(201).json(token);
      } catch (error) {
        if (handlePactError(res, error)) return;
        res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to issue read token' });
      }
    },
  );

  // POST /pacts/:id/disputes/rationales - Append immutable decision rationale (resolver only)
  router.post(
    '/:id/disputes/rationales',
    authenticate,
    async (req: Request, res: Response): Promise<void> => {
      const parsed = appendRationaleSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'BAD_REQUEST', details: parsed.error.issues });
        return;
      }

      try {
        const result = await disputes.appendRationale({
          pactId: String(req.params.id ?? ''),
          actorAddress: req.auth!.primaryAddress,
          actorAddresses: getSubjectAddresses(req.auth!),
          rationaleSummary: parsed.data.rationaleSummary,
          outcomeKind: parsed.data.outcomeKind,
          idempotencyKey: readIdempotencyKey(req, parsed.data.idempotencyKey),
        });
        res.status(result.duplicate ? 200 : 201).json({
          rationale: result.data,
          duplicate: result.duplicate,
        });
      } catch (error) {
        if (handlePactError(res, error)) return;
        res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to record rationale' });
      }
    },
  );

  // GET /pacts/:id/disputes/rationales - Read append-only decision rationale chain
  router.get(
    '/:id/disputes/rationales',
    authenticate,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const items = await disputes.listRationales({
          pactId: String(req.params.id ?? ''),
          actorAddresses: getSubjectAddresses(req.auth!),
        });
        res.status(200).json({ pactId: String(req.params.id ?? ''), items });
      } catch (error) {
        if (handlePactError(res, error)) return;
        res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to list rationales' });
      }
    },
  );

  // POST /pacts/:id/disputes/allocations - Execute resolver payout/refund allocation (resolver only)
  router.post(
    '/:id/disputes/allocations',
    authenticate,
    async (req: Request, res: Response): Promise<void> => {
      const parsed = resolverAllocationSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'BAD_REQUEST', details: parsed.error.issues });
        return;
      }

      try {
        const result = await disputes.executeResolverAllocation({
          pactId: String(req.params.id ?? ''),
          actorAddress: req.auth!.primaryAddress,
          actorAddresses: getSubjectAddresses(req.auth!),
          sellerRecipient: parsed.data.sellerRecipient,
          buyerRecipient: parsed.data.buyerRecipient,
          sellerAmountMinor: parsed.data.sellerAmountMinor,
          buyerAmountMinor: parsed.data.buyerAmountMinor,
          fixedFeeMinor: parsed.data.fixedFeeMinor,
          feeRecipient: parsed.data.feeRecipient ?? null,
          rationaleSummary: parsed.data.rationaleSummary,
          idempotencyKey: readIdempotencyKey(req, parsed.data.idempotencyKey),
        });
        res.status(result.duplicate ? 200 : 201).json({
          allocation: result.data,
          duplicate: result.duplicate,
        });
      } catch (error) {
        if (handlePactError(res, error)) return;
        res
          .status(500)
          .json({ error: 'INTERNAL_ERROR', message: 'Failed to execute resolver allocation' });
      }
    },
  );

  // GET /pacts/:id/disputes/allocations - Read finalized resolver allocation
  router.get(
    '/:id/disputes/allocations',
    authenticate,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const allocation = await disputes.getAllocation({
          pactId: String(req.params.id ?? ''),
          actorAddresses: getSubjectAddresses(req.auth!),
        });
        if (!allocation) {
          res
            .status(404)
            .json({ error: 'ALLOCATION_NOT_FOUND', message: 'No allocation recorded' });
          return;
        }
        res.status(200).json({ allocation });
      } catch (error) {
        if (handlePactError(res, error)) return;
        res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to fetch allocation' });
      }
    },
  );

  // POST /pacts/:id/commands/cancel/consent - Record buyer/seller cancellation consent (signing intent)
  router.post(
    '/:id/commands/cancel/consent',
    authenticate,
    async (req: Request, res: Response): Promise<void> => {
      const parsed = consentCancelSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'BAD_REQUEST', details: parsed.error.issues });
        return;
      }
      try {
        const pact = await store.getPact(String(req.params.id ?? ''));
        if (!pact) {
          res.status(404).json({ error: 'PACT_NOT_FOUND', message: 'Pact not found' });
          return;
        }
        const result = await store.recordCancelConsent({
          pactId: pact.id,
          actorAddress: req.auth!.primaryAddress,
          actorAddresses: getSubjectAddresses(req.auth!),
          expectedVersion: parsed.data.expectedVersion,
          reasonDigest: parsed.data.reasonDigest,
          idempotencyKey: readIdempotencyKey(req, parsed.data.idempotencyKey),
        });
        res.status(result.duplicate ? 200 : 201).json(result);
      } catch (error) {
        if (handlePactError(res, error)) return;
        res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to record cancellation consent' });
      }
    },
  );

  // POST /pacts/:id/commands/cancel/execute - Execute mutual cancellation (signing intent)
  router.post(
    '/:id/commands/cancel/execute',
    authenticate,
    async (req: Request, res: Response): Promise<void> => {
      const parsed = executeCancelSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'BAD_REQUEST', details: parsed.error.issues });
        return;
      }
      try {
        const pact = await store.getPact(String(req.params.id ?? ''));
        if (!pact) {
          res.status(404).json({ error: 'PACT_NOT_FOUND', message: 'Pact not found' });
          return;
        }
        const result = await store.executeMutualCancellation({
          pactId: pact.id,
          actorAddress: req.auth!.primaryAddress,
          actorAddresses: getSubjectAddresses(req.auth!),
          expectedVersion: parsed.data.expectedVersion,
          reasonDigest: parsed.data.reasonDigest,
          idempotencyKey: readIdempotencyKey(req, parsed.data.idempotencyKey),
        });
        res.status(result.duplicate ? 200 : 201).json(result);
      } catch (error) {
        if (handlePactError(res, error)) return;
        res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to execute mutual cancellation' });
      }
    },
  );

  // POST /pacts/:id/commands/approve-release - Buyer approval command returns client-signing intent
  router.post(
    '/:id/commands/approve-release',
    authenticate,
    async (req: Request, res: Response): Promise<void> => {
      const parsed = approveReleaseSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'BAD_REQUEST', details: parsed.error.issues });
        return;
      }
      try {
        const pact = await store.getPact(String(req.params.id ?? ''));
        if (!pact) {
          res.status(404).json({ error: 'PACT_NOT_FOUND', message: 'Pact not found' });
          return;
        }
        const result = await store.buildApproveReleaseIntent({
          pactId: pact.id,
          actorAddress: req.auth!.primaryAddress,
          actorAddresses: getSubjectAddresses(req.auth!),
          expectedVersion: parsed.data.expectedVersion,
          revision: parsed.data.revision,
          contentDigest: parsed.data.contentDigest,
          evidenceDigest: parsed.data.evidenceDigest ?? null,
          idempotencyKey: readIdempotencyKey(req, parsed.data.idempotencyKey),
        });
        res.status(result.duplicate ? 200 : 201).json(result);
      } catch (error) {
        if (handlePactError(res, error)) return;
        res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to build approval command intent' });
      }
    },
  );

  return router;
}
