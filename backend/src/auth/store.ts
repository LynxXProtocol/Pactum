import { Pool } from 'pg';
import { AccountLinkRecord, AuthChallenge, AuthConflictError, AuthPurpose } from './types';
import { normalizeStellarAddress } from './signature';

export interface AuthStore {
  ensureUser(primaryAddress: string): Promise<void>;
  saveChallenge(challenge: AuthChallenge): Promise<void>;
  consumeChallenge(
    challengeId: string,
    address: string,
    purpose: AuthPurpose,
    nowMs: number,
  ): Promise<AuthChallenge | null>;
  getLinkedAddresses(primaryAddress: string): Promise<string[]>;
  findPrimaryForAddress(address: string): Promise<string | null>;
  linkAddress(
    primaryAddress: string,
    linkedAddress: string,
    verifiedAt: string,
  ): Promise<AccountLinkRecord>;
  unlinkAddress(primaryAddress: string, linkedAddress: string, revokedAt: string): Promise<boolean>;
  revokeSession(sessionId: string, expiresAtSeconds: number): Promise<void>;
  isSessionRevoked(sessionId: string): Promise<boolean>;
}

export class InMemoryAuthStore implements AuthStore {
  private readonly users = new Set<string>();
  async ensureUser(primaryAddress: string): Promise<void> {
    this.users.add(normalizeStellarAddress(primaryAddress));
  }
  private readonly challenges = new Map<string, AuthChallenge>();
  private readonly links = new Map<string, AccountLinkRecord>();
  private readonly revokedSessions = new Map<string, number>();

  async saveChallenge(challenge: AuthChallenge): Promise<void> {
    this.challenges.set(challenge.challengeId, { ...challenge });
  }

  async consumeChallenge(
    challengeId: string,
    address: string,
    purpose: AuthPurpose,
    nowMs: number,
  ): Promise<AuthChallenge | null> {
    const existing = this.challenges.get(challengeId);
    if (!existing) return null;

    const normalizedAddress = normalizeStellarAddress(address);
    if (
      existing.usedAt ||
      existing.purpose !== purpose ||
      normalizeStellarAddress(existing.address) !== normalizedAddress
    ) {
      return null;
    }

    const expiresAtMs = Date.parse(existing.expiresAt);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
      return null;
    }

    const consumed: AuthChallenge = {
      ...existing,
      usedAt: new Date(nowMs).toISOString(),
    };
    this.challenges.set(challengeId, consumed);
    return consumed;
  }

  async getLinkedAddresses(primaryAddress: string): Promise<string[]> {
    const normalizedPrimary = normalizeStellarAddress(primaryAddress);
    const out: string[] = [];
    for (const link of this.links.values()) {
      if (!link.revokedAt && link.primaryAddress === normalizedPrimary) {
        out.push(link.linkedAddress);
      }
    }
    return out.sort();
  }

  async findPrimaryForAddress(address: string): Promise<string | null> {
    const normalized = normalizeStellarAddress(address);
    const existing = this.links.get(normalized);
    if (!existing || existing.revokedAt) return null;
    return existing.primaryAddress;
  }

  async linkAddress(
    primaryAddress: string,
    linkedAddress: string,
    verifiedAt: string,
  ): Promise<AccountLinkRecord> {
    const primary = normalizeStellarAddress(primaryAddress);
    const linked = normalizeStellarAddress(linkedAddress);
    const existing = this.links.get(linked);
    if (existing && !existing.revokedAt) {
      if (existing.primaryAddress === primary) {
        return { ...existing };
      }
      throw new AuthConflictError(
        'ADDRESS_ALREADY_LINKED',
        'Target address is already linked to another primary account',
      );
    }

    const record: AccountLinkRecord = {
      primaryAddress: primary,
      linkedAddress: linked,
      verifiedAt,
      revokedAt: null,
    };
    this.links.set(linked, record);
    return { ...record };
  }

  async unlinkAddress(
    primaryAddress: string,
    linkedAddress: string,
    revokedAt: string,
  ): Promise<boolean> {
    const primary = normalizeStellarAddress(primaryAddress);
    const linked = normalizeStellarAddress(linkedAddress);
    const existing = this.links.get(linked);
    if (!existing || existing.revokedAt || existing.primaryAddress !== primary) {
      return false;
    }
    this.links.set(linked, { ...existing, revokedAt });
    return true;
  }

  async revokeSession(sessionId: string, expiresAtSeconds: number): Promise<void> {
    this.revokedSessions.set(sessionId, expiresAtSeconds);
  }

  async isSessionRevoked(sessionId: string): Promise<boolean> {
    return this.revokedSessions.has(sessionId);
  }
}

export class PostgresAuthStore implements AuthStore {
  constructor(private readonly pool: Pool) {}

  async ensureUser(primaryAddress: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO user_profile_settings (address) VALUES ($1)
       ON CONFLICT (address) DO NOTHING`,
      [normalizeStellarAddress(primaryAddress)],
    );
  }

  async saveChallenge(challenge: AuthChallenge): Promise<void> {
    await this.pool.query(
      `INSERT INTO auth_challenges
         (challenge_id, address, purpose, nonce, context, message, issued_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        challenge.challengeId,
        normalizeStellarAddress(challenge.address),
        challenge.purpose,
        challenge.nonce,
        challenge.context ?? null,
        challenge.message,
        challenge.issuedAt,
        challenge.expiresAt,
      ],
    );
  }

  async consumeChallenge(
    challengeId: string,
    address: string,
    purpose: AuthPurpose,
    nowMs: number,
  ): Promise<AuthChallenge | null> {
    const nowIso = new Date(nowMs).toISOString();
    const result = await this.pool.query<{
      challenge_id: string;
      address: string;
      purpose: AuthPurpose;
      nonce: string;
      context: string | null;
      message: string;
      issued_at: Date | string;
      expires_at: Date | string;
      used_at: Date | string | null;
    }>(
      `UPDATE auth_challenges
       SET used_at = $4
       WHERE challenge_id = $1
         AND address = $2
         AND purpose = $3
         AND used_at IS NULL
         AND expires_at > $4
       RETURNING challenge_id, address, purpose, nonce, context, message, issued_at, expires_at, used_at`,
      [challengeId, normalizeStellarAddress(address), purpose, nowIso],
    );

    const row = result.rows[0];
    if (!row) return null;

    return {
      challengeId: row.challenge_id,
      address: row.address,
      purpose: row.purpose,
      nonce: row.nonce,
      context: row.context ?? undefined,
      message: row.message,
      issuedAt: new Date(row.issued_at).toISOString(),
      expiresAt: new Date(row.expires_at).toISOString(),
      usedAt: row.used_at ? new Date(row.used_at).toISOString() : null,
    };
  }

  async getLinkedAddresses(primaryAddress: string): Promise<string[]> {
    const result = await this.pool.query<{ linked_address: string }>(
      `SELECT linked_address
       FROM account_links
       WHERE primary_address = $1 AND revoked_at IS NULL
       ORDER BY linked_address ASC`,
      [normalizeStellarAddress(primaryAddress)],
    );
    return result.rows.map((row) => row.linked_address);
  }

  async findPrimaryForAddress(address: string): Promise<string | null> {
    const result = await this.pool.query<{ primary_address: string }>(
      `SELECT primary_address
       FROM account_links
       WHERE linked_address = $1 AND revoked_at IS NULL
       LIMIT 1`,
      [normalizeStellarAddress(address)],
    );
    return result.rows[0]?.primary_address ?? null;
  }

  async linkAddress(
    primaryAddress: string,
    linkedAddress: string,
    verifiedAt: string,
  ): Promise<AccountLinkRecord> {
    const primary = normalizeStellarAddress(primaryAddress);
    const linked = normalizeStellarAddress(linkedAddress);

    const existing = await this.findPrimaryForAddress(linked);
    if (existing && existing !== primary) {
      throw new AuthConflictError(
        'ADDRESS_ALREADY_LINKED',
        'Target address is already linked to another primary account',
      );
    }

    const result = await this.pool.query<{
      primary_address: string;
      linked_address: string;
      verified_at: Date | string;
      revoked_at: Date | string | null;
    }>(
      `INSERT INTO account_links (primary_address, linked_address, verified_at, revoked_at)
       VALUES ($1, $2, $3, NULL)
       ON CONFLICT (linked_address) DO UPDATE
       SET primary_address = EXCLUDED.primary_address,
           verified_at = EXCLUDED.verified_at,
           revoked_at = NULL
       WHERE account_links.revoked_at IS NOT NULL
          OR account_links.primary_address = EXCLUDED.primary_address
       RETURNING primary_address, linked_address, verified_at, revoked_at`,
      [primary, linked, verifiedAt],
    );

    const row = result.rows[0];
    if (!row) {
      throw new AuthConflictError(
        'ADDRESS_ALREADY_LINKED',
        'Target address is already linked to another primary account',
      );
    }

    return {
      primaryAddress: row.primary_address,
      linkedAddress: row.linked_address,
      verifiedAt: new Date(row.verified_at).toISOString(),
      revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
    };
  }

  async unlinkAddress(
    primaryAddress: string,
    linkedAddress: string,
    revokedAt: string,
  ): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE account_links
       SET revoked_at = $3
       WHERE primary_address = $1
         AND linked_address = $2
         AND revoked_at IS NULL`,
      [normalizeStellarAddress(primaryAddress), normalizeStellarAddress(linkedAddress), revokedAt],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async revokeSession(sessionId: string, expiresAtSeconds: number): Promise<void> {
    await this.pool.query(
      `INSERT INTO revoked_sessions (session_id, expires_at)
       VALUES ($1, to_timestamp($2))
       ON CONFLICT (session_id) DO NOTHING`,
      [sessionId, expiresAtSeconds],
    );
  }

  async isSessionRevoked(sessionId: string): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM revoked_sessions WHERE session_id = $1 LIMIT 1`,
      [sessionId],
    );
    return result.rows.length > 0;
  }
}
