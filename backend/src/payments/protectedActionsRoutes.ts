import { randomUUID } from 'node:crypto';
import { Request, Response, Router } from 'express';
import { z } from 'zod';

import { subjectControlsAddress } from '../auth/middleware';
import { createActionRateLimiter, ACTION_RATE_LIMIT_POLICIES, type RateLimitStore } from './rateLimit';

const STELLAR = /^G[A-Z2-7]{55}$/;

const invitationSchema = z.object({
  actor: z.string().regex(STELLAR, 'actor must be a valid Stellar public key (G...)'),
  invitee: z.string().min(1).max(256),
  pactId: z.string().min(1).max(128).optional(),
  message: z.string().max(500).optional(),
});

const uploadSchema = z.object({
  actor: z.string().regex(STELLAR, 'actor must be a valid Stellar public key (G...)'),
  pactId: z.string().min(1).max(128),
  fileName: z.string().min(1).max(255).regex(/^[^\\/:*?"<>|\x00-\x1f]+$/, 'fileName contains unsupported characters'),
  contentType: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i, 'contentType must be a valid media type'),
  sizeBytes: z.number().int().positive().max(10 * 1024 * 1024),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i, 'sha256 must be a 64-char hex digest').optional(),
});

const sponsorshipSchema = z.object({
  actor: z.string().regex(STELLAR, 'actor must be a valid Stellar public key (G...)'),
  pactId: z.string().min(1).max(128),
  asset: z.string().min(1).max(32),
  amount: z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d{1,7})?$/, 'amount must be a positive decimal string'),
  note: z.string().max(280).optional(),
});

type ActionName = 'invitation' | 'upload' | 'sponsorship';

interface ActionRecord {
  id: string;
  action: ActionName;
  actor: string;
  status: 'accepted';
  createdAt: string;
  // Only safe metadata; never store private message contents/evidence.
  metadata: Record<string, string | number | boolean>;
}

export interface ProtectedActionsService {
  record(action: ActionName, actor: string, metadata: Record<string, string | number | boolean>): ActionRecord;
}

export class InMemoryProtectedActionsService implements ProtectedActionsService {
  private readonly records: ActionRecord[] = [];

  record(action: ActionName, actor: string, metadata: Record<string, string | number | boolean>): ActionRecord {
    const record: ActionRecord = {
      id: `act_${randomUUID().replace(/-/g, '')}`,
      action,
      actor,
      status: 'accepted',
      createdAt: new Date().toISOString(),
      metadata,
    };
    // Bound memory: keep only recent records.
    this.records.push(record);
    if (this.records.length > 5000) this.records.splice(0, this.records.length - 5000);
    return record;
  }
}

function validationError(res: Response, action: ActionName, issues: z.ZodIssue[]): void {
  res.status(400).json({
    error: 'Bad Request',
    code: 'INVALID_ACTION_REQUEST',
    message: `Invalid ${action} request.`,
    retryable: false,
    details: {
      action,
      fields: issues.slice(0, 10).map((i) => ({
        field: i.path.join('.') || 'body',
        message: i.message,
      })),
    },
  });
}

export interface ProtectedActionsRouterOptions {
  store: RateLimitStore;
  service?: ProtectedActionsService;
}

export function createProtectedActionsRouter(options: ProtectedActionsRouterOptions): Router {
  const router = Router();
  const service = options.service ?? new InMemoryProtectedActionsService();

  router.use((req: Request, res: Response, next) => {
    if (!req.auth) {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    const actor = req.body?.actor;
    if (typeof actor === 'string' && !subjectControlsAddress(req.auth, actor)) {
      res.status(403).json({ error: 'ACTOR_ACCESS_DENIED' });
      return;
    }
    next();
  });

  const invitationLimit = createActionRateLimiter({
    policy: ACTION_RATE_LIMIT_POLICIES.invitation,
    store: options.store,
  });
  const uploadLimit = createActionRateLimiter({
    policy: ACTION_RATE_LIMIT_POLICIES.upload,
    store: options.store,
  });
  const sponsorshipLimit = createActionRateLimiter({
    policy: ACTION_RATE_LIMIT_POLICIES.sponsorship,
    store: options.store,
  });

  router.post('/invitations', invitationLimit, (req: Request, res: Response): void => {
    const parsed = invitationSchema.safeParse(req.body);
    if (!parsed.success) {
      validationError(res, 'invitation', parsed.error.issues);
      return;
    }
    const record = service.record('invitation', parsed.data.actor, {
      inviteeLength: parsed.data.invitee.length,
      ...(parsed.data.pactId ? { pactId: parsed.data.pactId } : {}),
      hasMessage: Boolean(parsed.data.message),
    });
    res.status(202).json({
      id: record.id,
      action: record.action,
      status: record.status,
      createdAt: record.createdAt,
    });
  });

  router.post('/uploads', uploadLimit, (req: Request, res: Response): void => {
    const parsed = uploadSchema.safeParse(req.body);
    if (!parsed.success) {
      validationError(res, 'upload', parsed.error.issues);
      return;
    }
    const record = service.record('upload', parsed.data.actor, {
      pactId: parsed.data.pactId,
      contentType: parsed.data.contentType,
      sizeBytes: parsed.data.sizeBytes,
      fileNameLength: parsed.data.fileName.length,
    });
    res.status(202).json({
      id: record.id,
      action: record.action,
      status: record.status,
      createdAt: record.createdAt,
      // Upload is metadata-accepted; actual binary transfer uses a pre-signed flow.
      upload: {
        mode: 'metadata_accepted',
        maxBytes: 10 * 1024 * 1024,
      },
    });
  });

  router.post('/sponsorships', sponsorshipLimit, (req: Request, res: Response): void => {
    const parsed = sponsorshipSchema.safeParse(req.body);
    if (!parsed.success) {
      validationError(res, 'sponsorship', parsed.error.issues);
      return;
    }
    const record = service.record('sponsorship', parsed.data.actor, {
      pactId: parsed.data.pactId,
      asset: parsed.data.asset,
      amount: parsed.data.amount,
    });
    res.status(202).json({
      id: record.id,
      action: record.action,
      status: record.status,
      createdAt: record.createdAt,
    });
  });

  return router;
}
