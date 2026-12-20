import { randomBytes, createHash } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { type AuthService, requireAuth } from '../../auth';
import type { PaidHistoryCorrectionService } from '../../reputation/paid-history';

export const RECEIPT_CONSENT_VERSION = 'pact-public-receipt.v1' as const;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const inputSchema = z
  .object({
    pactId: z.string().min(1).max(128),
    consentVersion: z.literal(RECEIPT_CONSENT_VERSION),
    publish: z.literal(true),
  })
  .strict();

export interface PublicReceiptEvidence {
  version: typeof RECEIPT_CONSENT_VERSION;
  network: 'testnet' | 'mainnet' | 'futurenet';
  contractId: string;
  outcome: 'paid' | 'late';
  transactionHash: string;
}
export interface ReceiptLink {
  token: string;
  owner: string;
  pactId: string;
  fingerprint: string;
  revoked: boolean;
}
export interface ReceiptLinkStore {
  create(link: ReceiptLink): Promise<ReceiptLink>;
  get(token: string): Promise<ReceiptLink | null>;
  revoke(token: string, owner: string): Promise<boolean>;
}
export class PostgresReceiptLinkStore implements ReceiptLinkStore {
  constructor(private readonly pool: Pool) {}
  private map(row: any): ReceiptLink {
    return {
      token: row.token,
      owner: row.owner_address,
      pactId: row.pact_id,
      fingerprint: row.evidence_fingerprint,
      revoked: row.revoked_at !== null,
    };
  }
  async create(link: ReceiptLink): Promise<ReceiptLink> {
    const inserted = await this.pool.query(
      'INSERT INTO public_completion_receipts(token,owner_address,pact_id,evidence_fingerprint,consent_version) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING *',
      [link.token, link.owner, link.pactId, link.fingerprint, RECEIPT_CONSENT_VERSION],
    );
    if (inserted.rows[0]) return this.map(inserted.rows[0]);
    const existing = await this.pool.query(
      'SELECT * FROM public_completion_receipts WHERE owner_address=$1 AND pact_id=$2 AND revoked_at IS NULL',
      [link.owner, link.pactId],
    );
    if (!existing.rows[0]) throw new Error('Receipt link creation conflicted');
    const result = this.map(existing.rows[0]);
    if (result.fingerprint !== link.fingerprint) throw new Error('Receipt evidence changed');
    return result;
  }
  async get(token: string): Promise<ReceiptLink | null> {
    const r = await this.pool.query('SELECT * FROM public_completion_receipts WHERE token=$1', [
      token,
    ]);
    return r.rows[0] ? this.map(r.rows[0]) : null;
  }
  async revoke(token: string, owner: string): Promise<boolean> {
    const r = await this.pool.query(
      'UPDATE public_completion_receipts SET revoked_at=COALESCE(revoked_at,NOW()) WHERE token=$1 AND owner_address=$2 RETURNING token',
      [token, owner],
    );
    return Boolean(r.rows[0]);
  }
}

/** Only immutable, verified, uncorrected settlement facts can be disclosed. */
export function publicReceiptEvidence(
  fact:
    | Awaited<ReturnType<PaidHistoryCorrectionService['rebuildForSubject']>>['facts'][number]
    | undefined,
): PublicReceiptEvidence | null {
  if (
    !fact ||
    fact.excluded ||
    fact.appliedCorrections.length ||
    !['paid', 'late'].includes(fact.effectiveRecord.category) ||
    fact.effectiveRecord.evidence.verified !== true ||
    fact.effectiveRecord.evidence.kind !== 'settlement_receipt' ||
    fact.originalSettlementRef.evidenceKind !== 'settlement_receipt'
  )
    return null;
  const ref = fact.originalSettlementRef as typeof fact.originalSettlementRef & {
    network?: PublicReceiptEvidence['network'];
    contractId?: string;
  };
  if (
    !ref.network ||
    !['testnet', 'mainnet', 'futurenet'].includes(ref.network) ||
    !ref.contractId ||
    !/^C[A-Z2-7]{55}$/.test(ref.contractId) ||
    !ref.txHash ||
    !/^[a-fA-F0-9]{64}$/.test(ref.txHash) ||
    ref.originalCategory !== fact.effectiveRecord.category
  )
    return null;
  return {
    version: RECEIPT_CONSENT_VERSION,
    network: ref.network,
    contractId: ref.contractId,
    outcome: fact.effectiveRecord.category as 'paid' | 'late',
    transactionHash: ref.txHash.toLowerCase(),
  };
}
function fingerprint(evidence: PublicReceiptEvidence): string {
  return createHash('sha256').update(JSON.stringify(evidence)).digest('hex');
}

export function createPublicReceiptsRouter(
  auth: AuthService,
  store: ReceiptLinkStore,
  history: Pick<PaidHistoryCorrectionService, 'rebuildForSubject'>,
): Router {
  const router = Router();
  const noStore = (_req: Request, res: Response, next: () => void) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  };
  router.use(noStore);
  router.post('/', requireAuth(auth), async (req, res) => {
    const parsed = inputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'INVALID_CONSENT' });
      return;
    }
    const owner = req.auth!.primaryAddress;
    try {
      const facts = (await history.rebuildForSubject(owner)).facts;
      const evidence = publicReceiptEvidence(
        facts.find((f) => f.pactId === parsed.data.pactId && f.subject === owner),
      );
      if (!evidence) {
        res.status(404).json({ error: 'RECEIPT_UNAVAILABLE' });
        return;
      }
      const link = await store.create({
        token: randomBytes(32).toString('base64url'),
        owner,
        pactId: parsed.data.pactId,
        fingerprint: fingerprint(evidence),
        revoked: false,
      });
      res
        .status(201)
        .json({
          token: link.token,
          sharePath: '/receipt/' + link.token,
          consentVersion: RECEIPT_CONSENT_VERSION,
        });
    } catch {
      res.status(503).json({ error: 'RECEIPT_UNAVAILABLE' });
    }
  });
  router.get('/:token', async (req, res) => {
    const token = String(req.params.token);
    if (!tokenPattern.test(token)) {
      res.status(404).json({ error: 'NOT_FOUND' });
      return;
    }
    try {
      const link = await store.get(token);
      if (!link || link.revoked) {
        res.status(404).json({ error: 'NOT_FOUND' });
        return;
      }
      const facts = (await history.rebuildForSubject(link.owner)).facts;
      const evidence = publicReceiptEvidence(
        facts.find((f) => f.pactId === link.pactId && f.subject === link.owner),
      );
      if (!evidence || fingerprint(evidence) !== link.fingerprint) {
        res.status(404).json({ error: 'NOT_FOUND' });
        return;
      }
      res.json(evidence);
    } catch {
      res.status(503).json({ error: 'RECEIPT_UNAVAILABLE' });
    }
  });
  router.delete('/:token', requireAuth(auth), async (req, res) => {
    const token = String(req.params.token);
    if (!tokenPattern.test(token)) {
      res.status(404).json({ error: 'NOT_FOUND' });
      return;
    }
    try {
      if (!(await store.revoke(token, req.auth!.primaryAddress))) {
        res.status(404).json({ error: 'NOT_FOUND' });
        return;
      }
      res.status(204).end();
    } catch {
      res.status(503).json({ error: 'RECEIPT_UNAVAILABLE' });
    }
  });
  return router;
}
