/**
 * PACT-088: Tests for verified reputation certificate export endpoint
 *
 * These tests validate that:
 * 1. Self-reported trust scores are rejected (security requirement)
 * 2. Certificates derive only from verified sources
 * 3. Authentication and ownership are enforced
 * 4. Forged score requests cannot obtain a trusted certificate
 */

import { describe, it, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import express, { Application } from 'express';
import { createReputationRouter } from './reputation';
import { ReputationCache } from '../cache/reputationCache';
import {
  PaidHistoryCorrectionService,
  PaidHistoryProjector,
  InMemoryPaidHistoryProjectionStore,
  InMemoryPaidPactRecordRepository,
} from '../reputation/paid-history';
import { CertificateService } from '../services/CertificateService';

const TEST_ADDRESS = 'GABC1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ234567890ABC';
const OTHER_ADDRESS = 'GDEF1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ234567890DEF';

// Mock the CertificateService to avoid KMS initialization in tests
const mockGenerateReputationCertificate = mock.fn(async (did, trustScore, paidHistory) => {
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
});

(CertificateService as any).generateReputationCertificate = mockGenerateReputationCertificate;

describe('POST /reputation/export/certificate (PACT-088)', () => {
  let app: Application;
  let mockCache: ReputationCache;
  let projectorStore: InMemoryPaidHistoryProjectionStore;
  let recordRepo: InMemoryPaidPactRecordRepository;
  let projector: PaidHistoryProjector;
  let correctionService: PaidHistoryCorrectionService;

  beforeEach(() => {
    // Reset mock call count
    mockGenerateReputationCertificate.mock.resetCalls();

    // Setup in-memory stores
    projectorStore = new InMemoryPaidHistoryProjectionStore();
    recordRepo = new InMemoryPaidPactRecordRepository();
    projector = new PaidHistoryProjector({ projectorStore, recordRepository: recordRepo });
    correctionService = new PaidHistoryCorrectionService({
      projectorStore,
      correctionStore: { listCorrections: async () => [] } as any,
    });

    // Mock cache
    mockCache = {
      get: async () => ({ hit: false, value: null }),
    } as any;

    // Create app with router
    app = express();
    app.use(express.json());

    // Mock auth service that accepts TEST_ADDRESS
    const mockAuthService = {
      verifyAuthToken: async (token: string) => {
        if (token === 'valid-token') {
          return {
            primaryAddress: TEST_ADDRESS,
            addresses: [TEST_ADDRESS],
            expiresAt: Date.now() + 3600000,
          };
        }
        throw new Error('Invalid token');
      },
    };

    app.use(
      '/reputation',
      createReputationRouter(mockCache, undefined, {
        authService: mockAuthService as any,
        projectorStore,
        correctionService,
      }),
    );
  });

  it('rejects request with self-reported trustScore parameter', async () => {
    const response = await request(app)
      .post('/reputation/export/certificate')
      .set('X-Pactum-Actor-Address', TEST_ADDRESS)
      .send({
        did: `did:pactum:${TEST_ADDRESS}`,
        trustScore: 95, // Attempting to forge a high score
      });

    assert.equal(response.status, 400);
    assert.ok(response.body.error);
    assert.ok(response.body.details);
  });

  it('rejects request with legacy DID parameter', async () => {
    const response = await request(app)
      .post('/reputation/export/certificate')
      .set('X-Pactum-Actor-Address', TEST_ADDRESS)
      .send({
        did: `did:pactum:${TEST_ADDRESS}`,
      });

    assert.equal(response.status, 400);
    assert.ok(response.body.error);
  });

  it('rejects unauthenticated requests', async () => {
    const response = await request(app).post('/reputation/export/certificate').send({
      address: TEST_ADDRESS,
    });

    assert.equal(response.status, 401);
  });

  it('rejects requests for addresses the caller does not own', async () => {
    const response = await request(app)
      .post('/reputation/export/certificate')
      .set('X-Pactum-Actor-Address', TEST_ADDRESS)
      .send({
        address: OTHER_ADDRESS, // Trying to export certificate for someone else
      });

    assert.equal(response.status, 403);
    assert.ok(response.body.message.includes('address you control'));
  });

  it('accepts authenticated request with owned address', async () => {
    const response = await request(app)
      .post('/reputation/export/certificate')
      .set('X-Pactum-Actor-Address', TEST_ADDRESS)
      .send({
        address: TEST_ADDRESS,
      });

    // Should succeed (200) with verified data
    assert.equal(response.status, 200);
    assert.ok(response.body.certificate);
    assert.ok(response.body.verifiedData);
    assert.equal(response.body.verifiedData.address, TEST_ADDRESS);
    assert.ok('trustScore' in response.body.verifiedData); // null is acceptable
    assert.equal(typeof response.body.verifiedData.paidHistoryEligible, 'boolean');
    assert.ok(response.body.verifiedData.policyVersion);
  });

  it('normalizes address to uppercase', async () => {
    const response = await request(app)
      .post('/reputation/export/certificate')
      .set('X-Pactum-Actor-Address', TEST_ADDRESS)
      .send({
        address: TEST_ADDRESS.toLowerCase(), // Send lowercase
      });

    assert.equal(response.status, 200);
    assert.equal(response.body.verifiedData.address, TEST_ADDRESS); // Should be uppercase
  });

  it('rejects invalid Stellar address format', async () => {
    const response = await request(app)
      .post('/reputation/export/certificate')
      .set('X-Pactum-Actor-Address', TEST_ADDRESS)
      .send({
        address: 'not-a-valid-address',
      });

    assert.equal(response.status, 400);
    assert.ok(response.body.error);
  });

  it('certificate contains only verified data sources', async () => {
    const response = await request(app)
      .post('/reputation/export/certificate')
      .set('X-Pactum-Actor-Address', TEST_ADDRESS)
      .send({
        address: TEST_ADDRESS,
      });

    assert.equal(response.status, 200);

    // Decode JWT (simple base64 decode of payload for testing)
    const token = response.body.certificate;
    const parts = token.split('.');
    assert.equal(parts.length, 3, 'JWT should have 3 parts');

    const payload = JSON.parse(Buffer.from(parts[1], 'base64').toString());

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
