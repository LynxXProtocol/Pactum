import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import express, { type Express } from 'express';
import request from 'supertest';
import { createDisputeCasesRouter } from './disputeCases';
import { AuthService } from '../../auth';
import pool from '../../db/timescale';

vi.mock('../../db/timescale');
vi.mock('../../logger/logger', () => ({
  logger: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  },
}));

const RESOLVER_ADDRESS = 'GRESOLVER_VALID_ADDRESS_12345678901234567890123456789012';
const BUYER_ADDRESS = 'GBUYER_VALID_ADDRESS_123456789012345678901234567890123456';
const SELLER_ADDRESS = 'GSELLER_VALID_ADDRESS_12345678901234567890123456789012345';
const OTHER_RESOLVER = 'GOTHER_RESOLVER_ADDRESS_1234567890123456789012345678901';

const mockAuthService = {
  verify: vi.fn(),
  authorizeRoleChange: vi.fn(),
} as unknown as AuthService;

function createTestApp(): Express {
  const app = express();
  app.use(express.json());

  // Mock authentication middleware
  app.use((req, _res, next) => {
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
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('GET /pacts/dispute-cases', () => {
    test('returns empty array when no cases assigned to resolver', async () => {
      vi.mocked(pool.query).mockResolvedValueOnce({
        rows: [{ total: '0' }],
        command: '',
        rowCount: 0,
        oid: 0,
        fields: [],
      } as any);

      const response = await request(app).get('/pacts/dispute-cases').expect(200);

      expect(response.body).toEqual({
        cases: [],
        total: 0,
      });

      expect(pool.query).toHaveBeenCalledWith(expect.stringContaining('SELECT COUNT(*) as total'), [
        [RESOLVER_ADDRESS],
      ]);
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

      vi.mocked(pool.query)
        .mockResolvedValueOnce({
          rows: [{ total: '1' }],
          command: '',
          rowCount: 1,
          oid: 0,
          fields: [],
        } as any)
        .mockResolvedValueOnce({
          rows: mockCases,
          command: '',
          rowCount: 1,
          oid: 0,
          fields: [],
        } as any);

      const response = await request(app).get('/pacts/dispute-cases?limit=20&offset=0').expect(200);

      expect(response.body.cases).toHaveLength(1);
      expect(response.body.cases[0]).toMatchObject({
        pactId: 'pact-1',
        status: 'frozen',
        seller: SELLER_ADDRESS,
        buyer: BUYER_ADDRESS,
        resolver: RESOLVER_ADDRESS,
        terms: {
          title: 'Delivery Service',
          description: 'Package delivery by Friday',
          amountMinor: 50000,
          currency: 'USD',
        },
      });
      expect(response.body.total).toBe(1);
    });

    test('filters out cases with conflict of interest', async () => {
      // Case where resolver is also the buyer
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

      vi.mocked(pool.query)
        .mockResolvedValueOnce({
          rows: [{ total: '2' }],
          command: '',
          rowCount: 1,
          oid: 0,
          fields: [],
        } as any)
        .mockResolvedValueOnce({
          rows: [conflictCase, validCase],
          command: '',
          rowCount: 2,
          oid: 0,
          fields: [],
        } as any);

      const response = await request(app).get('/pacts/dispute-cases').expect(200);

      // Only the valid case should be returned
      expect(response.body.cases).toHaveLength(1);
      expect(response.body.cases[0].pactId).toBe('pact-valid');
      expect(response.body.total).toBe(1);
    });

    test('validates query parameters', async () => {
      const response = await request(app).get('/pacts/dispute-cases?limit=invalid').expect(400);

      expect(response.body.error).toBe('BAD_REQUEST');
      expect(response.body.message).toContain('Invalid dispute case query parameters');
    });

    test('respects pagination parameters', async () => {
      vi.mocked(pool.query)
        .mockResolvedValueOnce({
          rows: [{ total: '1' }],
          command: '',
          rowCount: 1,
          oid: 0,
          fields: [],
        } as any)
        .mockResolvedValueOnce({
          rows: [],
          command: '',
          rowCount: 0,
          oid: 0,
          fields: [],
        } as any);

      await request(app).get('/pacts/dispute-cases?limit=50&offset=10').expect(200);

      expect(pool.query).toHaveBeenCalledWith(
        expect.stringContaining('LIMIT $2 OFFSET $3'),
        expect.arrayContaining([[RESOLVER_ADDRESS], 50, 10]),
      );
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

      vi.mocked(pool.query).mockResolvedValueOnce({
        rows: [mockCase],
        command: '',
        rowCount: 1,
        oid: 0,
        fields: [],
      } as any);

      const response = await request(app).get('/pacts/dispute-cases/pact-123').expect(200);

      expect(response.body).toMatchObject({
        pactId: 'pact-123',
        status: 'frozen',
        seller: SELLER_ADDRESS,
        buyer: BUYER_ADDRESS,
        resolver: RESOLVER_ADDRESS,
        terms: {
          title: 'Web Development',
          amountMinor: 100000,
        },
      });
    });

    test('returns 404 when pact not found', async () => {
      vi.mocked(pool.query).mockResolvedValueOnce({
        rows: [],
        command: '',
        rowCount: 0,
        oid: 0,
        fields: [],
      } as any);

      const response = await request(app).get('/pacts/dispute-cases/nonexistent').expect(404);

      expect(response.body.error).toBe('PACT_NOT_FOUND');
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

      vi.mocked(pool.query).mockResolvedValueOnce({
        rows: [mockCase],
        command: '',
        rowCount: 1,
        oid: 0,
        fields: [],
      } as any);

      const response = await request(app).get('/pacts/dispute-cases/pact-other').expect(403);

      expect(response.body.error).toBe('FORBIDDEN');
    });

    test('returns 403 when resolver has conflict of interest', async () => {
      // Resolver is also the seller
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

      vi.mocked(pool.query).mockResolvedValueOnce({
        rows: [conflictCase],
        command: '',
        rowCount: 1,
        oid: 0,
        fields: [],
      } as any);

      const response = await request(app).get('/pacts/dispute-cases/pact-conflict').expect(403);

      expect(response.body.error).toBe('CONFLICT_OF_INTEREST');
    });
  });
});
