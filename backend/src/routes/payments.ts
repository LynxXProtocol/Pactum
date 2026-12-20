import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { PaymentPactService } from '../payments/service';
import { getCorrelationId } from '../logger/correlation';

const submitDeliverySchema = z.object({
  expectedRevision: z.number().int().min(1),
  content: z.string().min(1, 'content is required'),
  evidence: z.string(),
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

export function createPaymentsRouter(service: PaymentPactService): Router {
  const router = Router();

  /**
   * POST /api/v1/pacts/:pactId/deliveries
   * Seller submits a new immutable delivery revision (idempotent via Idempotency-Key).
   */
  router.post(
    '/:pactId/deliveries',
    (req: Request, res: Response, next: NextFunction): void => {
      try {
        const parsed = submitDeliverySchema.parse(req.body);
        const pactId = paramString(req.params.pactId);
        const actor = req.header('X-Actor-Address');
        const idempotencyKey = req.header('Idempotency-Key') ?? parsed.idempotencyKey;

        const result = service.submitDelivery({
          pactId,
          actor,
          expectedRevision: parsed.expectedRevision,
          content: parsed.content,
          evidence: parsed.evidence,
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
    (req: Request, res: Response, next: NextFunction): void => {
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

        const actor = req.header('X-Actor-Address');
        const result = service.approveDelivery({
          pactId,
          actor,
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
    (req: Request, res: Response, next: NextFunction): void => {
      try {
        const pactId = paramString(req.params.pactId);
        const assessment = service.assessEscalation(pactId);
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
    (req: Request, res: Response, next: NextFunction): void => {
      try {
        const parsed = openEscalationSchema.parse(req.body ?? {});
        const pactId = paramString(req.params.pactId);
        const actor = req.header('X-Actor-Address');
        const result = service.openEscalation({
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
