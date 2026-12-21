import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { openDB } from 'idb';

describe('local indexer identifier migration', () => {
  it('preserves cached commitments and cursor while converting numeric keys', async () => {
    const legacy = await openDB('pactum-local-indexer', 1, {
      upgrade(db) {
        const records = db.createObjectStore('commitments', { keyPath: 'id' });
        records.createIndex('by-issuer', 'issuer');
        records.createIndex('by-counterparty', 'counterparty');
        db.createObjectStore('meta');
      },
    });
    await legacy.put('commitments', { id: 42, issuer: 'A', counterparty: 'B', status: 'Pending', due_at: 1, terms_hash: '', outcome: null });
    await legacy.put('meta', { cursor: 'existing-cursor', lastLedgerSeq: 12, lastPolledAt: 1 }, 'poller');
    legacy.close();
    const { listCommitments, getMeta, patchCommitmentStatus, upsertCommitment } = await import('./db');
    expect((await listCommitments()).map((item) => item.id)).toEqual(['42']);
    expect((await getMeta()).cursor).toBe('existing-cursor');
    await patchCommitmentStatus('42', { status: 'Disputed' });
    await upsertCommitment({ id: '18446744073709551615', issuer: 'A', counterparty: 'B', status: 'Pending', due_at: 1, terms_hash: '', outcome: null });
    const records = await listCommitments();
    expect(records.map((item) => item.id)).toEqual(['18446744073709551615', '42']);
    expect(records[1].status).toBe('Disputed');
  });
});
