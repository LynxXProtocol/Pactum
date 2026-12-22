import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import type { AuthService } from '../../auth';
import { createDisputeCasesRouter } from './disputeCases';

const resolver = 'G' + 'A'.repeat(55);
const row = {
  id: 'pact-1', seller: 'G' + 'B'.repeat(55), buyer: 'G' + 'C'.repeat(55),
  resolver, status: 'frozen', currentVersion: 2, acceptedVersion: 1,
  acceptedAt: null, terms: { title: 'Delivery', description: 'Work', amountMinor: 100,
    currency: 'USD', dueAt: '2027-01-01' },
};

test('dispute case access requires authentication, assignment and no conflict', async () => {
  let records = [row];
  const auth = { authenticateToken: async (token: string) => {
    if (token !== 'valid') throw new Error('invalid');
    return { primaryAddress: resolver, linkedAddresses: [], sessionId: 'test', issuedAt: 0, expiresAt: 9999999999 };
  } } as unknown as AuthService;
  const db = { query: async (sql: string, params: unknown[]) => {
    if (sql.includes('COUNT(*)')) return { rows: [{ total: String(records.length) }] };
    if (sql.includes('WHERE id =')) return { rows: records.filter(r => r.id === params[0]) };
    return { rows: records };
  } };
  const app = express();
  app.use('/cases', createDisputeCasesRouter(auth, db));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No address');
    const base = 'http://127.0.0.1:' + address.port + '/cases';
    const get = (path: string, token = 'valid') => fetch(base + path, {
      headers: { authorization: 'Bearer ' + token },
    });
    assert.equal((await get('', 'invalid')).status, 401);
    assert.equal((await get('?limit=0')).status, 400);
    const list = await get('');
    assert.equal(list.status, 200);
    assert.equal((await list.json() as any).cases[0].pactId, row.id);
    assert.equal((await get('/pact-1')).status, 200);
    assert.equal((await get('/missing')).status, 404);
    records = [{ ...row, resolver: 'other' }];
    assert.equal((await get('/pact-1')).status, 403);
    records = [{ ...row, buyer: resolver }];
    assert.equal((await get('/pact-1')).status, 403);
    assert.deepEqual((await (await get('')).json() as any).cases, []);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
});
