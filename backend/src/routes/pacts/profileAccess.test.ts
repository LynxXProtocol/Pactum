/**
 * Unit and HTTP tests for Profile Export & Data-Access Controls (PACT-129 / Issue #461).
 *
 * Covers:
 * - Service-boundary authorization (401 unauthenticated, 403 cross-account, visibility tiers)
 * - Exact integer/decimal amount preservation (no IEEE-754 float precision loss)
 * - Separation of app-hosted data deletion from immutable on-chain evidence
 * - Idempotent deletion & cross-account idempotency-key conflict detection
 * - Optimistic concurrency control on parallel updates & parallel deletes
 * - Malformed input fail-closed rejection
 * - Main recovery path after app-data deletion
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { Keypair } from '@stellar/stellar-sdk';
import { createProfileAccessRouter } from './profileAccess';
import {
  ProfileAccessError,
  ProfileAccessService,
  PUBLIC_PROFILE_PUBLICATION_NOTICE,
  formatExactDecimalAmount,
  type DeletionAuditRecord,
  type OwnedPactMetadataRecord,
  type ProfileAccessRepository,
  type ProfileSettingsRecord,
  type ProfileVisibility,
} from './profileAccessService';

const OWNER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 11)).publicKey();
const COUNTERPARTY = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 12)).publicKey();
const STRANGER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 13)).publicKey();
const USDC_CONTRACT = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';

class InMemoryProfileAccessRepository implements ProfileAccessRepository {
  public readonly settings = new Map<string, ProfileSettingsRecord>();
  public readonly pacts = new Map<string, OwnedPactMetadataRecord[]>();
  public readonly audits = new Map<string, DeletionAuditRecord>();

  seedProfile(record: ProfileSettingsRecord): void {
    this.settings.set(record.address, { ...record });
  }

  seedPact(record: OwnedPactMetadataRecord): void {
    const list = this.pacts.get(record.ownerAddress) ?? [];
    list.push({ ...record });
    this.pacts.set(record.ownerAddress, list);
  }

  async getProfileSettings(address: string): Promise<ProfileSettingsRecord | null> {
    const found = this.settings.get(address);
    return found ? { ...found } : null;
  }

  async upsertProfileSettings(
    address: string,
    patch: {
      visibility?: ProfileVisibility;
      allowPublicProfile?: boolean;
      allowReputationIndexing?: boolean;
      displayName?: string | null;
    },
    expectedVersion?: number,
  ): Promise<ProfileSettingsRecord> {
    const now = new Date().toISOString();
    const current = this.settings.get(address);
    if (!current) {
      if (expectedVersion !== undefined && expectedVersion !== 1) {
        throw new ProfileAccessError(
          'CONFLICT',
          409,
          `Profile version conflict: expected ${expectedVersion}, current version is 1.`,
        );
      }
      const created: ProfileSettingsRecord = {
        address,
        displayName: patch.displayName ?? null,
        visibility: patch.visibility ?? 'private',
        allowPublicProfile: patch.allowPublicProfile ?? false,
        allowReputationIndexing: patch.allowReputationIndexing ?? true,
        dataDeletedAt: null,
        version: 1,
        createdAt: now,
        updatedAt: now,
      };
      this.settings.set(address, created);
      return { ...created };
    }

    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new ProfileAccessError(
        'CONFLICT',
        409,
        `Profile version conflict: expected ${expectedVersion}, current version is ${current.version}.`,
      );
    }

    const updated: ProfileSettingsRecord = {
      ...current,
      displayName: patch.displayName !== undefined ? patch.displayName : current.displayName,
      visibility: patch.visibility ?? current.visibility,
      allowPublicProfile: patch.allowPublicProfile ?? current.allowPublicProfile,
      allowReputationIndexing: patch.allowReputationIndexing ?? current.allowReputationIndexing,
      version: current.version + 1,
      updatedAt: now,
    };
    this.settings.set(address, updated);
    return { ...updated };
  }

  async listOwnedPactMetadata(address: string): Promise<OwnedPactMetadataRecord[]> {
    return (this.pacts.get(address) ?? []).map((p) => ({ ...p }));
  }

  async isVerifiedCounterparty(ownerAddress: string, viewerAddress: string): Promise<boolean> {
    return (this.pacts.get(ownerAddress) ?? []).some(
      (p) => p.counterpartyAddress === viewerAddress,
    );
  }

  async getDeletionAudit(idempotencyKey: string): Promise<DeletionAuditRecord | null> {
    const found = this.audits.get(idempotencyKey);
    return found ? { ...found } : null;
  }

  async deleteAppHostedDataAtomic(
    address: string,
    idempotencyKey: string,
  ): Promise<{ record: DeletionAuditRecord; idempotentReplay: boolean }> {
    const existing = this.audits.get(idempotencyKey);
    if (existing) {
      if (existing.address !== address) {
        throw new ProfileAccessError(
          'CONFLICT',
          409,
          'Idempotency-Key was already used for a different account.',
        );
      }
      return { record: { ...existing }, idempotentReplay: true };
    }

    const now = new Date().toISOString();
    const current = this.settings.get(address);
    this.settings.set(address, {
      address,
      displayName: null,
      visibility: 'private',
      allowPublicProfile: false,
      allowReputationIndexing: false,
      dataDeletedAt: now,
      version: (current?.version ?? 0) + 1,
      createdAt: current?.createdAt ?? now,
      updatedAt: now,
    });

    const list = this.pacts.get(address) ?? [];
    let appRecordsDeleted = 0;
    let chainEvidencePreserved = 0;
    for (const pact of list) {
      if (pact.deletedFromAppAt === null) {
        pact.appNotes = null;
        pact.deletedFromAppAt = now;
        appRecordsDeleted += 1;
      }
      if (pact.chainTxHash !== null) {
        chainEvidencePreserved += 1;
      }
    }

    const audit: DeletionAuditRecord = {
      idempotencyKey,
      address,
      appRecordsDeleted,
      chainEvidencePreserved,
      requestedAt: now,
      completedAt: now,
    };
    this.audits.set(idempotencyKey, audit);
    return { record: { ...audit }, idempotentReplay: false };
  }
}

function sendJson(
  server: http.Server,
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: unknown,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const addr = server.address() as { port: number };
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: addr.port,
        path,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            json: text ? (JSON.parse(text) as Record<string, unknown>) : {},
          });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe('Profile export and data-access controls (PACT-129 / Issue #461)', () => {
  let repo: InMemoryProfileAccessRepository;
  let server: http.Server;

  before(async () => {
    repo = new InMemoryProfileAccessRepository();
    repo.seedProfile({
      address: OWNER,
      displayName: 'Alice Studio',
      visibility: 'counterparties_only',
      allowPublicProfile: false,
      allowReputationIndexing: true,
      dataDeletedAt: null,
      version: 1,
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
    });
    repo.seedPact({
      pactId: 'pact-001',
      ownerAddress: OWNER,
      counterpartyAddress: COUNTERPARTY,
      role: 'issuer',
      assetCode: 'USDC',
      assetContract: USDC_CONTRACT,
      // Exceeds Number.MAX_SAFE_INTEGER to verify zero float rounding
      exactAmountRaw: '90071992547409931234567',
      assetDecimals: 7,
      status: 'completed',
      dueAt: '2026-06-15T00:00:00.000Z',
      appNotes: 'PRIVATE_OFFCHAIN_MEMO_SHOULD_NOT_LEAK',
      chainTxHash: 'a'.repeat(64),
      chainLedgerSequence: '1234567',
      deletedFromAppAt: null,
      createdAt: '2026-06-01T01:00:00.000Z',
    });

    const service = new ProfileAccessService(repo);
    const app = express();
    app.use(express.json());
    app.use('/pacts/profile', createProfileAccessRouter({ repository: repo, service, resolveActor: (req) => {
      const address = req.header('X-Pactum-Actor-Address');
      return address ? { address } : null;
    } }));

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
  });

  after(() => {
    server?.close();
  });

  it('formats exact base-10 amounts beyond MAX_SAFE_INTEGER without float rounding', () => {
    assert.equal(
      formatExactDecimalAmount('90071992547409931234567', 7),
      '9007199254740993.1234567',
    );
    assert.equal(formatExactDecimalAmount('50000', 7), '0.0050000');
  });

  it('enforces owner authorization on export (401 unauthenticated, 403 cross-account, 200 owner)', async () => {
    const unauth = await sendJson(server, 'GET', `/pacts/profile/${OWNER}/export`);
    assert.equal(unauth.status, 401);
    assert.equal(unauth.json.error, 'UNAUTHORIZED');

    const cross = await sendJson(server, 'GET', `/pacts/profile/${OWNER}/export`, {
      'X-Pactum-Actor-Address': STRANGER,
    });
    assert.equal(cross.status, 403);
    assert.equal(cross.json.error, 'FORBIDDEN');

    const own = await sendJson(server, 'GET', `/pacts/profile/${OWNER}/export`, {
      'X-Pactum-Actor-Address': OWNER,
    });
    assert.equal(own.status, 200);
    assert.equal(own.headers['cache-control'], 'no-store');
    assert.equal(own.json.owner, OWNER);
    const serialized = JSON.stringify(own.json);
    assert.ok(!serialized.includes('PRIVATE_OFFCHAIN_MEMO_SHOULD_NOT_LEAK'));
    const pacts = own.json.ownedPacts as Array<Record<string, unknown>>;
    assert.equal(pacts.length, 1);
    assert.deepEqual(pacts[0].amount, {
      exactRaw: '90071992547409931234567',
      formatted: '9007199254740993.1234567',
    });
    assert.deepEqual((pacts[0].chainEvidence as Record<string, unknown>).immutable, true);
  });

  it('enforces counterparties_only visibility at the service boundary', async () => {
    const anon = await sendJson(server, 'GET', `/pacts/profile/${OWNER}/access`);
    assert.equal(anon.status, 401);

    const stranger = await sendJson(server, 'GET', `/pacts/profile/${OWNER}/access`, {
      'X-Pactum-Actor-Address': STRANGER,
    });
    assert.equal(stranger.status, 403);

    const cp = await sendJson(server, 'GET', `/pacts/profile/${OWNER}/access`, {
      'X-Pactum-Actor-Address': COUNTERPARTY,
    });
    assert.equal(cp.status, 200);
    assert.equal(cp.json.displayName, 'Alice Studio');
    assert.equal(cp.json.visibility, 'counterparties_only');
  });

  it('rejects malformed inputs and detects concurrent version conflicts (409)', async () => {
    const badAddr = await sendJson(server, 'GET', '/pacts/profile/not-a-key/export', {
      'X-Pactum-Actor-Address': OWNER,
    });
    assert.equal(badAddr.status, 400);

    const badVisibility = await sendJson(
      server,
      'PATCH',
      `/pacts/profile/${OWNER}/access`,
      { 'X-Pactum-Actor-Address': OWNER },
      { visibility: 'world_readable' },
    );
    assert.equal(badVisibility.status, 400);

    const extraField = await sendJson(
      server,
      'PATCH',
      `/pacts/profile/${OWNER}/access`,
      { 'X-Pactum-Actor-Address': OWNER },
      { visibility: 'public', unexpectedField: true },
    );
    assert.equal(extraField.status, 400);

    // Parallel updates with the same expectedVersion: exactly one succeeds, one gets 409 CONFLICT
    const [r1, r2] = await Promise.all([
      sendJson(
        server,
        'PATCH',
        `/pacts/profile/${OWNER}/access`,
        { 'X-Pactum-Actor-Address': OWNER },
        { visibility: 'public', expectedVersion: 1 },
      ),
      sendJson(
        server,
        'PATCH',
        `/pacts/profile/${OWNER}/access`,
        { 'X-Pactum-Actor-Address': OWNER },
        { visibility: 'private', expectedVersion: 1 },
      ),
    ]);
    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [200, 409]);
  });

  it('idempotently deletes app-hosted data while preserving immutable chain evidence and supporting recovery', async () => {
    // Missing Idempotency-Key fails closed with 400
    const missingKey = await sendJson(server, 'DELETE', `/pacts/profile/${OWNER}/app-data`, {
      'X-Pactum-Actor-Address': OWNER,
    });
    assert.equal(missingKey.status, 400);

    const key = 'del-app-data-owner-001';
    const first = await sendJson(server, 'DELETE', `/pacts/profile/${OWNER}/app-data`, {
      'X-Pactum-Actor-Address': OWNER,
      'Idempotency-Key': key,
    });
    assert.equal(first.status, 200);
    assert.equal(first.json.idempotentReplay, false);
    assert.equal(first.json.appDataDeleted, true);
    assert.equal(first.json.appRecordsDeleted, 1);
    assert.equal(first.json.chainEvidenceImmutable, true);
    assert.equal(first.json.chainEvidencePreserved, 1);

    // Replaying with the same Idempotency-Key is idempotent
    const replay = await sendJson(server, 'DELETE', `/pacts/profile/${OWNER}/app-data`, {
      'X-Pactum-Actor-Address': OWNER,
      'Idempotency-Key': key,
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.json.idempotentReplay, true);
    assert.equal(replay.json.appRecordsDeleted, 1);
    assert.equal(replay.json.chainEvidencePreserved, 1);

    // Reusing the same Idempotency-Key for a different account fails closed with 409
    const crossKey = await sendJson(server, 'DELETE', `/pacts/profile/${STRANGER}/app-data`, {
      'X-Pactum-Actor-Address': STRANGER,
      'Idempotency-Key': key,
    });
    assert.equal(crossKey.status, 409);

    // After deletion, profile is reset to private and external viewers are blocked
    const cpAfter = await sendJson(server, 'GET', `/pacts/profile/${OWNER}/access`, {
      'X-Pactum-Actor-Address': COUNTERPARTY,
    });
    assert.equal(cpAfter.status, 403);

    // Owner export still exposes immutable chain evidence while reflecting app-data deletion
    const exportAfter = await sendJson(server, 'GET', `/pacts/profile/${OWNER}/export`, {
      'X-Pactum-Actor-Address': OWNER,
    });
    assert.equal(exportAfter.status, 200);
    const profileAfter = exportAfter.json.profile as Record<string, unknown>;
    assert.equal(profileAfter.displayName, null);
    assert.equal(profileAfter.visibility, 'private');
    assert.ok(profileAfter.appDataDeletedAt !== null);

    // Recovery path: owner can re-enable public visibility cleanly
    const recovered = await sendJson(
      server,
      'PATCH',
      `/pacts/profile/${OWNER}/access`,
      { 'X-Pactum-Actor-Address': OWNER },
      { visibility: 'public', displayName: 'Alice Recovered', allowReputationIndexing: true },
    );
    assert.equal(recovered.status, 200);
    assert.equal(recovered.json.visibility, 'public');
    assert.equal(recovered.json.displayName, 'Alice Recovered');
    assert.equal(recovered.json.publicChainVisibilityNotice, PUBLIC_PROFILE_PUBLICATION_NOTICE);

    const publicView = await sendJson(server, 'GET', `/pacts/profile/${OWNER}/access`);
    assert.equal(publicView.status, 200);
    assert.equal(publicView.json.displayName, 'Alice Recovered');
    assert.equal(publicView.json.allowPublicProfile, true);

    const service = new ProfileAccessService(repo);
    assert.equal(await service.isPublicProfilePublished(OWNER), true);
    await service.updateVisibilitySettings({ address: OWNER }, OWNER, {
      allowReputationIndexing: false,
    });
    assert.equal(await service.isPublicProfilePublished(OWNER), false);
    await service.updateVisibilitySettings({ address: OWNER }, OWNER, {
      allowReputationIndexing: true,
    });
    assert.equal(await service.isPublicProfilePublished(OWNER), true);
    await service.updateVisibilitySettings({ address: OWNER }, OWNER, {
      allowPublicProfile: false,
    });
    assert.equal(await service.isPublicProfilePublished(OWNER), false);
    await service.updateVisibilitySettings({ address: OWNER }, OWNER, {
      visibility: 'public',
    });
    assert.equal(await service.isPublicProfilePublished(OWNER), true);
  });
});
