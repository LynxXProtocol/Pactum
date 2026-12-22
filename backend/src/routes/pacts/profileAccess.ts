/**
 * Profile export and data-access control routes (PACT-129 / Issue #461).
 *
 * Endpoints:
 *   - GET    /pacts/profile/:address/export    — Export owned pact metadata & settings with exact amounts (owner only)
 *   - GET    /pacts/profile/:address/access    — Read visibility-controlled profile summary
 *   - PATCH  /pacts/profile/:address/access    — Update visibility & app-hosted profile settings (optimistic locking)
 *   - DELETE /pacts/profile/:address/app-data  — Idempotently delete app-hosted data while preserving immutable chain evidence
 */
import { Router, type Request, type Response } from 'express';
import pool from '../../db/timescale';
import { logger } from '../../logger/logger';
import {
  PostgresProfileAccessRepository,
  ProfileAccessError,
  ProfileAccessService,
  PUBLIC_PROFILE_PUBLICATION_NOTICE,
  type ActorContext,
  type ProfileAccessRepository,
} from './profileAccessService';

export interface ProfileAccessRouterOptions {
  repository?: ProfileAccessRepository;
  service?: ProfileAccessService;
  /**
   * Optional custom actor resolver (e.g. session/JWT middleware integration).
   * Defaults to reading the `X-Pactum-Actor-Address` header; missing header
   * returns null so protected endpoints fail closed with 401.
   */
  resolveActor?: (req: Request) => ActorContext | null;
}

function defaultResolveActor(req: Request): ActorContext | null {
  const raw = req.header('x-pactum-actor-address');
  if (!raw || !raw.trim()) return null;
  return { address: raw.trim() };
}

function redactAddressForLog(address: string): string {
  if (!address || address.length < 10) return '<invalid>';
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

function handleProfileError(
  err: unknown,
  res: Response,
  action: string,
  targetAddress: string,
): void {
  if (err instanceof ProfileAccessError) {
    logger.warn('Profile data-access request rejected', {
      action,
      address: redactAddressForLog(targetAddress),
      code: err.code,
      statusCode: err.statusCode,
    });
    res.status(err.statusCode).json({
      error: err.code,
      message: err.message,
    });
    return;
  }

  logger.error('Profile data-access operation failed', err, {
    action,
    address: redactAddressForLog(targetAddress),
  });
  res.status(503).json({
    error: 'SERVICE_UNAVAILABLE',
    message: 'Unable to complete profile data-access request.',
  });
}

export function createProfileAccessRouter(
  options: ProfileAccessRouterOptions = {},
): Router {
  const router = Router();
  const repo = options.repository ?? new PostgresProfileAccessRepository(pool);
  const service = options.service ?? new ProfileAccessService(repo);
  const resolveActor = options.resolveActor ?? defaultResolveActor;

  // GET /pacts/profile/:address/export
  router.get('/:address/export', async (req: Request, res: Response): Promise<void> => {
    const address = String(req.params['address'] ?? '');
    try {
      const actor = resolveActor(req);
      const payload = await service.exportProfile(actor, address);
      logger.info('Profile export completed', {
        address: redactAddressForLog(address),
        pactCount: payload.ownedPacts.length,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(payload);
    } catch (err) {
      handleProfileError(err, res, 'export', address);
    }
  });

  // GET /pacts/profile/:address/access
  router.get('/:address/access', async (req: Request, res: Response): Promise<void> => {
    const address = String(req.params['address'] ?? '');
    try {
      const viewer = resolveActor(req);
      const view = await service.getVisibleProfile(viewer, address);
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(view);
    } catch (err) {
      handleProfileError(err, res, 'get_access', address);
    }
  });

  // PATCH /pacts/profile/:address/access
  router.patch('/:address/access', async (req: Request, res: Response): Promise<void> => {
    const address = String(req.params['address'] ?? '');
    try {
      const actor = resolveActor(req);
      const updated = await service.updateVisibilitySettings(actor, address, req.body);
      logger.info('Profile visibility settings updated', {
        address: redactAddressForLog(address),
        visibility: updated.visibility,
        version: updated.version,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({
        address: updated.address,
        displayName: updated.displayName,
        visibility: updated.visibility,
        allowPublicProfile: updated.allowPublicProfile,
        allowReputationIndexing: updated.allowReputationIndexing,
        version: updated.version,
        appDataDeletedAt: updated.dataDeletedAt,
        updatedAt: updated.updatedAt,
        publicChainVisibilityNotice: PUBLIC_PROFILE_PUBLICATION_NOTICE,
      });
    } catch (err) {
      handleProfileError(err, res, 'update_access', address);
    }
  });

  // DELETE /pacts/profile/:address/app-data
  router.delete('/:address/app-data', async (req: Request, res: Response): Promise<void> => {
    const address = String(req.params['address'] ?? '');
    try {
      const actor = resolveActor(req);
      const idempotencyKey = req.header('idempotency-key') ?? undefined;
      const result = await service.deleteAppHostedData(actor, address, idempotencyKey);
      logger.info('App-hosted profile data deleted', {
        address: redactAddressForLog(address),
        idempotentReplay: result.idempotentReplay,
        appRecordsDeleted: result.appRecordsDeleted,
        chainEvidencePreserved: result.chainEvidencePreserved,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(result);
    } catch (err) {
      handleProfileError(err, res, 'delete_app_data', address);
    }
  });

  return router;
}

export default createProfileAccessRouter();
