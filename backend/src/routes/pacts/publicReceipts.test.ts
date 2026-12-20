import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { publicReceiptEvidence } from './publicReceipts';
import type { RebuiltPaidHistoryFact } from '../../reputation/paid-history';

const fact: RebuiltPaidHistoryFact = {
  pactId: 'synthetic-1',
  subject: 'G' + 'A'.repeat(55),
  excluded: false,
  effectiveRecord: {
    pactId: 'synthetic-1',
    subject: 'G' + 'A'.repeat(55),
    counterparty: 'G' + 'B'.repeat(55),
    category: 'paid',
    dueAt: '2026-01-01T00:00:00Z',
    finalizedAt: '2025-12-31T00:00:00Z',
    paidAmountMinor: 100,
    refundAmountMinor: 0,
    evidence: { kind: 'settlement_receipt', verified: true, reference: 'private-reference' },
  },
  originalSettlementRef: {
    evidenceKind: 'settlement_receipt',
    originalCategory: 'paid',
    originalRecordHash: 'a'.repeat(64),
    network: 'testnet',
    contractId: 'C' + 'A'.repeat(55),
    txHash: 'b'.repeat(64),
  },
  appliedCorrections: [],
};

test('public receipt exposes only explicitly allowed evidence', () => {
  assert.deepEqual(publicReceiptEvidence(fact), {
    version: 'pact-public-receipt.v1',
    network: 'testnet',
    contractId: 'C' + 'A'.repeat(55),
    outcome: 'paid',
    transactionHash: 'b'.repeat(64),
  });
});

test('missing, excluded, corrected, unverified and incomplete evidence fail closed', () => {
  assert.equal(publicReceiptEvidence(undefined), null);
  assert.equal(publicReceiptEvidence({ ...fact, excluded: true }), null);
  assert.equal(
    publicReceiptEvidence({
      ...fact,
      effectiveRecord: {
        ...fact.effectiveRecord,
        evidence: { kind: 'settlement_receipt', verified: false },
      },
    }),
    null,
  );
  assert.equal(
    publicReceiptEvidence({
      ...fact,
      originalSettlementRef: {
        ...fact.originalSettlementRef,
        txHash: 'not-a-hash',
      },
    }),
    null,
  );
  assert.equal(
    publicReceiptEvidence({
      ...fact,
      originalSettlementRef: {
        ...fact.originalSettlementRef,
        network: undefined,
      },
    }),
    null,
  );
  assert.equal(
    publicReceiptEvidence({
      ...fact,
      appliedCorrections: [
        {
          correctionId: 'synthetic',
          version: 1,
          action: 'exclude',
          reason: 'test',
          reviewerAddress: 'reviewer',
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
    }),
    null,
  );
});

test('PostgreSQL projection preserves trusted receipt provenance', async () => {
  const { PostgresPaidHistoryProjectorStore } =
    await import('../../reputation/paid-history/projector');
  let inserted: any;
  const pool = {
    query: async (_sql: string, args: any[]) => {
      inserted = {
        subject: args[0],
        pact_id: args[1],
        record: JSON.parse(args[2]),
        original_record_hash: args[3],
        original_settlement_ref: JSON.parse(args[4]),
        projected_at: args[5],
      };
      return { rows: [inserted] };
    },
  };
  const store = new PostgresPaidHistoryProjectorStore(pool as any);
  const result = await store.ingestOutcome({
    pactId: 'synthetic-1',
    subject: fact.subject,
    counterparty: fact.effectiveRecord.counterparty,
    settlementType: 'paid',
    dueAt: fact.effectiveRecord.dueAt,
    finalizedAt: fact.effectiveRecord.finalizedAt,
    paidAmountMinor: 100,
    refundAmountMinor: 0,
    evidence: fact.effectiveRecord.evidence,
    network: 'testnet',
    contractId: 'C' + 'A'.repeat(55),
    txHash: 'b'.repeat(64),
  });
  assert.equal(result.status, 'projected');
  assert.equal(inserted.original_settlement_ref.network, 'testnet');
  assert.equal(inserted.original_settlement_ref.contractId, 'C' + 'A'.repeat(55));
});

test('consent, concurrent publication, owner revocation and corrected evidence', async () => {
  const express = (await import('express')).default;
  const { createPublicReceiptsRouter } = await import('./publicReceipts');
  const links = new Map<string, any>();
  const store = {
    async create(link: any) {
      const existing = [...links.values()].find(
        (x) => x.owner === link.owner && x.pactId === link.pactId && !x.revoked,
      );
      if (existing) return existing;
      links.set(link.token, link);
      return link;
    },
    async get(token: string) {
      return links.get(token) ?? null;
    },
    async revoke(token: string, owner: string) {
      const link = links.get(token);
      if (!link || link.owner !== owner) return false;
      link.revoked = true;
      return true;
    },
  };
  let current = fact;
  const auth = {
    authenticateToken: async (token: string) => {
      if (token !== 'owner' && token !== 'other') throw new Error('invalid');
      return { primaryAddress: token === 'owner' ? fact.subject : 'G' + 'C'.repeat(55) };
    },
  };
  const app = express();
  app.use(express.json());
  app.use(
    '/receipts',
    createPublicReceiptsRouter(auth as any, store, {
      rebuildForSubject: async () => ({ facts: [current] }),
    } as any),
  );
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No test address');
    const base = 'http://127.0.0.1:' + address.port + '/receipts';
    const body = JSON.stringify({
      pactId: fact.pactId,
      consentVersion: 'pact-public-receipt.v1',
      publish: true,
    });
    const post = (token?: string) =>
      fetch(base, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: 'Bearer ' + token } : {}),
        },
        body,
      });
    assert.equal((await post()).status, 401);
    const [a, b] = await Promise.all([post('owner'), post('owner')]);
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    const first = (await a.json()) as any,
      second = (await b.json()) as any;
    assert.equal(first.token, second.token);
    assert.equal(first.sharePath, '/receipt/' + first.token);
    const url = base + '/' + first.token;
    const publicResult = await fetch(url);
    assert.equal(publicResult.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await publicResult.json(), publicReceiptEvidence(fact));
    assert.equal(
      (await fetch(url, { method: 'DELETE', headers: { authorization: 'Bearer other' } })).status,
      404,
    );
    current = { ...fact, excluded: true };
    assert.equal((await fetch(url)).status, 404);
    current = fact;
    assert.equal(
      (await fetch(url, { method: 'DELETE', headers: { authorization: 'Bearer owner' } })).status,
      204,
    );
    assert.equal((await fetch(url)).status, 404);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
});
