import { Router, Request, Response } from 'express';
import { z } from 'zod';
// eslint-disable-next-line @typescript-eslint/no-require-imports -- The backend compiles to CommonJS.
const { rpc } = require('@stellar/stellar-sdk') as typeof import('@stellar/stellar-sdk');
import pool from '../db/timescale';
import { subjectControlsAddress } from '../auth/middleware';
import {
  FeeSponsorshipError,
  FeeSponsorshipService,
  createFeeSponsorshipPolicyFromEnv,
} from '../sponsorship/feeSponsorship';
import {
  PostgresSponsorshipStore,
  SponsorshipQuotaExceededError,
} from '../sponsorship/postgresSponsorshipStore';

const router = Router();
const requestSchema = z
  .object({
    transactionXdr: z.string().min(1).max(200_000),
  })
  .strict();
const hashSchema = z.string().regex(/^[0-9a-f]{64}$/);

function createService(): FeeSponsorshipService | null {
  const policy = createFeeSponsorshipPolicyFromEnv(process.env);
  if (!policy) return null;
  const rpcUrl = process.env.SOROBAN_RPC_URL ?? 'https://soroban-testnet.stellar.org:443';
  if (!rpcUrl.startsWith('https://')) {
    throw new Error('SOROBAN_RPC_URL must use HTTPS when fee sponsorship is enabled.');
  }
  const server = new rpc.Server(rpcUrl, { allowHttp: false });
  return new FeeSponsorshipService(server, new PostgresSponsorshipStore(pool), policy);
}

let sponsorshipService: FeeSponsorshipService | null | undefined;

function getSponsorshipService(): FeeSponsorshipService | null {
  if (sponsorshipService === undefined) {
    sponsorshipService = createService();
  }
  return sponsorshipService;
}

function reportFailure(res: Response, error: unknown): void {
  if (error instanceof FeeSponsorshipError) {
    res.status(error.statusCode).json({ error: error.message, code: error.code });
    return;
  }
  if (error instanceof SponsorshipQuotaExceededError) {
    res.status(429).json({ error: error.message, code: 'quota_exceeded' });
    return;
  }
  const category = error instanceof Error ? error.name : typeof error;
  console.error('[fee-sponsorship] Request failed.', { category });
  res.status(503).json({
    error: 'Sponsorship is temporarily unavailable.',
    code: 'sponsorship_unavailable',
  });
}

router.post('/', async (req: Request, res: Response) => {
  const service = getSponsorshipService();
  if (!service) {
    res.status(503).json({
      error: 'Fee sponsorship is not configured.',
      code: 'sponsorship_unavailable',
    });
    return;
  }

  const parsed = requestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid request body.', code: 'invalid_request' });
    return;
  }

  try {
    const result = await service.submit(parsed.data.transactionXdr, (account) =>
      subjectControlsAddress(req.auth, account),
    );
    if (result.status === 'failed') {
      res.status(422).json({
        ...result,
        error: 'Stellar rejected the sponsored transaction.',
        code: 'submission_rejected',
      });
      return;
    }
    res.status(202).json(result);
  } catch (error) {
    reportFailure(res, error);
  }
});

router.get('/:innerHash', async (req: Request, res: Response) => {
  const service = getSponsorshipService();
  if (!service) {
    res.status(503).json({
      error: 'Fee sponsorship is not configured.',
      code: 'sponsorship_unavailable',
    });
    return;
  }

  const parsedHash = hashSchema.safeParse(req.params.innerHash);
  if (!parsedHash.success) {
    res.status(400).json({ error: 'Invalid transaction hash.', code: 'invalid_hash' });
    return;
  }

  try {
    const result = await service.getStatus(parsedHash.data, (account) =>
      subjectControlsAddress(req.auth, account),
    );
    if (!result) {
      res.status(404).json({ error: 'Sponsorship request not found.', code: 'not_found' });
      return;
    }
    res.status(200).json(result);
  } catch (error) {
    reportFailure(res, error);
  }
});

export default router;
