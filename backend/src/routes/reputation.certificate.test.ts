/**
 * PACT-088: Tests for verified reputation certificate export endpoint
 *
 * These tests validate that:
 * 1. Self-reported trust scores are rejected (security requirement)
 * 2. Certificates derive only from verified sources
 * 3. Authentication and ownership are enforced
 * 4. Forged score requests cannot obtain a trusted certificate
 */

import { describe, it, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express, { Application } from 'express';
import { createReputationRouter } from './reputation';
import { ReputationCache } from '../cache/reputationCache';
import {
  PaidHistoryCorrectionService,
  InMemoryPaidHistoryProjectorStore,
  PostgresPaidHistoryCorrectionStore,
} from '../reputation/paid-history';
import { CertificateService } from '../services/CertificateService';
import type { PaidHistorySummary } from '../reputation/paid-history';

const TEST_ADDRESS = `G${'A'.repeat(55)}`;
const OTHER_ADDRESS = `G${'B'.repeat(55)}`;

// Mock the CertificateService to avoid KMS initialization in tests
const mockGenerateReputationCertificate = mock.fn(
  async (did: string, trustScore: number | null, paidHistory: PaidHistorySummary) => {
    // Return a mock JWT token
    const header = Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({
        iss: 'did:pactum:issuer',
        sub: did,
        vc: {
          '@context': ['https://www.w3.org/2018/credentials/v1'],
          type: ['VerifiableCredential', 'ReputationCredential'],
          credentialSubject: {
            id: did,
            trustScore: trustScore,
            paidHistory: {
              policyVersion: paidHistory.policyVersion,
              eligible: paidHistory.eligible,
              reasonCodes: paidHistory.reasonCodes,
              categories: paidHistory.categories,
              qualifying: paidHistory.qualifying,
            },
          },
        },
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
      }),
    ).toString('base64url');
    const signature = 'mock-signature';
    return `${header}.${payload}.${signature}`;
  },
);

(CertificateService as any).generateReputationCertificate = mockGenerateReputationCertificate;

// Helper function to make HTTP requests
function makeRequest(
  server: http.Server,
  path: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: any;
  } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: any }> {
  return new Promise((resolve, reject) => {
    const addr = server.address() as { port: number };
    const reqOptions = {
      hostname: '127.0.0.1',
      port: addr.port,
      path,
      method: options.method || 'GET',
      headers: options.headers || {},
    };

    const req = http.request(reqOptions, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const buffer = Buffer.concat(chunks);
        let body;
        try {
          body = JSON.parse(buffer.toString());
        } catch {
          body = buffer.toString();
        }
        resolve({ status: res.statusCode || 500, headers: res.headers, body });
      });
    });

    req.on('error', reject);

    if (options.body) {
      const bodyStr = JSON.stringify(options.body);
      req.setHeader('Content-Type', 'application/json');
      req.setHeader('Content-Length', Buffer.byteLength(bodyStr));
      req.write(bodyStr);
    }

    req.end();
  });
}

describe('POST /reputation/export/certificate (PACT-088)', () => {
  let app: Application;
  let server: http.Server;
  let mockCache: ReputationCache;
  let projectorStore: InMemoryPaidHistoryProjectorStore;
  let correctionService: PaidHistoryCorrectionService;

  before(async () => {
    // Reset mock call count
    mockGenerateReputationCertificate.mock.resetCalls();

    // Setup in-memory stores
    projectorStore = new InMemoryPaidHistoryProjectorStore();

    // Mock correction service: returns a rebuild result shaped like
    // RebuiltPaidHistoryResult so the read model can derive freshness evidence.
    correctionService = {
      rebuildForSubject: async () => ({
        summary: {
          policyVersion: 'pact-005.v1',
          subject: TEST_ADDRESS,
          eligible: false,
          reasonCodes: ['insufficient_qualifying_history'],
          requirements: {
            minimumQualifyingCompletedPacts: 3,
            minimumDistinctCounterparties: 2,
            maxCountedPactsPerCounterparty: 2,
          },
          categories: {
            paid: 0,
            late: 0,
            splitResolved: 0,
            refunded: 0,
            disputed: 0,
            cancelled: 0,
            legacy: 0,
          },
          qualifying: {
            total: 0,
            paidOnTime: 0,
            late: 0,
            splitResolved: 0,
            distinctCounterparties: 0,
            repeatedCounterpartyExcluded: 0,
          },
          diagnostics: {
            inputRecords: 0,
            acceptedRecords: 0,
            rejectedRecords: 0,
            duplicateRecordsIgnored: 0,
            rejectionReasons: {},
          },
        },
        facts: [],
        correctionsCount: 0,
      }),
    } as any;

    // Mock cache
    mockCache = {
      get: async () => ({ hit: false, value: null }),
    } as any;

    // Create app with router
    app = express();
    app.use(express.json());

    // Mock auth service against the real bearer-token boundary used by
    // `requireAuth` (`authenticateToken`), so these tests exercise the same
    // authentication contract as production instead of a stale header shape.
    const mockAuthService = {
      authenticateToken: async (token: string) => {
        if (token === `session-${TEST_ADDRESS}`) {
          return {
            primaryAddress: TEST_ADDRESS,
            linkedAddresses: [TEST_ADDRESS],
            sessionId: 'certificate-test-session',
            issuedAt: Math.floor(Date.now() / 1000),
            expiresAt: Math.floor(Date.now() / 1000) + 3600,
          };
        }
        throw new Error('Invalid session token');
      },
    };

    app.use(
      '/reputation',
      createReputationRouter(mockCache, undefined, {
        authService: mockAuthService as any,
        projectorStore: projectorStore as any,
        correctionService,
      }),
    );

    // Start server
    server = app.listen(0);
  });

  after(() => {
    server.close();
  });

  it('rejects request with self-reported trustScore parameter', async () => {
    const response = await makeRequest(server, '/reputation/export/certificate', {
      method: 'POST',
      headers: { Authorization: 'Bearer session-' + TEST_ADDRESS },
      body: {
        did: `did:pactum:${TEST_ADDRESS}`,
        trustScore: 95, // Attempting to forge a high score
      },
    });

    assert.equal(response.status, 400);
    assert.ok(response.body.error);
    assert.ok(response.body.details);
  });

  it('rejects request with legacy DID parameter', async () => {
    const response = await makeRequest(server, '/reputation/export/certificate', {
      method: 'POST',
      headers: { Authorization: 'Bearer session-' + TEST_ADDRESS },
      body: {
        did: `did:pactum:${TEST_ADDRESS}`,
      },
    });

    assert.equal(response.status, 400);
    assert.ok(response.body.error);
  });

  it('rejects unauthenticated requests', async () => {
    const response = await makeRequest(server, '/reputation/export/certificate', {
      method: 'POST',
      body: {
        address: TEST_ADDRESS,
      },
    });

    assert.equal(response.status, 401);
  });

  it('rejects a self-declared actor-address header without a bearer session', async () => {
    const response = await makeRequest(server, '/reputation/export/certificate', {
      method: 'POST',
      headers: { 'X-Pactum-Actor-Address': TEST_ADDRESS },
      body: {
        address: TEST_ADDRESS,
      },
    });

    assert.equal(response.status, 401);
  });

  it('rejects requests for addresses the caller does not own', async () => {
    const response = await makeRequest(server, '/reputation/export/certificate', {
      method: 'POST',
      headers: { Authorization: 'Bearer session-' + TEST_ADDRESS },
      body: {
        address: OTHER_ADDRESS, // Trying to export certificate for someone else
      },
    });

    assert.equal(response.status, 403);
    assert.ok(response.body.message.includes('address you control'));
  });

  it('accepts authenticated request with owned address', async () => {
    const response = await makeRequest(server, '/reputation/export/certificate', {
      method: 'POST',
      headers: { Authorization: 'Bearer session-' + TEST_ADDRESS },
      body: {
        address: TEST_ADDRESS,
      },
    });

    // Should succeed (200) with verified data
    assert.equal(response.status, 200);
    assert.ok(response.body.certificate);
    assert.ok(response.body.verifiedData);
    assert.equal(response.body.verifiedData.address, TEST_ADDRESS);
    assert.ok('trustScore' in response.body.verifiedData); // null is acceptable
    assert.equal(typeof response.body.verifiedData.paidHistoryEligible, 'boolean');
    assert.ok(response.body.verifiedData.policyVersion);
    // PACT-126: certificates expose the same explicit freshness envelope as
    // public paid-history reads instead of implying the indexed state is current.
    assert.ok(['fresh', 'stale'].includes(response.body.verifiedData.freshnessStatus));
    assert.ok(Array.isArray(response.body.verifiedData.freshnessReasons));
  });

  it('normalizes address to uppercase', async () => {
    const response = await makeRequest(server, '/reputation/export/certificate', {
      method: 'POST',
      headers: { Authorization: 'Bearer session-' + TEST_ADDRESS },
      body: {
        address: TEST_ADDRESS.toLowerCase(), // Send lowercase
      },
    });

    assert.equal(response.status, 200);
    assert.equal(response.body.verifiedData.address, TEST_ADDRESS); // Should be uppercase
  });

  it('rejects invalid Stellar address format', async () => {
    const response = await makeRequest(server, '/reputation/export/certificate', {
      method: 'POST',
      headers: { Authorization: 'Bearer session-' + TEST_ADDRESS },
      body: {
        address: 'not-a-valid-address',
      },
    });

    assert.equal(response.status, 400);
    assert.ok(response.body.error);
  });

  it('certificate contains only verified data sources', async () => {
    const response = await makeRequest(server, '/reputation/export/certificate', {
      method: 'POST',
      headers: { Authorization: 'Bearer session-' + TEST_ADDRESS },
      body: {
        address: TEST_ADDRESS,
      },
    });

    assert.equal(response.status, 200);

    // Decode JWT (simple base64 decode of payload for testing)
    const token = response.body.certificate;
    const parts = token.split('.');
    assert.equal(parts.length, 3, 'JWT should have 3 parts');

    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());

    // Verify structure follows W3C VC spec with verified data only
    assert.equal(payload.iss, 'did:pactum:issuer');
    assert.equal(payload.sub, `did:pactum:${TEST_ADDRESS}`);
    assert.ok(payload.vc);
    assert.ok(payload.vc.credentialSubject);
    assert.ok('trustScore' in payload.vc.credentialSubject);
    assert.ok(payload.vc.credentialSubject.paidHistory);
    assert.ok(payload.vc.credentialSubject.paidHistory.policyVersion);
    assert.equal(typeof payload.vc.credentialSubject.paidHistory.eligible, 'boolean');
  });
});
