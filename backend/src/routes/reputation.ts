import { Router, Request, Response, NextFunction } from 'express';
import { z, ZodError } from 'zod';
import { ReputationCache } from '../cache/reputationCache';
import { CertificateService } from '../services/CertificateService';
import { queryTimescale } from '../db/timescale';
import pool from '../db/timescale';
import { SorobanClient } from '../soroban/client';
import {
  AuthService,
  PostgresAuthStore,
  getSubjectAddresses,
  handleAuthError,
  requireAuth,
  subjectControlsAddress,
} from '../auth';
import {
  CorrectionError,
  NullPaidHistoryCacheClient,
  PaidHistoryCache,
  PaidHistoryCorrectionService,
  PaidHistoryFreshnessResolver,
  PaidHistoryProjectorStore,
  PaidHistoryReadModel,
  PostgresIndexerWatermark,
  PostgresPaidHistoryCorrectionStore,
  PostgresPaidHistoryProjectorStore,
  toPublicPaidHistory,
  redactCorrectionForSubject,
} from '../reputation/paid-history';
import {
  PostgresProfileAccessRepository,
  ProfileAccessService,
} from './pacts/profileAccessService';

const STELLAR_ADDRESS = /^G[A-Z2-7]{55}$/;
const DEFAULT_HISTORY_DAYS = 30;
const MAX_HISTORY_DAYS = 365;

// Zod schema for validating the export certificate request
// Updated to remove self-reported trustScore per PACT-088
const exportCertificateSchema = z.object({
  address: z
    .string()
    .transform((addr) => addr.trim().toUpperCase())
    .refine((addr) => /^G[A-Z2-7]{55}$/.test(addr), 'Must be a valid Stellar address'),
});

const validateExportRequest = (req: Request, res: Response, next: NextFunction): void => {
  try {
    const validatedData = exportCertificateSchema.parse(req.body);
    req.body = validatedData;
    next();
  } catch (error) {
    if (error instanceof ZodError) {
      const formattedErrors = error.issues.map((err) => ({
        field: err.path.join('.'),
        message: err.message,
      }));

      res.status(400).json({
        error: 'Bad Request',
        details: formattedErrors,
      });
      return;
    }
    next(error);
  }
};

const appendCorrectionSchema = z.object({
  pactId: z.string().min(1),
  expectedVersion: z.number().int().min(0),
  action: z.enum(['reclassify', 'exclude', 'restore']),
  reason: z.string().min(3).max(1000),
  ticketRef: z.string().max(128).optional(),
  idempotencyKey: z.string().max(128).optional(),
  correctedFields: z
    .object({
      category: z
        .enum(['paid', 'late', 'split_resolved', 'refunded', 'disputed', 'cancelled', 'legacy'])
        .optional(),
      dueAt: z.string().datetime().optional(),
      finalizedAt: z.string().datetime().optional(),
      paidAmountMinor: z.number().int().min(0).optional(),
      refundAmountMinor: z.number().int().min(0).optional(),
      evidence: z
        .object({
          kind: z.enum([
            'settlement_receipt',
            'refund_receipt',
            'split_resolution',
            'dispute_record',
            'cancellation_record',
            'legacy_attestation',
          ]),
          verified: z.boolean(),
          reference: z.string().min(1).optional(),
        })
        .optional(),
      legacyOutcome: z.enum(['fulfilled', 'late', 'breached']).optional(),
    })
    .optional(),
});

export interface ReputationRouterOptions {
  authService?: AuthService;
  projectorStore?: PaidHistoryProjectorStore;
  correctionService?: PaidHistoryCorrectionService;
  profileAccessService?: Pick<ProfileAccessService, 'isPublicProfilePublished'>;
  paidHistoryReadModel?: PaidHistoryReadModel;
}

export function createReputationRouter(
  cache: ReputationCache,
  sorobanClient?: SorobanClient,
  options: ReputationRouterOptions = {},
): Router {
  const router = Router();
  const authService =
    options.authService ?? new AuthService({ store: new PostgresAuthStore(pool) });
  const projectorStore = options.projectorStore ?? new PostgresPaidHistoryProjectorStore(pool);
  const correctionService =
    options.correctionService ??
    new PaidHistoryCorrectionService({
      projectorStore,
      correctionStore: new PostgresPaidHistoryCorrectionStore(pool),
    });
  const profileAccessService =
    options.profileAccessService ?? new ProfileAccessService(new PostgresProfileAccessRepository(pool));
  // Use the versioned read model for public paid-history freshness.
  const readModel =
    options.paidHistoryReadModel ??
    new PaidHistoryReadModel(
      new PaidHistoryCache(new NullPaidHistoryCacheClient()),
      correctionService,
      new PaidHistoryFreshnessResolver(new PostgresIndexerWatermark(pool)),
    );
  const authenticate = requireAuth(authService);

  /**
   * POST /export/certificate - Exports a Reputation Certificate (VC)
   *
   * PACT-088: This endpoint now derives trust score from verified facts only.
   * Caller-provided scores are no longer accepted. The certificate is issued based on:
   * 1. Authenticated ownership of the address
   * 2. Verified on-chain trust score from Soroban (if available)
   * 3. Verified paid-history eligibility evaluation (PACT-005 policy)
   *
   * The returned certificate is versioned and contains only objective, verifiable data.
   */
  router.post(
    '/export/certificate',
    authenticate,
    validateExportRequest,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { address } = req.body;
        const actorAddresses = getSubjectAddresses(req.auth!);
        const isOwner = subjectControlsAddress(req.auth, address);

        if (!isOwner) {
          res.status(403).json({
            error: 'FORBIDDEN',
            message: 'You can only export a certificate for an address you control',
          });
          return;
        }

        // Fetch verified trust score from Soroban if available
        let trustScore: number | null = null;
        if (sorobanClient) {
          try {
            trustScore = await sorobanClient.getTrustScore(address);
          } catch (error) {
            console.warn(
              `[reputation] Could not fetch on-chain trust score for ${address}:`,
              error,
            );
          }
        }

        // Fetch verified paid-history evaluation per PACT-005. Served through the
        // versioned cache-aware read model so certificates carry the same
        // freshness envelope as public paid-history reads (PACT-126 / #458).
        let paidHistorySummary;
        let paidHistoryFreshness;
        try {
          const read = await readModel.read(address);
          paidHistorySummary = read.summary;
          paidHistoryFreshness = read.freshness;
        } catch (error) {
          console.error(`[reputation] Failed to evaluate paid history for ${address}:`, error);
          res.status(500).json({
            error: 'Failed to evaluate verified paid history',
          });
          return;
        }

        // Construct DID from verified address
        const did = `did:pactum:${address}`;

        // Generate the Verifiable Credential with verified data
        const token = await CertificateService.generateReputationCertificate(
          did,
          trustScore,
          paidHistorySummary,
        );

        res.status(200).json({
          message: 'Certificate generated successfully',
          certificate: token,
          verifiedData: {
            address,
            trustScore,
            paidHistoryEligible: paidHistorySummary.eligible,
            policyVersion: paidHistorySummary.policyVersion,
            freshnessStatus: paidHistoryFreshness.status,
            freshnessReasons: paidHistoryFreshness.reasons,
          },
        });
      } catch (error) {
        if (handleAuthError(res, error)) return;
        console.error('Error generating certificate:', error);
        res.status(500).json({
          error: 'Internal Server Error',
        });
      }
    },
  );

  /**
   * GET /reputation/:address/trust-score
   *
   * Returns the on-chain Soroban trust score for a Stellar address.
   * Handles the three distinct states:
   *
   * 200 { score: number }
   *     The entry is live and readable.  Score is 0–100 (50 = neutral baseline).
   *
   * 503 { archived: true, address: string, message: string, restore_hint: string }
   *     The trust-history entry for this address has been archived by Soroban state
   *     expiration.  The indexer's TTL monitor will restore it proactively, or the
   *     caller can submit a RestoreFootprint + restore_reputation(address) transaction.
   *
   * 404 { error: "Soroban client not configured" }
   *     The backend was started without SOROBAN_RPC_URL / ORACLE_PRIVATE_KEY / etc.
   *     (development mode with no live Soroban connection).
   *
   * 400 { error: "Invalid Stellar account address" }
   *     The address parameter is not a valid Stellar G… address.
   *
   * 500 { error: string }
   *     Unexpected error querying the Soroban RPC.
   */
  router.get('/:address/trust-score', async (req: Request, res: Response) => {
    const rawAddress = req.params.address;
    const address = (Array.isArray(rawAddress) ? rawAddress[0] : rawAddress).toUpperCase();

    if (!STELLAR_ADDRESS.test(address)) {
      res.status(400).json({ error: 'Invalid Stellar account address' });
      return;
    }

    if (!sorobanClient) {
      res.status(404).json({
        error: 'Soroban client not configured',
        hint: 'Set SOROBAN_RPC_URL, SOROBAN_CONTRACT_ID, ORACLE_PRIVATE_KEY, and SOROBAN_NETWORK_PASSPHRASE to enable on-chain trust score queries.',
      });
      return;
    }

    try {
      const scoreResult = await sorobanClient.getTrustScore(address);

      // null means the entry is archived (Option<u32> returned None from the contract).
      if (scoreResult === null) {
        res.status(503).json({
          archived: true,
          address,
          message:
            'The trust-score entry for this address has been archived by Soroban state ' +
            'expiration.  The TTL monitor will restore it automatically on its next run.  ' +
            'To restore immediately, submit a RestoreFootprint + restore_reputation transaction.',
          restore_hint:
            'Wait for the next TTL monitor cycle, or submit a RestoreFootprint + restore_reputation(address) transaction on-chain.',
        });
        return;
      }

      res.status(200).json({ address, score: scoreResult });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[reputation] Failed to fetch trust score for ${address}:`, message);
      res.status(500).json({ error: 'Failed to query trust score', details: message });
    }
  });

  router.get('/:address/paid-history', async (req: Request, res: Response) => {
    const rawAddress = req.params.address;
    const address = (Array.isArray(rawAddress) ? rawAddress[0] : rawAddress).toUpperCase();

    if (!STELLAR_ADDRESS.test(address)) {
      res.status(400).json({ error: 'Invalid Stellar account address' });
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    try {
      if (!await profileAccessService.isPublicProfilePublished(address)) {
        res.status(404).json({ error: 'NOT_FOUND' });
        return;
      }
      const read = await readModel.read(address);
      res.setHeader('X-Paid-History-Cache', read.cacheHit ? 'HIT' : 'MISS');
      res.setHeader('X-Paid-History-Freshness', read.freshness.status);
      res.status(200).json({ ...toPublicPaidHistory(read.summary), freshness: read.freshness });
    } catch {
      console.error('[reputation] Public paid-history request failed');
      res.status(503).json({ error: 'PAID_HISTORY_UNAVAILABLE' });
    }
  });

  router.get(
    '/:address/paid-history/corrections',
    authenticate,
    async (req: Request, res: Response) => {
      const rawAddress = req.params.address;
      const address = (Array.isArray(rawAddress) ? rawAddress[0] : rawAddress).toUpperCase();
      if (!STELLAR_ADDRESS.test(address)) {
        res.status(400).json({ error: 'Invalid Stellar account address' });
        return;
      }

      const actorAddresses = getSubjectAddresses(req.auth!);
      const isReviewer = correctionService.isAuthorizedReviewer(actorAddresses);
      const isSubject = subjectControlsAddress(req.auth, address);
      if (!isReviewer && !isSubject) {
        res.status(403).json({
          error: 'FORBIDDEN',
          message:
            'Only the subject or an authorized reviewer may inspect paid-history corrections',
        });
        return;
      }

      try {
        const pactId = typeof req.query.pactId === 'string' ? req.query.pactId : undefined;
        const corrections = await correctionService.listCorrections(address, pactId);
        const sanitized = isReviewer ? corrections : corrections.map(redactCorrectionForSubject);
        res.status(200).json({ address, corrections: sanitized });
      } catch (error) {
        if (handleAuthError(res, error)) return;
        console.error(`[reputation] Failed to list corrections for ${address}:`, error);
        res.status(500).json({ error: 'Failed to list paid-history corrections' });
      }
    },
  );

  router.post(
    '/:address/paid-history/corrections',
    authenticate,
    async (req: Request, res: Response) => {
      const rawAddress = req.params.address;
      const address = (Array.isArray(rawAddress) ? rawAddress[0] : rawAddress).toUpperCase();
      if (!STELLAR_ADDRESS.test(address)) {
        res.status(400).json({ error: 'Invalid Stellar account address' });
        return;
      }

      const parsed = appendCorrectionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'BAD_REQUEST', details: parsed.error.issues });
        return;
      }

      try {
        const correction = await correctionService.appendCorrection({
          subject: address,
          pactId: parsed.data.pactId,
          expectedVersion: parsed.data.expectedVersion,
          action: parsed.data.action,
          reason: parsed.data.reason,
          reviewerAddress: req.auth!.primaryAddress,
          ticketRef: parsed.data.ticketRef,
          idempotencyKey: parsed.data.idempotencyKey,
          correctedFields: parsed.data.correctedFields,
        });
        // Reconcile the cache immediately: the corrected summary replaces any
        // cached pre-correction entry, and the idempotent replay of this request
        // cannot republish superseded counts.
        const read = await readModel.refresh(address);
        res.status(201).json({
          correction,
          summary: read.summary,
          freshness: read.freshness,
        });
      } catch (error) {
        if (handleAuthError(res, error)) return;
        if (error instanceof CorrectionError) {
          res.status(error.statusCode).json({ error: error.code, message: error.message });
          return;
        }
        console.error(`[reputation] Failed to append correction for ${address}:`, error);
        res.status(500).json({ error: 'Failed to append paid-history correction' });
      }
    },
  );

  router.get('/:address', async (req: Request, res: Response) => {
    const rawAddress = req.params.address;
    const address = (Array.isArray(rawAddress) ? rawAddress[0] : rawAddress).toUpperCase();
    if (!STELLAR_ADDRESS.test(address)) {
      res.status(400).json({ error: 'Invalid Stellar account address' });
      return;
    }

    try {
      const result = await cache.get(address);
      res.setHeader('X-Cache', result.hit ? 'HIT' : 'MISS');
      if (!result.value) {
        res.status(404).json({ error: 'Reputation not found', address });
        return;
      }
      res.status(200).json(result.value);
    } catch (error) {
      console.error('Failed to fetch reputation', error);
      res.status(503).json({ error: 'Reputation service unavailable' });
    }
  });

  // GET /:address/history - Daily reputation snapshots for an address
  router.get('/:address/history', async (req: Request, res: Response) => {
    const { address } = req.params;
    const requested = parseInt(String(req.query.days ?? DEFAULT_HISTORY_DAYS), 10);
    const days = Number.isNaN(requested)
      ? DEFAULT_HISTORY_DAYS
      : Math.min(Math.max(requested, 1), MAX_HISTORY_DAYS);

    try {
      // Snapshots are only written on days an address was active, so each day in
      // the window carries the most recent snapshot at or before it forward.
      const result = await queryTimescale(
        `SELECT
           to_char(bucket, 'YYYY-MM-DD') AS date,
           COALESCE(fulfilled_count, 0) AS fulfilled,
           COALESCE(late_count, 0) AS late,
           COALESCE(breached_count, 0) AS breached
         FROM reputation_snapshots_daily
         WHERE address = $2
           AND bucket >= CURRENT_DATE - $1::interval
         ORDER BY bucket ASC`,
        [`${days - 1} days`, address],
      );
      res.json(result.rows);
    } catch (error) {
      console.error('Failed to fetch reputation history', error);
      res.status(500).json({ error: 'Database query failed' });
    }
  });

  return router;
}
