import assert from 'node:assert/strict';
import { describe, test, beforeEach, mock } from 'node:test';
import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import request from 'supertest';
import { createDisputeCasesRouter } from './disputeCases';
import type { AuthService } from '../../auth';

const RESOLVER_ADDRESS = 'GRESOLVER_VALID_ADDRESS_12345678901234567890123456789012';
const BUYER_ADDRESS = 'GBUYER_VALID_ADDRESS_123456789012345678901234567890123456';
const SELLER_ADDRESS = 'GSELLER_VALID_ADDRESS_12345678901234567890123456789012345';
const OTHER_RESOLVER = 'GOTHER_RESOLVER_ADDRESS_1234567890123456789012345678901';

// Mock pool module
let mockQueryResults: any[] = [];
const mockPool = {
  query: mock.fn(async () => {
    if (mockQueryResults.length > 0) {
      return mockQueryResults.shift();
    }
    return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] };
  }),
};

// Replace pool import
mock.module('../../db/timescale', {
  namedExports: {
    default: mockPool,
  },
});

// Mock logger
mock.module('../../logger/logger', {
  namedExports: {
    logger: {
      info: mock.fn(),
      error: mock.fn(),
      warn: mock.fn(),
    },
  },
});

const mockAuthService = {
  verify: mock.fn(),
  authorizeRoleChange: mock.fn(),
} as unknown as AuthService;

function createTestApp(): Express {
  const app = express();
  app.use(express.json());

  // Mock authentication middleware
  app.use((req: Request, _res: Response, next: NextFunction) => {
    req.auth = {
      primaryAddress: RESOLVER_ADDRESS,
      linkedAddresses: [],
      sessionId: 'test-session',
    };
    next();
  });

  app.use('/pacts/dispute-cases', createDisputeCasesRouter(mockAuthService));

  return app;
}

describe('Dispute Cases Router', () => {
  let app: Express;

  beforeEach(() => {
    app = createTestApp();
    mockQueryResults = [];
    mockPool.query.mock.resetCalls();
  });

  describe('GET /pacts/dispute-cases', () => {
    test('returns empty array when no cases assigned to resolver', async () => {
      mockQueryResults = [
        { rows: [{ total: '0' }], command: '', rowCount: 1, oid: 0, fields: [] },
      ];

      const response = await request(app).get('/pacts/dispute-cases').expect(200);

      assert.deepEqual(response.body, {
        cases: [],
        total: 0,
      });
    });

    test('returns eligible dispute cases assigned to resolver', async () => {
      const mockCases = [
        {
          id: 'pact-1',
          seller: SELLER_ADDRESS,
          buyer: BUYER_ADDRESS,
          resolver: RESOLVER_ADDRESS,
          status: 'frozen',
          currentVersion: 2,
          acceptedVersion: 1,
          terms: {
            title: 'Delivery Service',
            description: 'Package delivery by Friday',
            amountMinor: 50000,
            currency: 'USD',
            dueAt: '2026-12-25T12:00:00Z',
          },
          createdAt: '2026-12-01T10:00:00Z',
          updatedAt: '2026-12-20T15:30:00Z',
          acceptedAt: '2026-12-15T09:00:00Z',
        },
      ];

      mockQueryResults = [
        { rows: [{ total: '1' }], command: '', rowCount: 1, oid: 0, fields: [] },
        { rows: mockCases, command: '', rowCount: 1, oid: 0, fields: [] },
      ];

      const response = await request(app).get('/pacts/dispute-cases?limit=20&offset=0').expect(200);

      assert.equal(response.body.cases.length, 1);
      assert.equal(response.body.cases[0].pactId, 'pact-1');
      assert.equal(response.body.cases[0].status, 'frozen');
      assert.equal(response.body.cases[0].seller, SELLER_ADDRESS);
      assert.equal(response.body.cases[0].buyer, BUYER_ADDRESS);
      assert.equal(response.body.cases[0].resolver, RESOLVER_ADDRESS);
      assert.equal(response.body.total, 1);
    });

    test('filters out cases with conflict of interest', async () => {
      const conflictCase = {
        id: 'pact-conflict',
        seller: SELLER_ADDRESS,
        buyer: RESOLVER_ADDRESS, // Conflict: resolver is buyer
        resolver: RESOLVER_ADDRESS,
        status: 'frozen',
        currentVersion: 1,
        acceptedVersion: 1,
        terms: {
          title: 'Conflict Case',
          description: 'Should be filtered',
          amountMinor: 10000,
          currency: 'USD',
          dueAt: '2026-12-30T12:00:00Z',
        },
        createdAt: '2026-12-01T10:00:00Z',
        updatedAt: '2026-12-20T15:30:00Z',
        acceptedAt: '2026-12-15T09:00:00Z',
      };

      const validCase = {
        id: 'pact-valid',
        seller: SELLER_ADDRESS,
        buyer: BUYER_ADDRESS,
        resolver: RESOLVER_ADDRESS,
        status: 'frozen',
        currentVersion: 1,
        acceptedVersion: 1,
        terms: {
          title: 'Valid Case',
          description: 'Should be included',
          amountMinor: 20000,
          currency: 'USD',
          dueAt: '2026-12-30T12:00:00Z',
        },
        createdAt: '2026-12-01T10:00:00Z',
        updatedAt: '2026-12-20T15:30:00Z',
        acceptedAt: '2026-12-15T09:00:00Z',
      };

      mockQueryResults = [
        { rows: [{ total: '2' }], command: '', rowCount: 1, oid: 0, fields: [] },
        { rows: [conflictCase, validCase], command: '', rowCount: 2, oid: 0, fields: [] },
      ];

      const response = await request(app).get('/pacts/dispute-cases').expect(200);

      // Only the valid case should be returned
      assert.equal(response.body.cases.length, 1);
      assert.equal(response.body.cases[0].pactId, 'pact-valid');
      assert.equal(response.body.total, 1);
    });

    test('validates query parameters', async () => {
      const response = await request(app).get('/pacts/dispute-cases?limit=invalid').expect(400);

      assert.equal(response.body.error, 'BAD_REQUEST');
      assert.ok(response.body.message.includes('Invalid dispute case query parameters'));
    });
  });

  describe('GET /pacts/dispute-cases/:pactId', () => {
    test('returns dispute case details for assigned resolver', async () => {
      const mockCase = {
        id: 'pact-123',
        seller: SELLER_ADDRESS,
        buyer: BUYER_ADDRESS,
        resolver: RESOLVER_ADDRESS,
        status: 'frozen',
        currentVersion: 2,
        acceptedVersion: 1,
        terms: {
          title: 'Web Development',
          description: 'Build landing page',
          amountMinor: 100000,
          currency: 'USD',
          dueAt: '2026-12-31T23:59:59Z',
        },
        createdAt: '2026-12-01T10:00:00Z',
        updatedAt: '2026-12-20T15:30:00Z',
        acceptedAt: '2026-12-15T09:00:00Z',
      };

      mockQueryResults = [
        { rows: [mockCase], command: '', rowCount: 1, oid: 0, fields: [] },
      ];

      const response = await request(app).get('/pacts/dispute-cases/pact-123').expect(200);

      assert.equal(response.body.pactId, 'pact-123');
      assert.equal(response.body.status, 'frozen');
      assert.equal(response.body.seller, SELLER_ADDRESS);
      assert.equal(response.body.buyer, BUYER_ADDRESS);
      assert.equal(response.body.resolver, RESOLVER_ADDRESS);
      assert.equal(response.body.terms.title, 'Web Development');
      assert.equal(response.body.terms.amountMinor, 100000);
    });

    test('returns 404 when pact not found', async () => {
      mockQueryResults = [
        { rows: [], command: '', rowCount: 0, oid: 0, fields: [] },
      ];

      const response = await request(app).get('/pacts/dispute-cases/nonexistent').expect(404);

      assert.equal(response.body.error, 'PACT_NOT_FOUND');
    });

    test('returns 403 when resolver is not assigned to case', async () => {
      const mockCase = {
        id: 'pact-other',
        seller: SELLER_ADDRESS,
        buyer: BUYER_ADDRESS,
        resolver: OTHER_RESOLVER, // Different resolver
        status: 'frozen',
        currentVersion: 1,
        acceptedVersion: 1,
        terms: {
          title: 'Other Case',
          description: 'Not for this resolver',
          amountMinor: 50000,
          currency: 'USD',
          dueAt: '2026-12-25T12:00:00Z',
        },
        createdAt: '2026-12-01T10:00:00Z',
        updatedAt: '2026-12-20T15:30:00Z',
        acceptedAt: '2026-12-15T09:00:00Z',
      };

      mockQueryResults = [
        { rows: [mockCase], command: '', rowCount: 1, oid: 0, fields: [] },
      ];

      const response = await request(app).get('/pacts/dispute-cases/pact-other').expect(403);

      assert.equal(response.body.error, 'FORBIDDEN');
    });

    test('returns 403 when resolver has conflict of interest', async () => {
      const conflictCase = {
        id: 'pact-conflict',
        seller: RESOLVER_ADDRESS, // Conflict: resolver is seller
        buyer: BUYER_ADDRESS,
        resolver: RESOLVER_ADDRESS,
        status: 'frozen',
        currentVersion: 1,
        acceptedVersion: 1,
        terms: {
          title: 'Conflict Case',
          description: 'Resolver cannot access',
          amountMinor: 30000,
          currency: 'USD',
          dueAt: '2026-12-28T12:00:00Z',
        },
        createdAt: '2026-12-01T10:00:00Z',
        updatedAt: '2026-12-20T15:30:00Z',
        acceptedAt: '2026-12-15T09:00:00Z',
      };

      mockQueryResults = [
        { rows: [conflictCase], command: '', rowCount: 1, oid: 0, fields: [] },
      ];

      const response = await request(app).get('/pacts/dispute-cases/pact-conflict').expect(403);

      assert.equal(response.body.error, 'CONFLICT_OF_INTEREST');
    });
  });
});
