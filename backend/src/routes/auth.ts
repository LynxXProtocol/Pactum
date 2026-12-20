import { Request, Response, Router } from 'express';
import { z } from 'zod';
import { ANY_STELLAR_ADDRESS_REGEX, AuthService, handleAuthError, requireAuth } from '../auth';

const challengeSchema = z.object({
  address: z
    .string()
    .regex(ANY_STELLAR_ADDRESS_REGEX, 'Invalid Stellar account or contract address'),
  purpose: z.enum(['auth_session', 'account_link', 'role_change']).optional(),
  context: z.string().max(256).optional(),
  authStandard: z.enum(['soroban_check_auth', 'sep43_auth_entry']).optional(),
  domain: z.string().max(256).optional(),
  networkPassphrase: z.string().max(256).optional(),
});

const verifySchema = z.object({
  challengeId: z.string().min(1),
  address: z
    .string()
    .regex(ANY_STELLAR_ADDRESS_REGEX, 'Invalid Stellar account or contract address'),
  signature: z.string().min(1).max(32768),
  authStandard: z.enum(['soroban_check_auth', 'sep43_auth_entry']).optional(),
  domain: z.string().max(256).optional(),
  networkPassphrase: z.string().max(256).optional(),
});

const linkSchema = z.object({
  targetAddress: z
    .string()
    .regex(ANY_STELLAR_ADDRESS_REGEX, 'Invalid Stellar account or contract address'),
  challengeId: z.string().min(1),
  signature: z.string().min(1).max(32768),
  authStandard: z.enum(['soroban_check_auth', 'sep43_auth_entry']).optional(),
  domain: z.string().max(256).optional(),
  networkPassphrase: z.string().max(256).optional(),
});

export function createAuthRouter(authService: AuthService): Router {
  const router = Router();

  router.post('/challenge', async (req: Request, res: Response): Promise<void> => {
    const parsed = challengeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'BAD_REQUEST', details: parsed.error.issues });
      return;
    }

    try {
      const challenge = await authService.issueChallenge(parsed.data);
      res.status(201).json({
        challengeId: challenge.challengeId,
        address: challenge.address,
        purpose: challenge.purpose,
        accountType: challenge.accountType,
        authStandard: challenge.authStandard,
        domain: challenge.domain,
        networkPassphrase: challenge.networkPassphrase,
        challengeDigest: challenge.challengeDigest,
        message: challenge.message,
        issuedAt: challenge.issuedAt,
        expiresAt: challenge.expiresAt,
      });
    } catch (error) {
      if (handleAuthError(res, error)) return;
      res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to issue challenge' });
    }
  });

  router.post('/verify', async (req: Request, res: Response): Promise<void> => {
    const parsed = verifySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'BAD_REQUEST', details: parsed.error.issues });
      return;
    }

    try {
      const result = await authService.verifyChallengeAndCreateSession(parsed.data);
      res.status(200).json(result);
    } catch (error) {
      if (handleAuthError(res, error)) return;
      res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to verify challenge' });
    }
  });

  router.get('/session', requireAuth(authService), (req: Request, res: Response): void => {
    res.status(200).json({ subject: req.auth });
  });

  router.post(
    '/logout',
    requireAuth(authService),
    async (req: Request, res: Response): Promise<void> => {
      try {
        await authService.revokeSession(req.auth!);
        res.status(200).json({ revoked: true });
      } catch (error) {
        if (handleAuthError(res, error)) return;
        res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to revoke session' });
      }
    },
  );

  router.post(
    '/link',
    requireAuth(authService),
    async (req: Request, res: Response): Promise<void> => {
      const parsed = linkSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'BAD_REQUEST', details: parsed.error.issues });
        return;
      }

      try {
        const result = await authService.linkAccount(req.auth!, parsed.data);
        res.status(200).json(result);
      } catch (error) {
        if (handleAuthError(res, error)) return;
        res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to link account' });
      }
    },
  );

  router.delete(
    '/link/:address',
    requireAuth(authService),
    async (req: Request, res: Response): Promise<void> => {
      try {
        const target = String(req.params.address ?? '');
        const result = await authService.unlinkAccount(req.auth!, target);
        res.status(200).json(result);
      } catch (error) {
        if (handleAuthError(res, error)) return;
        res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to unlink account' });
      }
    },
  );

  return router;
}
