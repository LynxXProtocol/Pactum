/**
 * Profile export and data-access control service (PACT-129 / Issue #461).
 *
 * Enforces owner authorization at the service boundary, exports owned pact metadata
 * and profile settings with exact integer/decimal amounts (never float-rounded),
 * supports optimistic-concurrency visibility updates, and cleanly separates
 * idempotent deletion of app-hosted data from immutable on-chain evidence.
 */
import type { Pool } from 'pg';
import { z } from 'zod';

/** Stellar public key pattern — 56-char base32 starting with G. */
export const STELLAR_ADDRESS_RE = /^G[A-Z2-7]{55}$/;

/** Bounded idempotency key pattern (8..128 URL-safe characters). */
export const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;

export type ProfileVisibility = 'private' | 'counterparties_only' | 'public';

export interface ActorContext {
  readonly address: string;
}

export interface ProfileSettingsRecord {
  address: string;
  displayName: string | null;
  visibility: ProfileVisibility;
  allowPublicProfile: boolean;
  allowReputationIndexing: boolean;
  dataDeletedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface OwnedPactMetadataRecord {
  pactId: string;
  ownerAddress: string;
  counterpartyAddress: string;
  role: 'issuer' | 'counterparty';
  assetCode: string;
  assetContract: string | null;
  exactAmountRaw: string;
  assetDecimals: number;
  status: string;
  dueAt: string | null;
  appNotes: string | null;
  chainTxHash: string | null;
  chainLedgerSequence: string | null;
  deletedFromAppAt: string | null;
  createdAt: string;
}

export interface DeletionAuditRecord {
  idempotencyKey: string;
  address: string;
  appRecordsDeleted: number;
  chainEvidencePreserved: number;
  requestedAt: string;
  completedAt: string;
}

export interface ProfileExportPayload {
  schemaVersion: '1.0.0';
  exportedAt: string;
  owner: string;
  profile: {
    displayName: string | null;
    visibility: ProfileVisibility;
    allowPublicProfile: boolean;
    allowReputationIndexing: boolean;
    version: number;
    appDataDeletedAt: string | null;
  };
  ownedPacts: Array<{
    pactId: string;
    role: 'issuer' | 'counterparty';
    counterpartyAddress: string;
    asset: {
      code: string;
      contract: string | null;
      decimals: number;
    };
    amount: {
      exactRaw: string;
      formatted: string;
    };
    status: string;
    dueAt: string | null;
    appDataDeletedAt: string | null;
    chainEvidence: {
      immutable: true;
      txHash: string | null;
      ledgerSequence: string | null;
      notice: string;
    };
  }>;
  dataSeparationNotice: string;
}

export interface PublicProfileView {
  address: string;
  visibility: ProfileVisibility;
  displayName: string | null;
  allowPublicProfile: boolean;
  allowReputationIndexing: boolean;
  version: number;
  appDataDeleted: boolean;
}

export interface AppDataDeletionResult {
  address: string;
  idempotencyKey: string;
  idempotentReplay: boolean;
  appDataDeleted: true;
  appRecordsDeleted: number;
  chainEvidenceImmutable: true;
  chainEvidencePreserved: number;
  deletedAt: string;
  notice: string;
}

export type ProfileAccessErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'BAD_REQUEST'
  | 'CONFLICT';

export class ProfileAccessError extends Error {
  readonly code: ProfileAccessErrorCode;
  readonly statusCode: number;

  constructor(code: ProfileAccessErrorCode, statusCode: number, message: string) {
    super(message);
    this.name = 'ProfileAccessError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export const updateVisibilitySchema = z
  .object({
    visibility: z.enum(['private', 'counterparties_only', 'public']).optional(),
    allowPublicProfile: z.boolean().optional(),
    allowReputationIndexing: z.boolean().optional(),
    displayName: z.string().trim().min(1).max(80).nullable().optional(),
    expectedVersion: z.number().int().positive().optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.visibility !== undefined ||
      v.allowPublicProfile !== undefined ||
      v.allowReputationIndexing !== undefined ||
      v.displayName !== undefined,
    { message: 'At least one profile setting field must be provided.' },
  );

export type UpdateVisibilityInput = z.infer<typeof updateVisibilitySchema>;

export interface ProfileAccessRepository {
  getProfileSettings(address: string): Promise<ProfileSettingsRecord | null>;
  upsertProfileSettings(
    address: string,
    patch: {
      visibility?: ProfileVisibility;
      allowPublicProfile?: boolean;
      allowReputationIndexing?: boolean;
      displayName?: string | null;
    },
    expectedVersion?: number,
  ): Promise<ProfileSettingsRecord>;
  listOwnedPactMetadata(address: string): Promise<OwnedPactMetadataRecord[]>;
  isVerifiedCounterparty(ownerAddress: string, viewerAddress: string): Promise<boolean>;
  getDeletionAudit(idempotencyKey: string): Promise<DeletionAuditRecord | null>;
  deleteAppHostedDataAtomic(
    address: string,
    idempotencyKey: string,
  ): Promise<{ record: DeletionAuditRecord; idempotentReplay: boolean }>;
}

const CHAIN_EVIDENCE_NOTICE =
  'On-chain Stellar/Soroban ledger records and transaction hashes are immutable and cannot be erased by application deletion.';

const DATA_SEPARATION_NOTICE =
  'App-hosted metadata (profile display name, visibility preferences, and private app notes) can be deleted at any time without affecting immutable Stellar/Soroban chain evidence.';

export const PUBLIC_PROFILE_PUBLICATION_NOTICE =
  'Disabling public profile visibility or reputation indexing hides the app-hosted aggregate, but cannot erase settlement records already on public Stellar/Soroban ledgers. Selected receipt links must be revoked separately.';

/**
 * Format an exact base-10 integer string with `decimals` fractional digits
 * without passing through IEEE-754 floating point (preserves arbitrary precision).
 */
export function formatExactDecimalAmount(exactRaw: string, decimals: number): string {
  const trimmed = exactRaw.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    throw new ProfileAccessError(
      'BAD_REQUEST',
      400,
      'Stored pact amount is not a valid exact integer string.',
    );
  }
  if (decimals <= 0) return trimmed;
  const negative = trimmed.startsWith('-');
  const digits = negative ? trimmed.slice(1) : trimmed;
  const padded = digits.padStart(decimals + 1, '0');
  const intPart = padded.slice(0, padded.length - decimals);
  const fracPart = padded.slice(padded.length - decimals);
  return negative ? `-${intPart}.${fracPart}` : `${intPart}.${fracPart}`;
}

function assertValidStellarAddress(address: string, label: string): string {
  const trimmed = address.trim();
  if (!STELLAR_ADDRESS_RE.test(trimmed)) {
    throw new ProfileAccessError(
      'BAD_REQUEST',
      400,
      `${label} must be a valid Stellar public key (G... 56 characters).`,
    );
  }
  return trimmed;
}

function assertOwnerAuthorization(
  actor: ActorContext | null | undefined,
  targetAddress: string,
): string {
  if (!actor || !actor.address) {
    throw new ProfileAccessError(
      'UNAUTHORIZED',
      401,
      'Authentication is required to access or modify profile data.',
    );
  }
  const actorAddr = assertValidStellarAddress(actor.address, 'actor address');
  const targetAddr = assertValidStellarAddress(targetAddress, 'address');
  if (actorAddr !== targetAddr) {
    throw new ProfileAccessError(
      'FORBIDDEN',
      403,
      'You are not authorized to access or modify another account profile.',
    );
  }
  return targetAddr;
}

function defaultSettingsFor(address: string): ProfileSettingsRecord {
  const now = new Date().toISOString();
  return {
    address,
    displayName: null,
    visibility: 'private',
    allowPublicProfile: false,
    allowReputationIndexing: true,
    dataDeletedAt: null,
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
}

export class ProfileAccessService {
  constructor(private readonly repo: ProfileAccessRepository) {}

  /**
   * Export owned pact metadata and profile settings with exact amounts.
   * Owner-only; fails closed for unauthenticated or cross-account requests.
   */
  async exportProfile(
    actor: ActorContext | null | undefined,
    targetAddress: string,
  ): Promise<ProfileExportPayload> {
    const owner = assertOwnerAuthorization(actor, targetAddress);
    const [settings, pacts] = await Promise.all([
      this.repo.getProfileSettings(owner),
      this.repo.listOwnedPactMetadata(owner),
    ]);
    const resolved = settings ?? defaultSettingsFor(owner);

    return {
      schemaVersion: '1.0.0',
      exportedAt: new Date().toISOString(),
      owner,
      profile: {
        displayName: resolved.displayName,
        visibility: resolved.visibility,
        allowPublicProfile: resolved.allowPublicProfile,
        allowReputationIndexing: resolved.allowReputationIndexing,
        version: resolved.version,
        appDataDeletedAt: resolved.dataDeletedAt,
      },
      ownedPacts: pacts.map((p) => ({
        pactId: p.pactId,
        role: p.role,
        counterpartyAddress: p.counterpartyAddress,
        asset: {
          code: p.assetCode,
          contract: p.assetContract,
          decimals: p.assetDecimals,
        },
        amount: {
          exactRaw: p.exactAmountRaw,
          formatted: formatExactDecimalAmount(p.exactAmountRaw, p.assetDecimals),
        },
        status: p.status,
        dueAt: p.dueAt,
        appDataDeletedAt: p.deletedFromAppAt,
        chainEvidence: {
          immutable: true,
          txHash: p.chainTxHash,
          ledgerSequence: p.chainLedgerSequence,
          notice: CHAIN_EVIDENCE_NOTICE,
        },
      })),
      dataSeparationNotice: DATA_SEPARATION_NOTICE,
    };
  }

  /**
   * Read app-hosted profile visibility view, enforcing visibility controls at
   * the service boundary (private by default — fail closed).
   */
  async getVisibleProfile(
    viewer: ActorContext | null | undefined,
    targetAddress: string,
  ): Promise<PublicProfileView> {
    const target = assertValidStellarAddress(targetAddress, 'address');
    const viewerAddr = viewer?.address
      ? assertValidStellarAddress(viewer.address, 'viewer address')
      : null;

    const settings = (await this.repo.getProfileSettings(target)) ?? defaultSettingsFor(target);
    const isOwner = viewerAddr === target;

    if (!isOwner) {
      if (settings.visibility === 'private') {
        throw new ProfileAccessError(
          'FORBIDDEN',
          403,
          'This profile is private and not visible to external viewers.',
        );
      }
      if (settings.visibility === 'counterparties_only') {
        if (!viewerAddr) {
          throw new ProfileAccessError(
            'UNAUTHORIZED',
            401,
            'Authentication is required to view counterparty-restricted profiles.',
          );
        }
        const isCounterparty = await this.repo.isVerifiedCounterparty(target, viewerAddr);
        if (!isCounterparty) {
          throw new ProfileAccessError(
            'FORBIDDEN',
            403,
            'This profile is restricted to verified pact counterparties.',
          );
        }
      }
      if (settings.visibility === 'public' && !settings.allowPublicProfile) {
        throw new ProfileAccessError(
          'FORBIDDEN',
          403,
          'Public profile visibility is disabled for this account.',
        );
      }
    }

    return {
      address: target,
      visibility: settings.visibility,
      displayName: settings.displayName,
      allowPublicProfile: settings.allowPublicProfile,
      allowReputationIndexing: settings.allowReputationIndexing,
      version: settings.version,
      appDataDeleted: settings.dataDeletedAt !== null,
    };
  }

  /**
   * Public paid-history aggregates are published only while the owner enables
   * public profile visibility and reputation indexing. Missing settings remain private.
   */
  async isPublicProfilePublished(targetAddress: string): Promise<boolean> {
    const target = assertValidStellarAddress(targetAddress, 'address');
    const settings = await this.repo.getProfileSettings(target);
    return settings?.visibility === 'public' &&
      settings.allowPublicProfile &&
      settings.allowReputationIndexing;
  }

  /**
   * Update app-hosted visibility and profile settings with optimistic concurrency control.
   */
  async updateVisibilitySettings(
    actor: ActorContext | null | undefined,
    targetAddress: string,
    rawInput: unknown,
  ): Promise<ProfileSettingsRecord> {
    const owner = assertOwnerAuthorization(actor, targetAddress);
    const parsed = updateVisibilitySchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ProfileAccessError(
        'BAD_REQUEST',
        400,
        parsed.error.issues.map((i) => i.message).join('; '),
      );
    }

    const { expectedVersion, ...patch } = parsed.data;
    // Keep visibility and allowPublicProfile consistent if caller toggles visibility
    const normalizedPatch = {
      ...patch,
      ...(patch.visibility === 'public' && patch.allowPublicProfile === undefined
        ? { allowPublicProfile: true }
        : {}),
      ...(patch.visibility !== undefined &&
      patch.visibility !== 'public' &&
      patch.allowPublicProfile === undefined
        ? { allowPublicProfile: false }
        : {}),
    };

    return this.repo.upsertProfileSettings(owner, normalizedPatch, expectedVersion);
  }

  /**
   * Idempotently delete app-hosted profile and pact metadata while explicitly
   * separating and preserving immutable on-chain evidence references.
   */
  async deleteAppHostedData(
    actor: ActorContext | null | undefined,
    targetAddress: string,
    idempotencyKey: string | undefined,
  ): Promise<AppDataDeletionResult> {
    const owner = assertOwnerAuthorization(actor, targetAddress);
    const key = typeof idempotencyKey === 'string' ? idempotencyKey.trim() : '';
    if (!IDEMPOTENCY_KEY_RE.test(key)) {
      throw new ProfileAccessError(
        'BAD_REQUEST',
        400,
        'A valid Idempotency-Key header (8-128 URL-safe characters) is required.',
      );
    }

    const { record, idempotentReplay } = await this.repo.deleteAppHostedDataAtomic(
      owner,
      key,
    );

    return {
      address: owner,
      idempotencyKey: record.idempotencyKey,
      idempotentReplay,
      appDataDeleted: true,
      appRecordsDeleted: record.appRecordsDeleted,
      chainEvidenceImmutable: true,
      chainEvidencePreserved: record.chainEvidencePreserved,
      deletedAt: record.completedAt,
      notice: CHAIN_EVIDENCE_NOTICE,
    };
  }
}

/**
 * PostgreSQL / TimescaleDB implementation of ProfileAccessRepository.
 */
export class PostgresProfileAccessRepository implements ProfileAccessRepository {
  constructor(private readonly db: Pool) {}

  async getProfileSettings(address: string): Promise<ProfileSettingsRecord | null> {
    const res = await this.db.query<{
      address: string;
      display_name: string | null;
      visibility: ProfileVisibility;
      allow_public_profile: boolean;
      allow_reputation_indexing: boolean;
      data_deleted_at: Date | null;
      version: number;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT address, display_name, visibility, allow_public_profile,
              allow_reputation_indexing, data_deleted_at, version, created_at, updated_at
       FROM user_profile_settings
       WHERE address = $1`,
      [address],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      address: row.address,
      displayName: row.display_name,
      visibility: row.visibility,
      allowPublicProfile: row.allow_public_profile,
      allowReputationIndexing: row.allow_reputation_indexing,
      dataDeletedAt: row.data_deleted_at ? row.data_deleted_at.toISOString() : null,
      version: Number(row.version),
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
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
    const existing = await this.getProfileSettings(address);
    if (!existing) {
      if (expectedVersion !== undefined && expectedVersion !== 1) {
        throw new ProfileAccessError(
          'CONFLICT',
          409,
          `Profile version conflict: expected ${expectedVersion}, current version is 1.`,
        );
      }
      const res = await this.db.query(
        `INSERT INTO user_profile_settings
           (address, display_name, visibility, allow_public_profile, allow_reputation_indexing, version)
         VALUES ($1, $2, $3, $4, $5, 1)
         ON CONFLICT (address) DO NOTHING
         RETURNING address, display_name, visibility, allow_public_profile,
                   allow_reputation_indexing, data_deleted_at, version, created_at, updated_at`,
        [
          address,
          patch.displayName ?? null,
          patch.visibility ?? 'private',
          patch.allowPublicProfile ?? false,
          patch.allowReputationIndexing ?? true,
        ],
      );
      if (res.rows[0]) {
        const row = res.rows[0];
        return {
          address: row.address,
          displayName: row.display_name,
          visibility: row.visibility,
          allowPublicProfile: row.allow_public_profile,
          allowReputationIndexing: row.allow_reputation_indexing,
          dataDeletedAt: row.data_deleted_at ? row.data_deleted_at.toISOString() : null,
          version: Number(row.version),
          createdAt: row.created_at.toISOString(),
          updatedAt: row.updated_at.toISOString(),
        };
      }
    }

    const current = existing ?? (await this.getProfileSettings(address))!;
    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new ProfileAccessError(
        'CONFLICT',
        409,
        `Profile version conflict: expected ${expectedVersion}, current version is ${current.version}.`,
      );
    }

    const nextDisplayName =
      patch.displayName !== undefined ? patch.displayName : current.displayName;
    const nextVisibility = patch.visibility ?? current.visibility;
    const nextAllowPublic = patch.allowPublicProfile ?? current.allowPublicProfile;
    const nextAllowReputation =
      patch.allowReputationIndexing ?? current.allowReputationIndexing;

    const updateRes = await this.db.query(
      `UPDATE user_profile_settings
       SET display_name = $2,
           visibility = $3,
           allow_public_profile = $4,
           allow_reputation_indexing = $5,
           version = version + 1,
           updated_at = NOW()
       WHERE address = $1 AND version = $6
       RETURNING address, display_name, visibility, allow_public_profile,
                 allow_reputation_indexing, data_deleted_at, version, created_at, updated_at`,
      [
        address,
        nextDisplayName,
        nextVisibility,
        nextAllowPublic,
        nextAllowReputation,
        current.version,
      ],
    );

    const updated = updateRes.rows[0];
    if (!updated) {
      throw new ProfileAccessError(
        'CONFLICT',
        409,
        'Concurrent profile update detected; retry with the latest version.',
      );
    }
    return {
      address: updated.address,
      displayName: updated.display_name,
      visibility: updated.visibility,
      allowPublicProfile: updated.allow_public_profile,
      allowReputationIndexing: updated.allow_reputation_indexing,
      dataDeletedAt: updated.data_deleted_at ? updated.data_deleted_at.toISOString() : null,
      version: Number(updated.version),
      createdAt: updated.created_at.toISOString(),
      updatedAt: updated.updated_at.toISOString(),
    };
  }

  async listOwnedPactMetadata(address: string): Promise<OwnedPactMetadataRecord[]> {
    const res = await this.db.query<{
      pact_id: string;
      owner_address: string;
      counterparty_address: string;
      role: 'issuer' | 'counterparty';
      asset_code: string;
      asset_contract: string | null;
      exact_amount_raw: string;
      asset_decimals: number;
      status: string;
      due_at: Date | null;
      app_notes: string | null;
      chain_tx_hash: string | null;
      chain_ledger_sequence: string | null;
      deleted_from_app_at: Date | null;
      created_at: Date;
    }>(
      `SELECT pact_id, owner_address, counterparty_address, role, asset_code,
              asset_contract, exact_amount_raw, asset_decimals, status, due_at,
              app_notes, chain_tx_hash, chain_ledger_sequence::text,
              deleted_from_app_at, created_at
       FROM pact_app_metadata
       WHERE owner_address = $1
       ORDER BY created_at DESC, pact_id DESC`,
      [address],
    );
    return res.rows.map((r) => ({
      pactId: r.pact_id,
      ownerAddress: r.owner_address,
      counterpartyAddress: r.counterparty_address,
      role: r.role,
      assetCode: r.asset_code,
      assetContract: r.asset_contract,
      exactAmountRaw: r.exact_amount_raw,
      assetDecimals: Number(r.asset_decimals),
      status: r.status,
      dueAt: r.due_at ? r.due_at.toISOString() : null,
      appNotes: r.app_notes,
      chainTxHash: r.chain_tx_hash,
      chainLedgerSequence: r.chain_ledger_sequence,
      deletedFromAppAt: r.deleted_from_app_at ? r.deleted_from_app_at.toISOString() : null,
      createdAt: r.created_at.toISOString(),
    }));
  }

  async isVerifiedCounterparty(
    ownerAddress: string,
    viewerAddress: string,
  ): Promise<boolean> {
    const res = await this.db.query(
      `SELECT 1 FROM pact_app_metadata
       WHERE owner_address = $1 AND counterparty_address = $2
       LIMIT 1`,
      [ownerAddress, viewerAddress],
    );
    return res.rows.length > 0;
  }

  async getDeletionAudit(idempotencyKey: string): Promise<DeletionAuditRecord | null> {
    const res = await this.db.query<{
      idempotency_key: string;
      address: string;
      app_records_deleted: number;
      chain_evidence_preserved: number;
      requested_at: Date;
      completed_at: Date;
    }>(
      `SELECT idempotency_key, address, app_records_deleted, chain_evidence_preserved,
              requested_at, completed_at
       FROM profile_deletion_audit
       WHERE idempotency_key = $1`,
      [idempotencyKey],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      idempotencyKey: row.idempotency_key,
      address: row.address,
      appRecordsDeleted: Number(row.app_records_deleted),
      chainEvidencePreserved: Number(row.chain_evidence_preserved),
      requestedAt: row.requested_at.toISOString(),
      completedAt: row.completed_at.toISOString(),
    };
  }

  async deleteAppHostedDataAtomic(
    address: string,
    idempotencyKey: string,
  ): Promise<{ record: DeletionAuditRecord; idempotentReplay: boolean }> {
    const client = await this.db.connect();
    try {
      await client.query('BEGIN');

      const existingAudit = await client.query<{
        idempotency_key: string;
        address: string;
        app_records_deleted: number;
        chain_evidence_preserved: number;
        requested_at: Date;
        completed_at: Date;
      }>(
        `SELECT idempotency_key, address, app_records_deleted, chain_evidence_preserved,
                requested_at, completed_at
         FROM profile_deletion_audit
         WHERE idempotency_key = $1`,
        [idempotencyKey],
      );

      if (existingAudit.rows[0]) {
        const row = existingAudit.rows[0];
        if (row.address !== address) {
          await client.query('ROLLBACK');
          throw new ProfileAccessError(
            'CONFLICT',
            409,
            'Idempotency-Key was already used for a different account.',
          );
        }
        await client.query('COMMIT');
        return {
          idempotentReplay: true,
          record: {
            idempotencyKey: row.idempotency_key,
            address: row.address,
            appRecordsDeleted: Number(row.app_records_deleted),
            chainEvidencePreserved: Number(row.chain_evidence_preserved),
            requestedAt: row.requested_at.toISOString(),
            completedAt: row.completed_at.toISOString(),
          },
        };
      }

      // Scrub app-hosted profile fields and reset visibility to private (fail closed)
      await client.query(
        `INSERT INTO user_profile_settings
           (address, display_name, visibility, allow_public_profile, allow_reputation_indexing, data_deleted_at, version)
         VALUES ($1, NULL, 'private', FALSE, FALSE, NOW(), 1)
         ON CONFLICT (address) DO UPDATE
         SET display_name = NULL,
             visibility = 'private',
             allow_public_profile = FALSE,
             allow_reputation_indexing = FALSE,
             data_deleted_at = NOW(),
             version = user_profile_settings.version + 1,
             updated_at = NOW()`,
        [address],
      );

      // Scrub app-hosted notes on pact_app_metadata while preserving immutable chain_tx_hash/ledger_sequence
      const scrubRes = await client.query(
        `UPDATE pact_app_metadata
         SET app_notes = NULL,
             deleted_from_app_at = COALESCE(deleted_from_app_at, NOW()),
             updated_at = NOW()
         WHERE owner_address = $1 AND deleted_from_app_at IS NULL`,
        [address],
      );

      const chainRes = await client.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt
         FROM pact_app_metadata
         WHERE owner_address = $1 AND chain_tx_hash IS NOT NULL`,
        [address],
      );

      const appRecordsDeleted = scrubRes.rowCount ?? 0;
      const chainEvidencePreserved = Number(chainRes.rows[0]?.cnt ?? 0);

      const auditRes = await client.query<{
        idempotency_key: string;
        address: string;
        app_records_deleted: number;
        chain_evidence_preserved: number;
        requested_at: Date;
        completed_at: Date;
      }>(
        `INSERT INTO profile_deletion_audit
           (idempotency_key, address, app_records_deleted, chain_evidence_preserved)
         VALUES ($1, $2, $3, $4)
         RETURNING idempotency_key, address, app_records_deleted, chain_evidence_preserved,
                   requested_at, completed_at`,
        [idempotencyKey, address, appRecordsDeleted, chainEvidencePreserved],
      );

      await client.query('COMMIT');
      const row = auditRes.rows[0];
      return {
        idempotentReplay: false,
        record: {
          idempotencyKey: row.idempotency_key,
          address: row.address,
          appRecordsDeleted: Number(row.app_records_deleted),
          chainEvidencePreserved: Number(row.chain_evidence_preserved),
          requestedAt: row.requested_at.toISOString(),
          completedAt: row.completed_at.toISOString(),
        },
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
