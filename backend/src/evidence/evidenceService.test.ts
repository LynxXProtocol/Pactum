import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import {
  EvidenceAuditEntry,
  EvidenceError,
  EvidencePrincipal,
  EvidenceService,
  FixturePactAccessDirectory,
  InMemoryEvidenceStore,
} from './evidenceService';

const BUYER: EvidencePrincipal = { id: 'buyer-1', role: 'buyer' };
const SELLER: EvidencePrincipal = { id: 'seller-1', role: 'seller' };
const RESOLVER: EvidencePrincipal = { id: 'resolver-1', role: 'resolver' };
const OUTSIDER: EvidencePrincipal = { id: 'buyer-2', role: 'buyer' };
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n', 'ascii'), Buffer.from('delivery proof')]);

function setup(options: { disputeActive?: boolean; maxUploadBytes?: number } = {}) {
  const directory = new FixturePactAccessDirectory([
    {
      pactId: 'pact-1',
      buyerId: BUYER.id,
      sellerId: SELLER.id,
      disputeActive: options.disputeActive ?? false,
      resolverId: RESOLVER.id,
    },
    {
      pactId: 'pact-2',
      buyerId: OUTSIDER.id,
      sellerId: 'seller-2',
      disputeActive: false,
    },
  ]);
  const audit: EvidenceAuditEntry[] = [];
  let now = new Date('2026-12-17T00:00:00.000Z');
  const service = new EvidenceService({
    store: new InMemoryEvidenceStore(),
    directory,
    masterKey: randomBytes(32),
    maxUploadBytes: options.maxUploadBytes,
    now: () => now,
    audit: (entry) => audit.push(entry),
  });
  return {
    service,
    directory,
    audit,
    advanceSeconds: (seconds: number) => {
      now = new Date(now.getTime() + seconds * 1000);
    },
  };
}

async function assertEvidenceError(
  promise: Promise<unknown>,
  code: string,
  status: number,
): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof EvidenceError);
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    return true;
  });
}

test('party uploads evidence and reads it back through a short-lived token', async () => {
  const { service, audit } = setup();

  const uploaded = await service.upload(SELLER, {
    pactId: 'pact-1',
    contentType: 'application/pdf',
    bytes: PDF,
  });
  assert.equal(uploaded.version, 1);
  assert.equal(uploaded.sizeBytes, PDF.length);

  const { token } = await service.issueReadToken(BUYER, uploaded.evidenceId);
  const read = await service.readWithToken(BUYER, token);
  assert.deepEqual(read.bytes, PDF);
  assert.equal(read.sha256, uploaded.sha256);
  assert.deepEqual(
    audit.map((entry) => entry.action),
    ['uploaded', 'read_token_issued', 'read'],
  );
});

test('stored record holds ciphertext only, never plaintext', async () => {
  const store = new InMemoryEvidenceStore();
  const service = new EvidenceService({
    store,
    directory: new FixturePactAccessDirectory([
      { pactId: 'pact-1', buyerId: BUYER.id, sellerId: SELLER.id, disputeActive: false },
    ]),
    masterKey: randomBytes(32),
  });

  const uploaded = await service.upload(SELLER, {
    pactId: 'pact-1',
    contentType: 'application/pdf',
    bytes: PDF,
  });
  const record = await store.getById(uploaded.evidenceId);
  assert.ok(record);
  assert.equal(record.ciphertext.includes(Buffer.from('delivery proof')), false);
});

test('cross-tenant party to another pact cannot upload or read', async () => {
  const { service } = setup();
  const uploaded = await service.upload(SELLER, {
    pactId: 'pact-1',
    contentType: 'application/pdf',
    bytes: PDF,
  });

  await assertEvidenceError(
    service.upload(OUTSIDER, { pactId: 'pact-1', contentType: 'application/pdf', bytes: PDF }),
    'EVIDENCE_FORBIDDEN',
    403,
  );
  await assertEvidenceError(
    service.issueReadToken(OUTSIDER, uploaded.evidenceId),
    'EVIDENCE_FORBIDDEN',
    403,
  );
});

test('resolver reads only during an active dispute, and access ends with it', async () => {
  const { service, directory } = setup({ disputeActive: true });
  const uploaded = await service.upload(SELLER, {
    pactId: 'pact-1',
    contentType: 'application/pdf',
    bytes: PDF,
  });

  const { token } = await service.issueReadToken(RESOLVER, uploaded.evidenceId);
  const read = await service.readWithToken(RESOLVER, token);
  assert.deepEqual(read.bytes, PDF);

  // Dispute closes: the already-minted token must stop working, and no new
  // token may be issued.
  directory.set({
    pactId: 'pact-1',
    buyerId: BUYER.id,
    sellerId: SELLER.id,
    disputeActive: false,
    resolverId: RESOLVER.id,
  });
  await assertEvidenceError(service.readWithToken(RESOLVER, token), 'EVIDENCE_FORBIDDEN', 403);
  await assertEvidenceError(
    service.issueReadToken(RESOLVER, uploaded.evidenceId),
    'EVIDENCE_FORBIDDEN',
    403,
  );
});

test('unassigned resolver is denied even during an active dispute', async () => {
  const { service } = setup({ disputeActive: true });
  const uploaded = await service.upload(SELLER, {
    pactId: 'pact-1',
    contentType: 'application/pdf',
    bytes: PDF,
  });

  await assertEvidenceError(
    service.issueReadToken({ id: 'resolver-2', role: 'resolver' }, uploaded.evidenceId),
    'EVIDENCE_FORBIDDEN',
    403,
  );
});

test('oversized, empty, and content-spoofed uploads are rejected', async () => {
  const { service } = setup({ maxUploadBytes: 64 });

  await assertEvidenceError(
    service.upload(SELLER, {
      pactId: 'pact-1',
      contentType: 'application/pdf',
      bytes: Buffer.concat([Buffer.from('%PDF-'), randomBytes(128)]),
    }),
    'EVIDENCE_TOO_LARGE',
    413,
  );
  await assertEvidenceError(
    service.upload(SELLER, {
      pactId: 'pact-1',
      contentType: 'application/pdf',
      bytes: Buffer.alloc(0),
    }),
    'EVIDENCE_INVALID',
    400,
  );
  // Executable bytes relabeled as PDF fail magic-byte verification.
  await assertEvidenceError(
    service.upload(SELLER, {
      pactId: 'pact-1',
      contentType: 'application/pdf',
      bytes: Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]),
    }),
    'EVIDENCE_UNSUPPORTED_TYPE',
    415,
  );
  // Binary payload relabeled as text is rejected too.
  await assertEvidenceError(
    service.upload(SELLER, {
      pactId: 'pact-1',
      contentType: 'text/plain',
      bytes: Buffer.from([0x41, 0x00, 0x42]),
    }),
    'EVIDENCE_UNSUPPORTED_TYPE',
    415,
  );
});

test('versions increase monotonically per pact and uploader', async () => {
  const { service } = setup();

  const first = await service.upload(SELLER, {
    pactId: 'pact-1',
    contentType: 'application/pdf',
    bytes: PDF,
  });
  const second = await service.upload(SELLER, {
    pactId: 'pact-1',
    contentType: 'application/pdf',
    bytes: PDF,
  });
  const buyerFirst = await service.upload(BUYER, {
    pactId: 'pact-1',
    contentType: 'application/pdf',
    bytes: PDF,
  });

  assert.equal(first.version, 1);
  assert.equal(second.version, 2);
  assert.equal(buyerFirst.version, 1);
});

test('expired and tampered read tokens are rejected', async () => {
  const { service, advanceSeconds } = setup();
  const uploaded = await service.upload(SELLER, {
    pactId: 'pact-1',
    contentType: 'application/pdf',
    bytes: PDF,
  });
  const { token } = await service.issueReadToken(BUYER, uploaded.evidenceId);

  const [encoded, signature] = token.split('.');
  const forgedPayload = Buffer.from(
    JSON.stringify({ evidenceId: uploaded.evidenceId, principalId: OUTSIDER.id, exp: 9999999999 }),
    'utf8',
  ).toString('base64url');
  await assertEvidenceError(
    service.readWithToken(OUTSIDER, `${forgedPayload}.${signature}`),
    'EVIDENCE_TOKEN_INVALID',
    403,
  );
  await assertEvidenceError(service.readWithToken(SELLER, token), 'EVIDENCE_TOKEN_INVALID', 403);
  assert.ok(encoded.length > 0);

  advanceSeconds(301);
  await assertEvidenceError(service.readWithToken(BUYER, token), 'EVIDENCE_TOKEN_EXPIRED', 410);
});

test('tampered ciphertext fails decryption instead of returning wrong evidence', async () => {
  const store = new InMemoryEvidenceStore();
  const service = new EvidenceService({
    store,
    directory: new FixturePactAccessDirectory([
      { pactId: 'pact-1', buyerId: BUYER.id, sellerId: SELLER.id, disputeActive: false },
    ]),
    masterKey: randomBytes(32),
  });
  const uploaded = await service.upload(SELLER, {
    pactId: 'pact-1',
    contentType: 'application/pdf',
    bytes: PDF,
  });
  const record = await store.getById(uploaded.evidenceId);
  assert.ok(record);
  record.ciphertext[0] ^= 0xff;

  const { token } = await service.issueReadToken(BUYER, uploaded.evidenceId);
  await assert.rejects(service.readWithToken(BUYER, token));
});
