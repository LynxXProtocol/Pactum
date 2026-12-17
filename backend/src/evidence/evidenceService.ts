import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';

/**
 * Private evidence upload and access controls (PACT-075).
 *
 * Delivery and dispute evidence must never be publicly exposed. This module
 * owns the evidence boundary:
 *
 * - Uploads are bounded (size cap), content-checked (allowlisted types with
 *   magic-byte verification, so a renamed executable is rejected), and
 *   encrypted at rest with envelope encryption: a random per-evidence data
 *   key encrypts the bytes (AES-256-GCM), and the configured master key
 *   wraps that data key. Storage only ever holds ciphertext.
 * - Every record is bound to its pact, uploader, and a monotonically
 *   increasing version; the GCM additional-authenticated-data binds the
 *   ciphertext to that identity, so swapping blobs between records fails
 *   decryption instead of leaking the wrong evidence.
 * - Reads require object-level authorization: the pact's buyer and seller
 *   may read its evidence; a resolver may read only while a dispute on the
 *   pact is active and only the assigned resolver. Everyone else — including
 *   parties to other pacts — is denied.
 * - Authorized reads are short-lived: callers exchange authorization for a
 *   signed read token with a capped TTL, and authorization is re-checked
 *   when the token is redeemed, so closing a dispute revokes resolver
 *   access even for tokens minted while it was open.
 * - Audit entries record who did what to which evidence id. They never
 *   contain file names, content, digests of private terms, or key material.
 *
 * Dependency boundaries (still open, consumed through interfaces):
 * - PACT-070 (authenticated object-level authorization) owns authentication;
 *   this module receives an already-authenticated {@link EvidencePrincipal}
 *   and pact membership through {@link PactAccessDirectory}.
 * - PACT-004/PACT-008 (dispute policy) own when a dispute is active; the
 *   directory reports it, this module enforces it.
 */

export type EvidenceRole = 'buyer' | 'seller' | 'resolver';

/** Already-authenticated caller identity (PACT-070 boundary). */
export interface EvidencePrincipal {
  id: string;
  role: EvidenceRole;
}

/** Pact membership and dispute state (PACT-004/PACT-070 boundary). */
export interface PactAccess {
  pactId: string;
  buyerId: string;
  sellerId: string;
  disputeActive: boolean;
  /** Assigned dispute resolver, when a dispute exists. */
  resolverId?: string;
}

export interface PactAccessDirectory {
  getPactAccess(pactId: string): Promise<PactAccess | null>;
}

export type EvidenceErrorCode =
  | 'EVIDENCE_NOT_FOUND'
  | 'EVIDENCE_FORBIDDEN'
  | 'EVIDENCE_TOO_LARGE'
  | 'EVIDENCE_UNSUPPORTED_TYPE'
  | 'EVIDENCE_INVALID'
  | 'EVIDENCE_TOKEN_EXPIRED'
  | 'EVIDENCE_TOKEN_INVALID';

export class EvidenceError extends Error {
  constructor(
    public readonly code: EvidenceErrorCode,
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'EvidenceError';
  }
}

export interface EvidenceRecord {
  id: string;
  pactId: string;
  uploaderId: string;
  /** 1-based, monotonic per (pactId, uploaderId). */
  version: number;
  contentType: string;
  sizeBytes: number;
  /** SHA-256 of the plaintext, for integrity checks by authorized readers. */
  sha256: string;
  /** AES-256-GCM ciphertext; plaintext is never stored. */
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
  /** Per-evidence data key wrapped by the master key (AES-256-GCM). */
  wrappedDataKey: Buffer;
  wrapIv: Buffer;
  wrapAuthTag: Buffer;
  createdAt: string;
}

export interface EvidenceStore {
  insert(record: EvidenceRecord): Promise<void>;
  getById(id: string): Promise<EvidenceRecord | null>;
  latestVersion(pactId: string, uploaderId: string): Promise<number>;
}

export class InMemoryEvidenceStore implements EvidenceStore {
  private readonly records = new Map<string, EvidenceRecord>();

  async insert(record: EvidenceRecord): Promise<void> {
    this.records.set(record.id, record);
  }

  async getById(id: string): Promise<EvidenceRecord | null> {
    return this.records.get(id) ?? null;
  }

  async latestVersion(pactId: string, uploaderId: string): Promise<number> {
    let latest = 0;
    for (const record of this.records.values()) {
      if (record.pactId === pactId && record.uploaderId === uploaderId) {
        latest = Math.max(latest, record.version);
      }
    }
    return latest;
  }
}

export interface EvidenceAuditEntry {
  at: string;
  action: 'uploaded' | 'read_token_issued' | 'read' | 'access_denied';
  evidenceId: string;
  pactId: string;
  principalId: string;
}

export interface EvidenceServiceOptions {
  store: EvidenceStore;
  directory: PactAccessDirectory;
  /**
   * 32-byte master key wrapping per-evidence data keys. Injected from the
   * deployment secret store; never logged or returned.
   */
  masterKey: Buffer;
  /** Signing key for read tokens. Defaults to a key derived from masterKey. */
  tokenSigningKey?: Buffer;
  maxUploadBytes?: number;
  readTokenTtlSeconds?: number;
  now?: () => Date;
  audit?: (entry: EvidenceAuditEntry) => void;
}

export const DEFAULT_MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const DEFAULT_READ_TOKEN_TTL_SECONDS = 300;
export const MAX_READ_TOKEN_TTL_SECONDS = 900;

const ALLOWED_CONTENT_TYPES = new Map<string, (bytes: Buffer) => boolean>([
  ['application/pdf', (bytes) => bytes.subarray(0, 5).equals(Buffer.from('%PDF-', 'ascii'))],
  [
    'image/png',
    (bytes) =>
      bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  ],
  [
    'image/jpeg',
    (bytes) => bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  ],
  [
    'text/plain',
    // Plain-text evidence must decode as UTF-8 without NUL/control bytes
    // (tab/newline/carriage-return excepted) so binary payloads cannot be
    // smuggled in under a text label.
    (bytes) => {
      for (const byte of bytes) {
        if (byte === 0x00) return false;
        if (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d) return false;
      }
      return true;
    },
  ],
]);

function aadFor(pactId: string, evidenceId: string, version: number): Buffer {
  return Buffer.from(`pactum-evidence|${pactId}|${evidenceId}|${version}`, 'utf8');
}

export interface UploadEvidenceInput {
  pactId: string;
  contentType: string;
  bytes: Buffer;
}

export interface UploadEvidenceResult {
  evidenceId: string;
  pactId: string;
  version: number;
  sha256: string;
  sizeBytes: number;
}

export interface ReadToken {
  token: string;
  expiresAt: string;
}

interface ReadTokenPayload {
  evidenceId: string;
  principalId: string;
  exp: number;
}

export class EvidenceService {
  private readonly maxUploadBytes: number;
  private readonly readTokenTtlSeconds: number;
  private readonly tokenSigningKey: Buffer;
  private readonly now: () => Date;

  constructor(private readonly options: EvidenceServiceOptions) {
    if (options.masterKey.length !== 32) {
      throw new EvidenceError(
        'EVIDENCE_INVALID',
        500,
        'Evidence master key must be exactly 32 bytes',
      );
    }
    this.maxUploadBytes = options.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
    this.readTokenTtlSeconds = Math.min(
      options.readTokenTtlSeconds ?? DEFAULT_READ_TOKEN_TTL_SECONDS,
      MAX_READ_TOKEN_TTL_SECONDS,
    );
    this.tokenSigningKey =
      options.tokenSigningKey ??
      createHmac('sha256', options.masterKey).update('pactum-evidence-read-token').digest();
    this.now = options.now ?? (() => new Date());
  }

  private audit(entry: Omit<EvidenceAuditEntry, 'at'>): void {
    this.options.audit?.({ at: this.now().toISOString(), ...entry });
  }

  private async requirePactAccess(pactId: string): Promise<PactAccess> {
    const access = await this.options.directory.getPactAccess(pactId);
    if (!access) {
      throw new EvidenceError('EVIDENCE_NOT_FOUND', 404, 'Pact not found');
    }
    return access;
  }

  private isParty(principal: EvidencePrincipal, access: PactAccess): boolean {
    return principal.id === access.buyerId || principal.id === access.sellerId;
  }

  private canRead(principal: EvidencePrincipal, access: PactAccess): boolean {
    if (this.isParty(principal, access)) return true;
    // Resolver access exists only for the assigned resolver and only while
    // the dispute is active.
    return (
      principal.role === 'resolver' &&
      access.disputeActive &&
      access.resolverId !== undefined &&
      principal.id === access.resolverId
    );
  }

  async upload(
    principal: EvidencePrincipal,
    input: UploadEvidenceInput,
  ): Promise<UploadEvidenceResult> {
    const access = await this.requirePactAccess(input.pactId);
    if (!this.isParty(principal, access)) {
      this.audit({
        action: 'access_denied',
        evidenceId: '',
        pactId: input.pactId,
        principalId: principal.id,
      });
      throw new EvidenceError(
        'EVIDENCE_FORBIDDEN',
        403,
        'Only the pact buyer or seller may upload evidence',
      );
    }
    if (input.bytes.length === 0) {
      throw new EvidenceError('EVIDENCE_INVALID', 400, 'Evidence upload is empty');
    }
    if (input.bytes.length > this.maxUploadBytes) {
      throw new EvidenceError(
        'EVIDENCE_TOO_LARGE',
        413,
        `Evidence exceeds the ${this.maxUploadBytes}-byte upload bound`,
      );
    }
    const sniff = ALLOWED_CONTENT_TYPES.get(input.contentType);
    if (!sniff || !sniff(input.bytes)) {
      throw new EvidenceError(
        'EVIDENCE_UNSUPPORTED_TYPE',
        415,
        'Evidence content type is not allowed or does not match the file contents',
      );
    }

    const evidenceId = randomUUID();
    const version = (await this.options.store.latestVersion(input.pactId, principal.id)) + 1;
    const sha256 = createHash('sha256').update(input.bytes).digest('hex');

    const dataKey = randomBytes(32);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', dataKey, iv);
    cipher.setAAD(aadFor(input.pactId, evidenceId, version));
    const ciphertext = Buffer.concat([cipher.update(input.bytes), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const wrapIv = randomBytes(12);
    const wrapCipher = createCipheriv('aes-256-gcm', this.options.masterKey, wrapIv);
    wrapCipher.setAAD(aadFor(input.pactId, evidenceId, version));
    const wrappedDataKey = Buffer.concat([wrapCipher.update(dataKey), wrapCipher.final()]);
    const wrapAuthTag = wrapCipher.getAuthTag();
    dataKey.fill(0);

    await this.options.store.insert({
      id: evidenceId,
      pactId: input.pactId,
      uploaderId: principal.id,
      version,
      contentType: input.contentType,
      sizeBytes: input.bytes.length,
      sha256,
      ciphertext,
      iv,
      authTag,
      wrappedDataKey,
      wrapIv,
      wrapAuthTag,
      createdAt: this.now().toISOString(),
    });
    this.audit({
      action: 'uploaded',
      evidenceId,
      pactId: input.pactId,
      principalId: principal.id,
    });
    return { evidenceId, pactId: input.pactId, version, sha256, sizeBytes: input.bytes.length };
  }

  /** Exchange read authorization for a short-lived signed read token. */
  async issueReadToken(principal: EvidencePrincipal, evidenceId: string): Promise<ReadToken> {
    const record = await this.options.store.getById(evidenceId);
    if (!record) {
      throw new EvidenceError('EVIDENCE_NOT_FOUND', 404, 'Evidence not found');
    }
    const access = await this.requirePactAccess(record.pactId);
    if (!this.canRead(principal, access)) {
      this.audit({
        action: 'access_denied',
        evidenceId,
        pactId: record.pactId,
        principalId: principal.id,
      });
      throw new EvidenceError('EVIDENCE_FORBIDDEN', 403, 'Not authorized to read this evidence');
    }
    const exp = Math.floor(this.now().getTime() / 1000) + this.readTokenTtlSeconds;
    const payload: ReadTokenPayload = { evidenceId, principalId: principal.id, exp };
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const signature = createHmac('sha256', this.tokenSigningKey)
      .update(encoded)
      .digest('base64url');
    this.audit({
      action: 'read_token_issued',
      evidenceId,
      pactId: record.pactId,
      principalId: principal.id,
    });
    return { token: `${encoded}.${signature}`, expiresAt: new Date(exp * 1000).toISOString() };
  }

  /**
   * Redeem a read token. Authorization is re-checked against current pact
   * state, so a resolver token minted during a dispute stops working the
   * moment the dispute closes.
   */
  async readWithToken(
    principal: EvidencePrincipal,
    token: string,
  ): Promise<{ contentType: string; bytes: Buffer; sha256: string; version: number }> {
    const payload = this.verifyToken(token);
    if (payload.principalId !== principal.id) {
      throw new EvidenceError(
        'EVIDENCE_TOKEN_INVALID',
        403,
        'Read token was issued to a different principal',
      );
    }
    const record = await this.options.store.getById(payload.evidenceId);
    if (!record) {
      throw new EvidenceError('EVIDENCE_NOT_FOUND', 404, 'Evidence not found');
    }
    const access = await this.requirePactAccess(record.pactId);
    if (!this.canRead(principal, access)) {
      this.audit({
        action: 'access_denied',
        evidenceId: record.id,
        pactId: record.pactId,
        principalId: principal.id,
      });
      throw new EvidenceError('EVIDENCE_FORBIDDEN', 403, 'Not authorized to read this evidence');
    }

    const unwrap = createDecipheriv('aes-256-gcm', this.options.masterKey, record.wrapIv);
    unwrap.setAAD(aadFor(record.pactId, record.id, record.version));
    unwrap.setAuthTag(record.wrapAuthTag);
    const dataKey = Buffer.concat([unwrap.update(record.wrappedDataKey), unwrap.final()]);

    const decipher = createDecipheriv('aes-256-gcm', dataKey, record.iv);
    decipher.setAAD(aadFor(record.pactId, record.id, record.version));
    decipher.setAuthTag(record.authTag);
    const bytes = Buffer.concat([decipher.update(record.ciphertext), decipher.final()]);
    dataKey.fill(0);

    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (sha256 !== record.sha256) {
      throw new EvidenceError('EVIDENCE_INVALID', 500, 'Evidence integrity check failed');
    }
    this.audit({
      action: 'read',
      evidenceId: record.id,
      pactId: record.pactId,
      principalId: principal.id,
    });
    return { contentType: record.contentType, bytes, sha256, version: record.version };
  }

  private verifyToken(token: string): ReadTokenPayload {
    const [encoded, signature, ...rest] = token.split('.');
    if (!encoded || !signature || rest.length > 0) {
      throw new EvidenceError('EVIDENCE_TOKEN_INVALID', 403, 'Malformed read token');
    }
    const expected = createHmac('sha256', this.tokenSigningKey).update(encoded).digest();
    const presented = Buffer.from(signature, 'base64url');
    if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) {
      throw new EvidenceError('EVIDENCE_TOKEN_INVALID', 403, 'Invalid read token signature');
    }
    let payload: ReadTokenPayload;
    try {
      payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as ReadTokenPayload;
    } catch {
      throw new EvidenceError('EVIDENCE_TOKEN_INVALID', 403, 'Malformed read token payload');
    }
    if (
      typeof payload.evidenceId !== 'string' ||
      typeof payload.principalId !== 'string' ||
      typeof payload.exp !== 'number'
    ) {
      throw new EvidenceError('EVIDENCE_TOKEN_INVALID', 403, 'Malformed read token payload');
    }
    if (payload.exp <= Math.floor(this.now().getTime() / 1000)) {
      throw new EvidenceError('EVIDENCE_TOKEN_EXPIRED', 410, 'Read token has expired');
    }
    return payload;
  }
}

/** Deterministic pact-access fixture for tests while PACT-070 is open. */
export class FixturePactAccessDirectory implements PactAccessDirectory {
  private readonly pacts = new Map<string, PactAccess>();

  constructor(pacts: PactAccess[] = []) {
    for (const pact of pacts) this.pacts.set(pact.pactId, { ...pact });
  }

  set(pact: PactAccess): void {
    this.pacts.set(pact.pactId, { ...pact });
  }

  async getPactAccess(pactId: string): Promise<PactAccess | null> {
    const pact = this.pacts.get(pactId);
    return pact ? { ...pact } : null;
  }
}
