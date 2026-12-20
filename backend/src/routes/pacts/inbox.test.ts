/**
 * PACT-077: paginated Payment Pact inbox tests.
 *
 * Covers service-boundary authorization, linked-address scoping, role/payment/
 * work filters, stable keyset pagination (including legacy UUID pact ids),
 * injected payment/work projection boundaries, as-of ledger/freshness metadata,
 * malformed-input fail-closed handling, concurrent/idempotent reads, and the
 * recovery path after transient metadata/provider failures.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, test } from 'node:test';
import express from 'express';
import { Keypair } from '@stellar/stellar-sdk';
import type { Pool } from 'pg';
import { AuthService, InMemoryAuthStore, signSessionToken } from '../../auth';
import {
  PACT_INBOX_DEFAULT_MAX_FRESHNESS_AGE_SECONDS,
  createIndexerPactInboxAsOfProvider,
  decodeInboxCursor,
  defaultPactInboxProjection,
  defaultPactInboxProjectionProvider,
  encodeInboxCursor,
  queryPactInbox,
  type PactInboxAsOfProvider,
  type PactInboxAsOfSnapshot,
  type PactInboxProjection,
  type PactInboxProjectionProvider,
} from './inbox';
import { createPactsRouter } from './router';
import { InMemoryPactStore, PostgresPactStore } from './store';
import type { PactInboxResponse, PactRecord, PactStatus, PactTerms } from './types';

const SESSION_SECRET = 'pact-077-test-session-secret-0123456789';
const SELLER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 21)).publicKey();
const BUYER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 22)).publicKey();
const RESOLVER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 23)).publicKey();
const STRANGER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 24)).publicKey();
const LINKED = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 25)).publicKey();

const BASE_TERMS: PactTerms = {
  title: 'Synthetic pact fixture',
  description: 'Planning milestone for deterministic inbox tests',
  amountMinor: 50_000,
  currency: 'USDC',
  dueAt: '2026-12-31T00:00:00.000Z',
};

interface TestAuth {
  store: InMemoryAuthStore;
  service: AuthService;
  tokenFor(address: string): string;
}

function createTestAuth(): TestAuth {
  const store = new InMemoryAuthStore();
  const service = new AuthService({ store, sessionSecret: SESSION_SECRET });
  let sequence = 0;
  return {
    store,
    service,
    tokenFor(address: string): string {
      sequence += 1;
      const issuedAt = Math.floor(Date.now() / 1000);
      return signSessionToken(
        {
          primaryAddress: address,
          linkedAddresses: [],
          sessionId: `inbox-test-session-${sequence}`,
          issuedAt,
          expiresAt: issuedAt + 3600,
        },
        SESSION_SECRET,
      );
    },
  };
}

interface SeedPactInput {
  id: string;
  seller: string;
  buyer?: string | null;
  resolver?: string | null;
  status?: PactStatus;
  createdAt?: string;
  updatedAt?: string;
}

async function seedPact(store: InMemoryPactStore, input: SeedPactInput): Promise<PactRecord> {
  const createdAt = input.createdAt ?? '2026-01-01T00:00:00.000Z';
  const updatedAt = input.updatedAt ?? createdAt;
  const base = await store.createDraft({
    seller: input.seller,
    terms: BASE_TERMS,
    resolver: input.resolver ?? null,
    nowMs: Date.parse(createdAt),
  });
  const status = input.status ?? 'draft';
  const record: PactRecord = {
    ...base,
    id: input.id,
    seller: input.seller,
    buyer: input.buyer ?? null,
    resolver: input.resolver ?? null,
    status,
    createdAt,
    updatedAt,
    acceptedAt: status === 'draft' ? null : updatedAt,
    acceptedVersion: status === 'draft' ? null : 1,
  };
  // Deterministic test fixture: seed a stable ID/timestamp without changing the
  // public production API of InMemoryPactStore.
  const internal = store as unknown as { pacts: Map<string, PactRecord> };
  internal.pacts.delete(base.id);
  internal.pacts.set(record.id, record);
  return record;
}

function projectionProviderFrom(
  entries: Record<string, PactInboxProjection>,
): PactInboxProjectionProvider {
  return {
    project(pact: PactRecord): PactInboxProjection {
      return entries[pact.id] ?? defaultPactInboxProjection(pact);
    },
  };
}

function sendJson(
  server: http.Server,
  method: string,
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; json: Record<string, any> }> {
  return new Promise((resolve, reject) => {
    const addr = server.address() as { port: number };
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: addr.port,
        path,
        method,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode ?? 0,
            json: text ? (JSON.parse(text) as Record<string, any>) : {},
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function startInboxServer(
  store: InMemoryPactStore,
  auth: TestAuth,
  options: Parameters<typeof createPactsRouter>[2] = {},
): Promise<{ server: http.Server; close(): Promise<void> }> {
  const app = express();
  app.use(express.json());
  const router = createPactsRouter(store, auth.service, options);
  app.use('/pacts', router);
  app.use('/api/pacts', router);
  const server = await new Promise<http.Server>((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  return {
    server,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function authHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

describe('PACT-077 paginated pact inbox', () => {
  test('enforces bearer authentication and scopes items to controlled addresses', async () => {
    const store = new InMemoryPactStore();
    const auth = createTestAuth();
    await seedPact(store, { id: 'pact-fixture-0001', seller: SELLER, buyer: BUYER });
    await seedPact(store, {
      id: 'pact-fixture-0002',
      seller: SELLER,
      buyer: BUYER,
      resolver: RESOLVER,
      status: 'accepted',
    });
    await seedPact(store, {
      id: 'pact-fixture-0003',
      seller: STRANGER,
      buyer: RESOLVER,
      status: 'cancelled',
    });

    const { server, close } = await startInboxServer(store, auth);
    try {
      const unauth = await sendJson(server, 'GET', '/pacts');
      assert.equal(unauth.status, 401);
      assert.equal(unauth.json.error, 'UNAUTHORIZED');

      const invalid = await sendJson(server, 'GET', '/pacts', {
        Authorization: 'Bearer not-a-session-token',
      });
      assert.equal(invalid.status, 401);

      const seller = await sendJson(
        server,
        'GET',
        '/pacts?limit=10',
        authHeaders(auth.tokenFor(SELLER)),
      );
      assert.equal(seller.status, 200);
      assert.deepEqual(
        seller.json.items.map((item: any) => item.id),
        ['pact-fixture-0002', 'pact-fixture-0001'],
      );
      assert.ok(seller.json.items.every((item: any) => item.role === 'seller'));

      const buyer = await sendJson(
        server,
        'GET',
        '/api/pacts?limit=10',
        authHeaders(auth.tokenFor(BUYER)),
      );
      assert.equal(buyer.status, 200);
      assert.deepEqual(
        buyer.json.items.map((item: any) => item.id),
        ['pact-fixture-0002', 'pact-fixture-0001'],
      );
      assert.ok(buyer.json.items.every((item: any) => item.role === 'buyer'));

      const resolver = await sendJson(
        server,
        'GET',
        '/pacts?limit=10',
        authHeaders(auth.tokenFor(RESOLVER)),
      );
      assert.equal(resolver.status, 200);
      // RESOLVER is the buyer on 0003 and the resolver on 0002. Role
      // resolution follows the existing authorization priority (buyer before
      // resolver), so each item is reported with its resolved inbox role.
      assert.deepEqual(
        resolver.json.items.map((item: any) => ({ id: item.id, role: item.role })),
        [
          { id: 'pact-fixture-0003', role: 'buyer' },
          { id: 'pact-fixture-0002', role: 'resolver' },
        ],
      );

      const resolverOnly = await sendJson(
        server,
        'GET',
        '/pacts?role=resolver&limit=10',
        authHeaders(auth.tokenFor(RESOLVER)),
      );
      assert.equal(resolverOnly.status, 200);
      assert.deepEqual(
        resolverOnly.json.items.map((item: any) => item.id),
        ['pact-fixture-0002'],
      );
      assert.ok(resolverOnly.json.items.every((item: any) => item.role === 'resolver'));

      const buyerOnly = await sendJson(
        server,
        'GET',
        '/pacts?role=buyer&limit=10',
        authHeaders(auth.tokenFor(RESOLVER)),
      );
      assert.equal(buyerOnly.status, 200);
      assert.deepEqual(
        buyerOnly.json.items.map((item: any) => item.id),
        ['pact-fixture-0003'],
      );
      assert.ok(buyerOnly.json.items.every((item: any) => item.role === 'buyer'));

      // A linked address controlled by the same authenticated subject is included.
      await auth.store.linkAddress(SELLER, LINKED, '2026-01-02T00:00:00.000Z');
      await seedPact(store, { id: 'pact-fixture-0004', seller: LINKED, buyer: BUYER });
      const linkedSeller = await sendJson(
        server,
        'GET',
        '/pacts?role=seller&limit=10',
        authHeaders(auth.tokenFor(SELLER)),
      );
      assert.equal(linkedSeller.status, 200);
      assert.deepEqual(
        linkedSeller.json.items.map((item: any) => item.id),
        ['pact-fixture-0004', 'pact-fixture-0002', 'pact-fixture-0001'],
      );
    } finally {
      await close();
    }
  });

  test('filters by role, payment_status, and work_status and rejects malformed inputs', async () => {
    const store = new InMemoryPactStore();
    const auth = createTestAuth();
    await seedPact(store, {
      id: 'pact-fixture-0001',
      seller: SELLER,
      buyer: BUYER,
      status: 'accepted',
      updatedAt: '2026-01-04T00:00:00.000Z',
    });
    await seedPact(store, {
      id: 'pact-fixture-0002',
      seller: SELLER,
      buyer: BUYER,
      status: 'frozen',
      updatedAt: '2026-01-03T00:00:00.000Z',
    });
    await seedPact(store, {
      id: 'pact-fixture-0003',
      seller: SELLER,
      buyer: BUYER,
      updatedAt: '2026-01-02T00:00:00.000Z',
    });
    await seedPact(store, {
      id: 'pact-fixture-0004',
      seller: BUYER,
      buyer: STRANGER,
      resolver: SELLER,
      status: 'accepted',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    const projections = projectionProviderFrom({
      'pact-fixture-0001': { paymentStatus: 'funded', workStatus: 'awaiting_approval' },
      'pact-fixture-0002': { paymentStatus: 'released', workStatus: 'approved' },
      'pact-fixture-0003': { paymentStatus: 'draft', workStatus: 'no_delivery' },
      'pact-fixture-0004': { paymentStatus: 'refunded', workStatus: 'approval_stale' },
    });

    const { server, close } = await startInboxServer(store, auth, {
      inboxProjectionProvider: projections,
    });
    try {
      const token = auth.tokenFor(SELLER);
      const headers = authHeaders(token);

      const bySeller = await sendJson(server, 'GET', '/pacts?role=seller&limit=10', headers);
      assert.equal(bySeller.status, 200);
      assert.deepEqual(
        bySeller.json.items.map((item: any) => item.id),
        ['pact-fixture-0001', 'pact-fixture-0002', 'pact-fixture-0003'],
      );
      assert.deepEqual(bySeller.json.filter, { role: 'seller' });

      const byResolver = await sendJson(server, 'GET', '/pacts?role=resolver&limit=10', headers);
      assert.deepEqual(
        byResolver.json.items.map((item: any) => item.id),
        ['pact-fixture-0004'],
      );
      assert.equal(byResolver.json.items[0].role, 'resolver');
      assert.equal(byResolver.json.items[0].paymentStatus, 'refunded');
      assert.equal(byResolver.json.items[0].workStatus, 'approval_stale');

      const byPayment = await sendJson(
        server,
        'GET',
        '/pacts?payment_status=funded&limit=10',
        headers,
      );
      assert.deepEqual(
        byPayment.json.items.map((item: any) => item.id),
        ['pact-fixture-0001'],
      );
      assert.equal(byPayment.json.items[0].paymentStatus, 'funded');
      assert.equal(byPayment.json.items[0].workStatus, 'awaiting_approval');

      const byWork = await sendJson(server, 'GET', '/pacts?work_status=approved&limit=10', headers);
      assert.deepEqual(
        byWork.json.items.map((item: any) => item.id),
        ['pact-fixture-0002'],
      );

      const combined = await sendJson(
        server,
        'GET',
        '/pacts?role=seller&payment_status=released&work_status=approved&limit=10',
        headers,
      );
      assert.equal(combined.status, 200);
      assert.deepEqual(
        combined.json.items.map((item: any) => item.id),
        ['pact-fixture-0002'],
      );
      assert.deepEqual(combined.json.filter, {
        role: 'seller',
        payment_status: 'released',
        work_status: 'approved',
      });

      const badQueries = [
        '/pacts?role=owner',
        '/pacts?payment_status=paid',
        '/pacts?work_status=delivered',
        '/pacts?unknown_filter=value',
        '/pacts?limit=0',
        '/pacts?limit=101',
        '/pacts?limit=abc',
        '/pacts?limit=1.0',
        '/pacts?limit=1e1',
        '/pacts?limit=01',
        '/pacts?limit=%2B1',
        '/pacts?limit=1&limit=2',
        '/pacts?role=seller&role=buyer',
        '/pacts?cursor=',
      ];
      for (const path of badQueries) {
        const response = await sendJson(server, 'GET', path, headers);
        assert.equal(response.status, 400, `expected 400 for ${path}`);
        assert.equal(response.json.error, 'BAD_REQUEST');
        assert.equal(response.json.message, 'Invalid pact inbox query');
      }

      const malformedCursor = await sendJson(server, 'GET', '/pacts?cursor=not-a-cursor', headers);
      assert.equal(malformedCursor.status, 400);
      assert.equal(malformedCursor.json.error, 'INVALID_CURSOR');
      assert.equal(malformedCursor.json.details[0].code, 'malformed_token');

      const v2Cursor = Buffer.from(
        JSON.stringify({
          v: 2,
          time: '2026-01-04T00:00:00.000Z',
          id: 'pact-fixture-0001',
        }),
      ).toString('base64url');
      const unsupported = await sendJson(server, 'GET', `/pacts?cursor=${v2Cursor}`, headers);
      assert.equal(unsupported.status, 400);
      assert.equal(unsupported.json.error, 'INVALID_CURSOR');
      assert.equal(unsupported.json.details[0].code, 'unsupported_cursor_version');

      const invalidIdCursor = Buffer.from(
        JSON.stringify({
          v: 1,
          time: '2026-01-04T00:00:00.000Z',
          id: 'NOT A VALID ID',
        }),
      ).toString('base64url');
      const invalidId = await sendJson(server, 'GET', `/pacts?cursor=${invalidIdCursor}`, headers);
      assert.equal(invalidId.status, 400);
      assert.equal(invalidId.json.error, 'INVALID_CURSOR');
      assert.equal(invalidId.json.details[0].code, 'invalid_cursor_id');

      const invalidTimeCursor = Buffer.from(
        JSON.stringify({
          v: 1,
          time: 'not-a-time',
          id: 'pact-fixture-0001',
        }),
      ).toString('base64url');
      const invalidTime = await sendJson(
        server,
        'GET',
        `/pacts?cursor=${invalidTimeCursor}`,
        headers,
      );
      assert.equal(invalidTime.status, 400);
      assert.equal(invalidTime.json.details[0].code, 'invalid_cursor_time');
    } finally {
      await close();
    }
  });

  test('paginates with stable updated_at/id keyset cursors across ties and concurrent inserts', async () => {
    const store = new InMemoryPactStore();
    const auth = createTestAuth();
    const records = [
      await seedPact(store, {
        id: '11111111-1111-4111-8111-111111111111',
        seller: SELLER,
        buyer: BUYER,
        updatedAt: '2026-01-05T00:00:00.000Z',
      }),
      await seedPact(store, {
        id: '22222222-2222-4222-8222-222222222222',
        seller: SELLER,
        buyer: BUYER,
        updatedAt: '2026-01-04T00:00:00.000Z',
      }),
      await seedPact(store, {
        id: '00000000-0000-4000-8000-000000000002',
        seller: SELLER,
        buyer: BUYER,
        updatedAt: '2026-01-03T00:00:00.000Z',
      }),
      await seedPact(store, {
        id: '00000000-0000-4000-8000-000000000001',
        seller: SELLER,
        buyer: BUYER,
        updatedAt: '2026-01-03T00:00:00.000Z',
      }),
      await seedPact(store, {
        id: 'pact-fixture-0005',
        seller: SELLER,
        buyer: BUYER,
        updatedAt: '2026-01-02T00:00:00.000Z',
      }),
    ];
    const expectedIds = records.map((record) => record.id);

    const { server, close } = await startInboxServer(store, auth, {
      // Keep observed_at deterministic for the full-payload replay comparison.
      now: () => Date.parse('2026-01-10T00:00:00.000Z'),
    });
    try {
      const headers = authHeaders(auth.tokenFor(SELLER));
      const page1 = await sendJson(server, 'GET', '/pacts?limit=2', headers);
      assert.equal(page1.status, 200);
      assert.deepEqual(
        page1.json.items.map((item: any) => item.id),
        expectedIds.slice(0, 2),
      );
      assert.equal(page1.json.has_more, true);
      assert.equal(page1.json.limit, 2);
      assert.ok(typeof page1.json.next_cursor === 'string');

      const decoded = decodeInboxCursor(page1.json.next_cursor);
      assert.equal(decoded.ok, true);
      if (decoded.ok) {
        assert.deepEqual(decoded.cursor, {
          time: records[1]!.updatedAt,
          id: records[1]!.id,
        });
        assert.equal(decoded.legacy, false);
      }

      // Same cursor replayed concurrently is idempotent.
      const [page2a, page2b] = await Promise.all([
        sendJson(server, 'GET', `/pacts?limit=2&cursor=${page1.json.next_cursor}`, headers),
        sendJson(server, 'GET', `/pacts?limit=2&cursor=${page1.json.next_cursor}`, headers),
      ]);
      assert.deepEqual(page2a.json, page2b.json);
      assert.deepEqual(
        page2a.json.items.map((item: any) => item.id),
        expectedIds.slice(2, 4),
      );
      assert.equal(page2a.json.has_more, true);

      // Inserting a newer pact between pages must not duplicate or skip the
      // older keyset slice on the existing cursor.
      await seedPact(store, {
        id: '99999999-9999-4999-8999-999999999999',
        seller: SELLER,
        buyer: BUYER,
        updatedAt: '2026-01-06T00:00:00.000Z',
      });
      const page2AfterInsert = await sendJson(
        server,
        'GET',
        `/pacts?limit=2&cursor=${page1.json.next_cursor}`,
        headers,
      );
      assert.deepEqual(
        page2AfterInsert.json.items.map((item: any) => item.id),
        expectedIds.slice(2, 4),
      );

      const page3 = await sendJson(
        server,
        'GET',
        `/pacts?limit=2&cursor=${page2a.json.next_cursor}`,
        headers,
      );
      assert.deepEqual(
        page3.json.items.map((item: any) => item.id),
        [expectedIds[4]],
      );
      assert.equal(page3.json.has_more, false);
      assert.equal(page3.json.next_cursor, null);

      // A legacy unversioned {time,id} cursor remains accepted.
      const legacyAfterLast = Buffer.from(
        JSON.stringify({ time: records[4]!.updatedAt, id: records[4]!.id }),
      ).toString('base64url');
      const legacyPage = await sendJson(
        server,
        'GET',
        `/pacts?limit=2&cursor=${legacyAfterLast}`,
        headers,
      );
      assert.equal(legacyPage.status, 200);
      assert.deepEqual(legacyPage.json.items, []);
      assert.equal(legacyPage.json.has_more, false);
      assert.equal(legacyPage.json.next_cursor, null);
    } finally {
      await close();
    }
  });

  test('supports cursor encoding for legacy UUID ids and default projection semantics', async () => {
    const uuid = '550e8400-e29b-41d4-a716-446655440000';
    const token = encodeInboxCursor({ time: '2026-01-01T00:00:00.000Z', id: uuid });
    const decoded = decodeInboxCursor(token);
    assert.equal(decoded.ok, true);
    if (decoded.ok) {
      assert.equal(decoded.cursor.id, uuid);
      assert.equal(decoded.cursor.time, '2026-01-01T00:00:00.000Z');
    }
    assert.equal(decodeInboxCursor('').ok, false);

    const base = await new InMemoryPactStore().createDraft({
      seller: SELLER,
      terms: BASE_TERMS,
    });
    assert.deepEqual(defaultPactInboxProjection({ ...base, status: 'draft' }), {
      paymentStatus: 'draft',
      workStatus: 'no_delivery',
    });
    assert.deepEqual(defaultPactInboxProjection({ ...base, status: 'accepted' }), {
      paymentStatus: 'awaiting_funding',
      workStatus: 'no_delivery',
    });
    assert.deepEqual(defaultPactInboxProjection({ ...base, status: 'frozen' }), {
      paymentStatus: 'awaiting_funding',
      workStatus: 'no_delivery',
    });
    assert.deepEqual(defaultPactInboxProjection({ ...base, status: 'cancelled' }), {
      paymentStatus: 'cancelled',
      workStatus: 'no_delivery',
    });
    assert.equal(
      (await defaultPactInboxProjectionProvider.project({ ...base, status: 'draft' }))
        .paymentStatus,
      'draft',
    );
  });

  test('uses injected projection provider and fails closed/recover after provider failures', async () => {
    const store = new InMemoryPactStore();
    const auth = createTestAuth();
    await seedPact(store, { id: 'pact-fixture-0001', seller: SELLER, buyer: BUYER });

    let mode: 'good' | 'invalid' | 'throw' = 'good';
    const provider: PactInboxProjectionProvider = {
      project(pact: PactRecord): PactInboxProjection {
        if (mode === 'throw') {
          throw new Error('PRIVATE_PROVIDER_DETAIL_DO_NOT_LEAK');
        }
        if (mode === 'invalid') {
          return { paymentStatus: 'paid' as never, workStatus: 'unknown' as never };
        }
        return pact.id === 'pact-fixture-0001'
          ? { paymentStatus: 'funded', workStatus: 'approved' }
          : defaultPactInboxProjection(pact);
      },
    };

    const { server, close } = await startInboxServer(store, auth, {
      inboxProjectionProvider: provider,
    });
    try {
      const headers = authHeaders(auth.tokenFor(SELLER));
      const good = await sendJson(
        server,
        'GET',
        '/pacts?payment_status=funded&work_status=approved',
        headers,
      );
      assert.equal(good.status, 200);
      assert.equal(good.json.items.length, 1);
      assert.equal(good.json.items[0].paymentStatus, 'funded');
      assert.equal(good.json.items[0].workStatus, 'approved');

      mode = 'throw';
      const thrown = await sendJson(server, 'GET', '/pacts?payment_status=funded', headers);
      assert.equal(thrown.status, 503);
      assert.equal(thrown.json.error, 'INBOX_PROJECTION_UNAVAILABLE');
      assert.ok(!JSON.stringify(thrown.json).includes('PRIVATE_PROVIDER_DETAIL'));

      mode = 'invalid';
      const invalid = await sendJson(server, 'GET', '/pacts?work_status=approved', headers);
      assert.equal(invalid.status, 503);
      assert.equal(invalid.json.error, 'INBOX_PROJECTION_UNAVAILABLE');

      // Recovery path: once the projector is healthy again the same query succeeds.
      mode = 'good';
      const recovered = await sendJson(server, 'GET', '/pacts?payment_status=funded', headers);
      assert.equal(recovered.status, 200);
      assert.equal(recovered.json.items[0].id, 'pact-fixture-0001');
    } finally {
      await close();
    }
  });

  test('exposes as-of ledger and data-freshness metadata with stale/unknown and recovery paths', async () => {
    const store = new InMemoryPactStore();
    const auth = createTestAuth();
    await seedPact(store, { id: 'pact-fixture-0001', seller: SELLER, buyer: BUYER });

    const observedMs = Date.parse('2026-12-18T00:00:00.000Z');
    let snapshot: PactInboxAsOfSnapshot = {
      ledgerSequence: 123456,
      ledgerHash: 'ledger-hash-123456',
      ledgerClosedAt: '2026-12-17T23:59:30.000Z',
    };
    let mode: 'snapshot' | 'throw' | 'invalid' = 'snapshot';
    const asOfProvider: PactInboxAsOfProvider = {
      getSnapshot(): PactInboxAsOfSnapshot {
        if (mode === 'throw') {
          throw new Error('PRIVATE_FRESHNESS_DETAIL_DO_NOT_LEAK');
        }
        if (mode === 'invalid') {
          return {
            ledgerSequence: -1,
            ledgerHash: '',
            ledgerClosedAt: 'not-a-timestamp',
          };
        }
        return snapshot;
      },
    };

    const { server, close } = await startInboxServer(store, auth, {
      inboxAsOfProvider: asOfProvider,
      now: () => observedMs,
      inboxFreshnessMaxAgeSeconds: PACT_INBOX_DEFAULT_MAX_FRESHNESS_AGE_SECONDS,
    });
    try {
      const headers = authHeaders(auth.tokenFor(SELLER));
      const fresh = await sendJson(server, 'GET', '/pacts', headers);
      assert.equal(fresh.status, 200);
      assert.deepEqual(fresh.json.as_of, {
        ledger_sequence: 123456,
        ledger_hash: 'ledger-hash-123456',
        ledger_closed_at: '2026-12-17T23:59:30.000Z',
        observed_at: '2026-12-18T00:00:00.000Z',
      });
      assert.deepEqual(fresh.json.freshness, {
        status: 'fresh',
        age_seconds: 30,
        max_age_seconds: 60,
      });

      snapshot = {
        ledgerSequence: 123456,
        ledgerHash: 'ledger-hash-123456',
        ledgerClosedAt: '2026-12-17T23:58:00.000Z',
      };
      const stale = await sendJson(server, 'GET', '/api/pacts', headers);
      assert.equal(stale.status, 200);
      assert.equal(stale.json.freshness.status, 'stale');
      assert.equal(stale.json.freshness.age_seconds, 120);

      snapshot = {
        ledgerSequence: null,
        ledgerHash: null,
        ledgerClosedAt: null,
      };
      const unknown = await sendJson(server, 'GET', '/pacts', headers);
      assert.equal(unknown.status, 200);
      assert.deepEqual(unknown.json.as_of, {
        ledger_sequence: null,
        ledger_hash: null,
        ledger_closed_at: null,
        observed_at: '2026-12-18T00:00:00.000Z',
      });
      assert.deepEqual(unknown.json.freshness, {
        status: 'unknown',
        age_seconds: null,
        max_age_seconds: 60,
      });

      mode = 'throw';
      const failed = await sendJson(server, 'GET', '/pacts', headers);
      assert.equal(failed.status, 503);
      assert.equal(failed.json.error, 'INBOX_FRESHNESS_UNAVAILABLE');
      assert.ok(!JSON.stringify(failed.json).includes('PRIVATE_FRESHNESS_DETAIL'));

      mode = 'invalid';
      const malformed = await sendJson(server, 'GET', '/pacts', headers);
      assert.equal(malformed.status, 503);
      assert.equal(malformed.json.error, 'INBOX_FRESHNESS_UNAVAILABLE');

      // Recovery path after the indexer/freshness source becomes valid.
      mode = 'snapshot';
      const recovered = await sendJson(server, 'GET', '/pacts', headers);
      assert.equal(recovered.status, 200);
      assert.equal(recovered.json.freshness.status, 'unknown');
    } finally {
      await close();
    }

    const indexerProvider = createIndexerPactInboxAsOfProvider({
      async getCheckpoint() {
        return { sequence: 77, hash: 'ledger-77' };
      },
      async getLedger(sequence: number) {
        assert.equal(sequence, 77);
        return {
          sequence: 77,
          hash: 'ledger-77',
          previousHash: 'ledger-76',
          closedAt: '2026-12-17T23:59:55.000Z',
          events: [],
        };
      },
    });
    assert.deepEqual(await indexerProvider.getSnapshot(), {
      ledgerSequence: 77,
      ledgerHash: 'ledger-77',
      ledgerClosedAt: '2026-12-17T23:59:55.000Z',
    });

    const emptyIndexerProvider = createIndexerPactInboxAsOfProvider({
      async getCheckpoint() {
        return null;
      },
      async getLedger() {
        throw new Error('should not fetch a ledger without a checkpoint');
      },
    });
    assert.deepEqual(await emptyIndexerProvider.getSnapshot(), {
      ledgerSequence: null,
      ledgerHash: null,
      ledgerClosedAt: null,
    });

    const mismatchedIndexerProvider = createIndexerPactInboxAsOfProvider({
      async getCheckpoint() {
        return { sequence: 77, hash: 'ledger-77' };
      },
      async getLedger() {
        return {
          sequence: 78,
          hash: 'ledger-78',
          previousHash: 'ledger-77',
          closedAt: '2026-12-17T23:59:55.000Z',
          events: [],
        };
      },
    });
    await assert.rejects(async () => mismatchedIndexerProvider.getSnapshot());
  });

  test('service query returns validated shape directly and rejects tampered cursor ids', async () => {
    const store = new InMemoryPactStore();
    await seedPact(store, {
      id: 'pact-fixture-0001',
      seller: SELLER,
      buyer: BUYER,
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    const response: PactInboxResponse = await queryPactInbox({
      store,
      addresses: [SELLER],
      query: { limit: 20 },
    });
    assert.equal(response.items.length, 1);
    assert.equal(response.items[0]!.role, 'seller');
    assert.equal(response.items[0]!.paymentStatus, 'draft');
    assert.equal(response.items[0]!.workStatus, 'no_delivery');
    assert.equal(response.freshness.status, 'unknown');
    assert.equal(response.has_more, false);
    assert.equal(response.next_cursor, null);

    const tampered = Buffer.from(
      JSON.stringify({
        v: 1,
        time: '2026-01-01T00:00:00.000Z',
        id: 'uuid:not-a-uuid',
      }),
    ).toString('base64url');
    await assert.rejects(
      () =>
        queryPactInbox({
          store,
          addresses: [SELLER],
          query: { limit: 20, cursor: tampered },
        }),
      (error: unknown) =>
        error instanceof Error &&
        'code' in error &&
        (error as { code?: string }).code === 'INVALID_CURSOR',
    );
  });

  test('PostgresPactStore applies role, keyset, ordering, and limit in SQL', async () => {
    const statements: Array<{ sql: string; params: unknown[] }> = [];
    const pool = {
      async query(sql: string, params: unknown[]) {
        statements.push({ sql, params });
        return { rows: [] };
      },
    } as unknown as Pool;
    const store = new PostgresPactStore(pool);

    await store.listPactsForAddresses([SELLER.toLowerCase()], {
      role: 'buyer',
      after: { time: '2026-01-03T00:00:00.000Z', id: 'pact-fixture-0002' },
      limit: 2,
    });

    const first = statements[0]!;
    assert.match(first.sql, /buyer = ANY\(\$1\)/);
    assert.match(first.sql, /NOT \(seller = ANY\(\$1\)\)/);
    assert.match(
      first.sql,
      /\(updated_at, id COLLATE "C"\) < \(\$2::timestamptz, \$3::text COLLATE "C"\)/,
    );
    assert.match(first.sql, /ORDER BY updated_at DESC, id COLLATE "C" DESC LIMIT \$4/);
    assert.deepEqual(first.params, [[SELLER], '2026-01-03T00:00:00.000Z', 'pact-fixture-0002', 2]);

    await store.listPactsForAddresses([SELLER]);
    const second = statements[1]!;
    assert.match(
      second.sql,
      /\(seller = ANY\(\$1\) OR buyer = ANY\(\$1\) OR resolver = ANY\(\$1\)\)/,
    );
    assert.match(second.sql, /ORDER BY updated_at DESC, id COLLATE "C" DESC$/);
    assert.deepEqual(second.params, [[SELLER]]);
  });

  test('preserves the legacy bare request as unpaged while opting in on any query parameter', async () => {
    const store = new InMemoryPactStore();
    const auth = createTestAuth();
    const createdAt = '2026-01-01T00:00:00.000Z';
    for (let index = 0; index < 25; index += 1) {
      const suffix = String(index).padStart(4, '0');
      await seedPact(store, {
        id: `pact-fixture-${suffix}`,
        seller: SELLER,
        buyer: BUYER,
        createdAt,
        updatedAt: new Date(Date.parse(createdAt) + index * 1000).toISOString(),
      });
    }

    const { server, close } = await startInboxServer(store, auth);
    try {
      const headers = authHeaders(auth.tokenFor(SELLER));

      // No query string: pre-PACT-077 callers keep every visible pact. The new
      // page metadata is additive and the effective limit is the item count.
      const legacy = await sendJson(server, 'GET', '/pacts', headers);
      assert.equal(legacy.status, 200);
      assert.equal(legacy.json.items.length, 25);
      assert.equal(legacy.json.limit, 25);
      assert.equal(legacy.json.has_more, false);
      assert.equal(legacy.json.next_cursor, null);
      assert.deepEqual(legacy.json.filter, {});
      assert.ok(legacy.json.as_of);
      assert.ok(legacy.json.freshness);

      // Any explicit query parameter opts into paginated inbox semantics; a
      // filter without limit applies the documented default page size.
      const filtered = await sendJson(server, 'GET', '/pacts?role=seller', headers);
      assert.equal(filtered.status, 200);
      assert.equal(filtered.json.limit, 20);
      assert.equal(filtered.json.items.length, 20);
      assert.equal(filtered.json.has_more, true);
      assert.ok(typeof filtered.json.next_cursor === 'string');
      assert.deepEqual(filtered.json.filter, { role: 'seller' });

      const secondPage = await sendJson(
        server,
        'GET',
        `/pacts?role=seller&cursor=${filtered.json.next_cursor}`,
        headers,
      );
      assert.equal(secondPage.status, 200);
      assert.equal(secondPage.json.limit, 20);
      assert.equal(secondPage.json.items.length, 5);
      assert.equal(secondPage.json.has_more, false);
      assert.equal(secondPage.json.next_cursor, null);
      assert.equal(
        new Set([
          ...filtered.json.items.map((item: any) => item.id),
          ...secondPage.json.items.map((item: any) => item.id),
        ]).size,
        25,
      );

      // An empty bare response keeps legacy array semantics and reports 0.
      const emptyStore = new InMemoryPactStore();
      const empty = await startInboxServer(emptyStore, auth);
      try {
        const emptyLegacy = await sendJson(empty.server, 'GET', '/api/pacts', headers);
        assert.equal(emptyLegacy.status, 200);
        assert.deepEqual(emptyLegacy.json.items, []);
        assert.equal(emptyLegacy.json.limit, 0);
        assert.equal(emptyLegacy.json.has_more, false);
        assert.equal(emptyLegacy.json.next_cursor, null);
      } finally {
        await empty.close();
      }
    } finally {
      await close();
    }
  });
});
