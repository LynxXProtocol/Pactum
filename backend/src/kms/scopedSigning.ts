import * as jose from 'jose';

/**
 * Scoped sponsor/resolver signing keys (PACT-134).
 *
 * Privileged signing power must stay out of application bundles and ordinary
 * jobs, and the two privileged roles must not be interchangeable:
 *
 * - The **sponsor** key authorizes fee sponsorship only (the service pays
 *   Soroban fees on behalf of users, bounded by the sponsorship budget).
 * - The **resolver** key authorizes dispute resolution only.
 *
 * Each role has its own ES256 keypair lineage. A signing request names the
 * role and the operation; the service refuses any operation outside the
 * role's scope, so a compromised sponsor path cannot mint resolver
 * authorizations and vice versa. Private keys never leave this module:
 * callers receive signed tokens, verifiers receive public JWKS only.
 *
 * Rotation is versioned with an overlap window: `rotate()` activates a new
 * key version and moves the previous one to `retiring`, during which its
 * tokens still verify; after the overlap it is `retired` and verification
 * fails closed. Every sign/verify/rotation decision is audit-logged with
 * role, operation, and key version — never payload contents or key material.
 *
 * Production deployments back this interface with a cloud KMS/HSM signer;
 * the in-memory keypairs here are the local/testnet implementation and are
 * generated per process, exactly like the existing {@link KmsService}.
 * The operator rotation procedure is documented in
 * `deploy/payment-pacts/key-management.md`.
 */

export type SigningRole = 'sponsor' | 'resolver';

export type SigningOperation = 'fee_sponsorship' | 'dispute_resolution';

/** The complete permission scope of each role. Anything else is denied. */
export const ROLE_OPERATIONS: Readonly<Record<SigningRole, readonly SigningOperation[]>> = {
  sponsor: ['fee_sponsorship'],
  resolver: ['dispute_resolution'],
};

export type ScopedSigningErrorCode =
  'SIGNING_FORBIDDEN' | 'SIGNING_VERIFICATION_FAILED' | 'SIGNING_UNKNOWN_ROLE';

export class ScopedSigningError extends Error {
  constructor(
    public readonly code: ScopedSigningErrorCode,
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ScopedSigningError';
  }
}

export type KeyStatus = 'active' | 'retiring' | 'retired';

interface RoleKey {
  version: number;
  status: KeyStatus;
  privateKey: jose.KeyLike;
  publicKey: jose.KeyLike;
  createdAt: string;
  retireAt: string | null;
}

export interface SigningAuditEntry {
  at: string;
  action: 'signed' | 'sign_denied' | 'verified' | 'verify_denied' | 'rotated' | 'retired';
  role: SigningRole;
  operation?: SigningOperation;
  keyVersion?: number;
}

export interface ScopedSigningOptions {
  /** How long a rotated-out key keeps verifying. Default 24h. */
  rotationOverlapMs?: number;
  /** Token lifetime. Default 5 minutes; authorizations are short-lived. */
  tokenTtlSeconds?: number;
  now?: () => Date;
  audit?: (entry: SigningAuditEntry) => void;
}

export interface SignRequest {
  role: SigningRole;
  operation: SigningOperation;
  /** Non-secret authorization claims (ids, amounts). Never private terms. */
  claims: Record<string, string | number | boolean>;
}

export interface VerifiedAuthorization {
  role: SigningRole;
  operation: SigningOperation;
  keyVersion: number;
  claims: Record<string, unknown>;
}

const DEFAULT_ROTATION_OVERLAP_MS = 24 * 60 * 60 * 1000;
const DEFAULT_TOKEN_TTL_SECONDS = 300;

function kidFor(role: SigningRole, version: number): string {
  return `pactum-${role}-v${version}`;
}

export class ScopedSigningService {
  private readonly keys = new Map<SigningRole, RoleKey[]>();
  private readonly rotationOverlapMs: number;
  private readonly tokenTtlSeconds: number;
  private readonly now: () => Date;

  private constructor(private readonly options: ScopedSigningOptions) {
    this.rotationOverlapMs = options.rotationOverlapMs ?? DEFAULT_ROTATION_OVERLAP_MS;
    this.tokenTtlSeconds = options.tokenTtlSeconds ?? DEFAULT_TOKEN_TTL_SECONDS;
    this.now = options.now ?? (() => new Date());
  }

  static async create(options: ScopedSigningOptions = {}): Promise<ScopedSigningService> {
    const service = new ScopedSigningService(options);
    for (const role of Object.keys(ROLE_OPERATIONS) as SigningRole[]) {
      service.keys.set(role, [await service.generateKey(role, 1)]);
    }
    return service;
  }

  private audit(entry: Omit<SigningAuditEntry, 'at'>): void {
    this.options.audit?.({ at: this.now().toISOString(), ...entry });
  }

  private async generateKey(_role: SigningRole, version: number): Promise<RoleKey> {
    const { publicKey, privateKey } = await jose.generateKeyPair('ES256', {
      extractable: true,
    });
    return {
      version,
      status: 'active',
      privateKey,
      publicKey,
      createdAt: this.now().toISOString(),
      retireAt: null,
    };
  }

  private roleKeys(role: SigningRole): RoleKey[] {
    const keys = this.keys.get(role);
    if (!keys) {
      throw new ScopedSigningError('SIGNING_UNKNOWN_ROLE', 400, `Unknown signing role: ${role}`);
    }
    return keys;
  }

  private activeKey(role: SigningRole): RoleKey {
    const key = this.roleKeys(role).find((candidate) => candidate.status === 'active');
    if (!key) {
      throw new ScopedSigningError(
        'SIGNING_FORBIDDEN',
        503,
        `No active signing key for role ${role}`,
      );
    }
    return key;
  }

  /** Sign an authorization, enforcing the role's operation scope. */
  async sign(request: SignRequest): Promise<string> {
    const allowed = ROLE_OPERATIONS[request.role];
    if (!allowed) {
      throw new ScopedSigningError(
        'SIGNING_UNKNOWN_ROLE',
        400,
        `Unknown signing role: ${request.role}`,
      );
    }
    if (!allowed.includes(request.operation)) {
      this.audit({ action: 'sign_denied', role: request.role, operation: request.operation });
      throw new ScopedSigningError(
        'SIGNING_FORBIDDEN',
        403,
        `Role ${request.role} may not sign ${request.operation}`,
      );
    }
    const key = this.activeKey(request.role);
    const issuedAt = Math.floor(this.now().getTime() / 1000);
    const token = await new jose.SignJWT({
      ...request.claims,
      role: request.role,
      operation: request.operation,
    })
      .setProtectedHeader({ alg: 'ES256', typ: 'JWT', kid: kidFor(request.role, key.version) })
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + this.tokenTtlSeconds)
      .sign(key.privateKey);
    this.audit({
      action: 'signed',
      role: request.role,
      operation: request.operation,
      keyVersion: key.version,
    });
    return token;
  }

  /**
   * Verify an authorization for exactly the expected role and operation.
   * Tokens signed by retiring keys verify during the rotation overlap;
   * retired keys and cross-role tokens fail closed.
   */
  async verify(
    token: string,
    expected: { role: SigningRole; operation: SigningOperation },
  ): Promise<VerifiedAuthorization> {
    this.retireExpired();
    const deny = (message: string): never => {
      this.audit({ action: 'verify_denied', role: expected.role, operation: expected.operation });
      throw new ScopedSigningError('SIGNING_VERIFICATION_FAILED', 403, message);
    };

    let header: jose.ProtectedHeaderParameters;
    try {
      header = jose.decodeProtectedHeader(token);
    } catch {
      return deny('Malformed authorization token');
    }
    const candidates = this.roleKeys(expected.role).filter(
      (key) => key.status !== 'retired' && kidFor(expected.role, key.version) === header.kid,
    );
    if (candidates.length === 0) {
      return deny('Authorization was not signed by an accepted key for this role');
    }

    let payload: jose.JWTPayload | null = null;
    for (const key of candidates) {
      try {
        const verified = await jose.jwtVerify(token, key.publicKey, {
          currentDate: this.now(),
        });
        payload = verified.payload;
        break;
      } catch {
        // Try the next candidate; expiry/signature failure is decided below.
      }
    }
    if (!payload) {
      return deny('Authorization signature or expiry check failed');
    }
    if (payload.role !== expected.role || payload.operation !== expected.operation) {
      return deny('Authorization scope does not match the expected role and operation');
    }

    const keyVersion = candidates[0].version;
    this.audit({
      action: 'verified',
      role: expected.role,
      operation: expected.operation,
      keyVersion,
    });
    const { role: _role, operation: _operation, iat: _iat, exp: _exp, ...claims } = payload;
    return { role: expected.role, operation: expected.operation, keyVersion, claims };
  }

  /**
   * Rotate a role's key: the new version becomes active for signing, the
   * previous version keeps verifying until the overlap window ends.
   * Returns the new active version.
   */
  async rotate(role: SigningRole): Promise<number> {
    this.retireExpired();
    const keys = this.roleKeys(role);
    const current = this.activeKey(role);
    const nextVersion = Math.max(...keys.map((key) => key.version)) + 1;
    const next = await this.generateKey(role, nextVersion);
    current.status = 'retiring';
    current.retireAt = new Date(this.now().getTime() + this.rotationOverlapMs).toISOString();
    keys.push(next);
    this.audit({ action: 'rotated', role, keyVersion: nextVersion });
    return nextVersion;
  }

  /** Move retiring keys past their overlap window to retired. */
  retireExpired(): void {
    const nowMs = this.now().getTime();
    for (const [role, keys] of this.keys) {
      for (const key of keys) {
        if (key.status === 'retiring' && key.retireAt && Date.parse(key.retireAt) <= nowMs) {
          key.status = 'retired';
          this.audit({ action: 'retired', role, keyVersion: key.version });
        }
      }
    }
  }

  /** Public keys for verifiers. Contains no private material. */
  async publicJwks(role: SigningRole): Promise<{ keys: jose.JWK[] }> {
    this.retireExpired();
    const keys: jose.JWK[] = [];
    for (const key of this.roleKeys(role)) {
      if (key.status === 'retired') continue;
      const jwk = await jose.exportJWK(key.publicKey);
      keys.push({ ...jwk, kid: kidFor(role, key.version), alg: 'ES256', use: 'sig' });
    }
    return { keys };
  }

  /** Key lineage metadata for operators (no key material). */
  keyStatus(role: SigningRole): { version: number; status: KeyStatus; retireAt: string | null }[] {
    this.retireExpired();
    return this.roleKeys(role).map((key) => ({
      version: key.version,
      status: key.status,
      retireAt: key.retireAt,
    }));
  }
}
