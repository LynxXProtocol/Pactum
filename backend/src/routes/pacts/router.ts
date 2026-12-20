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
import {
  PACT_INBOX_DEFAULT_MAX_FRESHNESS_AGE_SECONDS,
  PactInboxAsOfProvider,
  PactInboxProjectionProvider,
  pactInboxQuerySchema,
  queryPactInbox,
} from './inbox';
import { assertRoleChangeAllowed, PactStore } from './store';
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
}

export function createPactsRouter(
  store: PactStore,
  authService: AuthService,
  options: PactsRouterOptions = {},
): Router {
  const router = Router();
  const authenticate = requireAuth(authService);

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

  return router;
}
