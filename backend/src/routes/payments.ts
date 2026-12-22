import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { extractBearerToken, getSubjectAddresses } from '../auth/middleware';
import { AuthError, type AuthenticatedSubject } from '../auth/types';
import { AppError } from '../payments/errors';
import { MAX_EVIDENCE_PER_REVISION } from '../payments/evidenceReferences';
import { PaymentPactService, type ActorInput } from '../payments/service';
import { getCorrelationId } from '../logger/correlation';

const evidenceIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/, 'evidenceIds entries must be opaque evidence ids');

const submitDeliverySchema = z.object({
  expectedRevision: z.number().int().min(1),
  content: z.string().min(1, 'content is required'),
  /** Legacy inline evidence payload. */
  evidence: z.string().optional(),
  /** Ids of evidence the seller uploaded to this pact (PACT-075). */
  evidenceIds: z.array(evidenceIdSchema).min(1).max(MAX_EVIDENCE_PER_REVISION).optional(),
  idempotencyKey: z.string().min(1).max(128).optional(),
  declaredContentDigest: z
    .string()
    .regex(/^[0-9a-f]{64}$/i, 'declaredContentDigest must be a 64-char hex sha256')
    .optional(),
  declaredEvidenceDigest: z
    .string()
    .regex(/^[0-9a-f]{64}$/i, 'declaredEvidenceDigest must be a 64-char hex sha256')
    .optional(),
});

const approveDeliverySchema = z.object({
  contentDigest: z
    .string()
    .regex(/^[0-9a-f]{64}$/i, 'contentDigest must be a 64-char hex sha256'),
});

const openEscalationSchema = z.object({
  remedy: z.enum(['refund', 'dispute']).optional(),
});

function paramString(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

/** Verifies bearer session tokens (`AuthService` satisfies it). */
export interface PaymentsRouterAuth {
  authenticateToken(token: string): Promise<AuthenticatedSubject>;
}

export interface PaymentsRouterOptions {
  /**
   * When set, delivery routes require a bearer session and act only for the
   * addresses that session controls. `X-Actor-Address`, if sent, must be one of
   * them. Without it (fixtures and tests) the header alone names the actor.
   */
  auth?: PaymentsRouterAuth;
}

/**
 * Resolves who is calling a delivery route and stores it in `res.locals.actor`.
 * Authentication is enforced here, before any handler or store is reached.
 */
function deliveryActor(auth: PaymentsRouterAuth | undefined) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const header = req.header('X-Actor-Address')?.trim().toUpperCase();
    if (!auth) {
      res.locals.actor = header satisfies ActorInput;
      next();
      return;
    }
    const token = extractBearerToken(req);
    if (!token) {
      next(
        new AppError({
          code: 'UNAUTHORIZED',
          safeMessage: 'A bearer session token is required for delivery commands.',
        }),
      );
      return;
    }
    let subject: AuthenticatedSubject;
    try {
      subject = await auth.authenticateToken(token);
    } catch (error) {
      next(
        error instanceof AuthError || !(error instanceof Error)
          ? new AppError({ code: 'UNAUTHORIZED', cause: error })
          : error,
      );
      return;
    }
    const addresses = getSubjectAddresses(subject);
    if (header && !addresses.includes(header)) {
      next(
        new AppError({
          code: 'FORBIDDEN',
          safeMessage: 'X-Actor-Address is not controlled by the authenticated session.',
        }),
      );
      return;
    }
    res.locals.actor = (header ? [header] : addresses) satisfies ActorInput;
    next();
  };
}

export function createPaymentsRouter(
  service: PaymentPactService,
  options: PaymentsRouterOptions = {},
): Router {
  const router = Router();
  const actor = deliveryActor(options.auth);

  /**
   * GET /api/v1/pacts/:pactId/deliveries
   * Buyer or seller reads every revision, its linked evidence and the approval state.
   */
  router.get(
    '/:pactId/deliveries',
    actor,
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const history = await service.listDeliveries(
          paramString(req.params.pactId),
          res.locals.actor as ActorInput,
        );
        res.status(200).json({
          correlationId: req.correlationId ?? getCorrelationId(),
          ...history,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  /**
   * POST /api/v1/pacts/:pactId/deliveries
   * Seller submits a new immutable delivery revision (idempotent via Idempotency-Key).
   */
  router.post(
    '/:pactId/deliveries',
    actor,
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const parsed = submitDeliverySchema.parse(req.body);
        const pactId = paramString(req.params.pactId);
        const idempotencyKey = req.header('Idempotency-Key') ?? parsed.idempotencyKey;

        const result = await service.submitDelivery({
          pactId,
          actor: res.locals.actor as ActorInput,
          expectedRevision: parsed.expectedRevision,
          content: parsed.content,
          evidence: parsed.evidence,
          evidenceIds: parsed.evidenceIds,
          idempotencyKey,
          declaredContentDigest: parsed.declaredContentDigest,
          declaredEvidenceDigest: parsed.declaredEvidenceDigest,
        });

        res.status(result.duplicate ? 200 : 201).json({
          correlationId: req.correlationId ?? getCorrelationId(),
          duplicate: result.duplicate,
          revision: result.revision,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  /**
   * POST /api/v1/pacts/:pactId/deliveries/:revision/approve
   * Buyer approves a specific delivery revision bound to its contentDigest.
   */
  router.post(
    '/:pactId/deliveries/:revision/approve',
    actor,
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const parsed = approveDeliverySchema.parse(req.body);
        const pactId = paramString(req.params.pactId);
        const revisionNum = Number(paramString(req.params.revision));
        if (!Number.isInteger(revisionNum) || revisionNum < 1) {
          throw new z.ZodError([
            {
              code: z.ZodIssueCode.custom,
              path: ['revision'],
              message: 'revision path parameter must be a positive integer',
            },
          ]);
        }

        const result = await service.approveDelivery({
          pactId,
          actor: res.locals.actor as ActorInput,
          revision: revisionNum,
          contentDigest: parsed.contentDigest,
        });

        res.status(200).json({
          correlationId: req.correlationId ?? getCorrelationId(),
          duplicate: result.duplicate,
          approval: result.approval,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  /**
   * GET /api/v1/pacts/:pactId/escalation
   * Deterministic deadline-escalation eligibility assessment.
   */
  router.get(
    '/:pactId/escalation',
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const pactId = paramString(req.params.pactId);
        const assessment = await service.assessEscalation(pactId);
        res.status(200).json({
          correlationId: req.correlationId ?? getCorrelationId(),
          assessment,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  /**
   * POST /api/v1/pacts/:pactId/escalation
   * Buyer opens a deadline escalation (refund or dispute) once eligible.
   */
  router.post(
    '/:pactId/escalation',
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const parsed = openEscalationSchema.parse(req.body ?? {});
        const pactId = paramString(req.params.pactId);
        const actor = req.header('X-Actor-Address');
        const result = await service.openEscalation({
          pactId,
          actor,
          remedy: parsed.remedy,
        });

        res.status(result.duplicate ? 200 : 201).json({
          correlationId: req.correlationId ?? getCorrelationId(),
          duplicate: result.duplicate,
          escalation: result.escalation,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  /**
   * POST /api/v1/pacts/:pactId/escalation/withdraw
   * Buyer withdraws an open deadline escalation.
   */
  router.post(
    '/:pactId/escalation/withdraw',
    (req: Request, res: Response, next: NextFunction): void => {
      try {
        const pactId = paramString(req.params.pactId);
        const actor = req.header('X-Actor-Address');
        const escalation = service.withdrawEscalation({
          pactId,
          actor,
        });

        res.status(200).json({
          correlationId: req.correlationId ?? getCorrelationId(),
          escalation,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
