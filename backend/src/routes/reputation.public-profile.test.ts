import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { test } from 'node:test';
import express from 'express';
import { Keypair } from '@stellar/stellar-sdk';
import { createReputationRouter } from './reputation';
import { evaluatePaidHistory } from '../reputation/paid-history/policy';
import type { AuthService } from '../auth';
import type { ReputationCache } from '../cache/reputationCache';
import type { PaidHistoryCorrectionService } from '../reputation/paid-history';

const SUBJECT = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 21)).publicKey();
const PRIVATE_MARKER = 'PRIVATE_PACT_EVIDENCE_MUST_NOT_LEAK';
let server: Server;

test('paid-history aggregates require an opted-in public profile and fail closed', async () => {
  let published = false;
  let profileLookupFails = false;
  let rebuildCalls = 0;
  const summary = Object.assign(evaluatePaidHistory(SUBJECT, []), {
    privateMarker: PRIVATE_MARKER,
  });
  const app = express();
  const router = createReputationRouter(
    { get: async () => ({ value: null, hit: false }) } as unknown as ReputationCache,
    undefined,
    {
      authService: {} as unknown as AuthService,
      profileAccessService: {
        isPublicProfilePublished: async () => {
          if (profileLookupFails) throw new Error('private database details');
          return published;
        },
      },
      correctionService: {
        rebuildForSubject: async () => {
          rebuildCalls += 1;
          return { summary, facts: [], correctionsCount: 0 };
        },
      } as unknown as PaidHistoryCorrectionService,
    },
  );
  app.use('/reputation', router);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));

  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}/reputation`;
    const url = `${base}/${SUBJECT}/paid-history`;

    const malformed = await fetch(`${base}/not-a-stellar-address/paid-history`);
    assert.equal(malformed.status, 400);
    assert.equal(rebuildCalls, 0);

    const unpublished = await fetch(url);
    assert.equal(unpublished.status, 404);
    assert.deepEqual(await unpublished.json(), { error: 'NOT_FOUND' });
    assert.equal(rebuildCalls, 0);

    published = true;
    const publicResponse = await fetch(url);
    assert.equal(publicResponse.status, 200);
    assert.equal(publicResponse.headers.get('cache-control'), 'no-store');
    const publicSummary = await publicResponse.json() as Record<string, unknown>;
    assert.equal(publicSummary.subject, SUBJECT);
    assert.equal('privateMarker' in publicSummary, false);
    assert.equal(JSON.stringify(publicSummary).includes(PRIVATE_MARKER), false);
    assert.equal(rebuildCalls, 1);

    profileLookupFails = true;
    const unavailable = await fetch(url);
    assert.equal(unavailable.status, 503);
    const unavailableBody = await unavailable.text();
    assert.deepEqual(JSON.parse(unavailableBody), { error: 'PAID_HISTORY_UNAVAILABLE' });
    assert.equal(unavailableBody.includes('private database details'), false);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve()),
    );
  }
});
