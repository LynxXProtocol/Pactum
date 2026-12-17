/**
 * Canonical encoding + hashing primitives shared by the authority state machine.
 *
 * Everything here is deterministic and platform-neutral. Hashing uses WebCrypto
 * (`globalThis.crypto.subtle`), which is available in every supported browser and
 * in Node >= 20.
 */
import type { AuthorityOperation } from './types';

const textEncoder = new TextEncoder();

/** Domain separator, versioned so the challenge format can evolve safely. */
export const AUTHORITY_DOMAIN = 'PACTUM-AUTHORITY-V1';

export function utf8(value: string): Uint8Array {
  return textEncoder.encode(value);
}

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i] as number);
  return btoa(binary);
}

export function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

export function toHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) hex += (bytes[i] as number).toString(16).padStart(2, '0');
  return hex;
}

function subtle(): SubtleCrypto {
  const c = globalThis.crypto;
  if (!c || !c.subtle) {
    throw new Error('WebCrypto subtle API is unavailable in this runtime.');
  }
  return c.subtle;
}

export async function sha256(input: Uint8Array | string): Promise<Uint8Array> {
  const bytes = typeof input === 'string' ? utf8(input) : input;
  const digest = await subtle().digest('SHA-256', bytes as unknown as BufferSource);
  return new Uint8Array(digest);
}

export async function sha256Hex(input: Uint8Array | string): Promise<string> {
  return toHex(await sha256(input));
}

export async function sha256Base64(input: Uint8Array | string): Promise<string> {
  return toBase64(await sha256(input));
}

/**
 * Deterministic JSON serialisation: object keys are sorted, arrays keep order,
 * `undefined` collapses to `null`. Two structurally equal payloads always hash
 * to the same value, which is what makes the challenge binding tamper-evident.
 */
export function canonicalize(value: unknown): string {
  if (value === undefined || value === null) return 'null';
  const type = typeof value;
  if (type === 'number') {
    if (!Number.isFinite(value as number)) {
      throw new Error('Cannot canonicalize a non-finite number.');
    }
    return JSON.stringify(value);
  }
  if (type === 'string' || type === 'boolean') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  if (type === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`)
      .join(',')}}`;
  }
  throw new Error(`Cannot canonicalize a value of type ${type}.`);
}

/**
 * Which proof a signer is producing. Possession and authorization are
 * deliberately distinct so one signature can never satisfy both roles.
 */
export type ChallengeProofRole = 'possession' | 'authorization' | 'action';

export interface ChallengeInput {
  account: string;
  operation: AuthorityOperation | 'authorize';
  operationId: string;
  nonce: number;
  authorityVersion: number;
  /** sha256 hex of the canonicalized intent payload. */
  payloadHash: string;
  proof: ChallengeProofRole;
}

/**
 * Build the human-inspectable challenge text. Every component is bound in, so a
 * signature produced for one operation/version/nonce/proof role can never be
 * replayed for another — this is the anti-replay core of the design.
 */
export function buildChallengeText(input: ChallengeInput): string {
  return [
    AUTHORITY_DOMAIN,
    `account=${input.account}`,
    `operation=${input.operation}`,
    `operationId=${input.operationId}`,
    `nonce=${input.nonce}`,
    `authorityVersion=${input.authorityVersion}`,
    `proof=${input.proof}`,
    `payload=${input.payloadHash}`,
  ].join('\n');
}

export function buildChallengeBytes(input: ChallengeInput): Uint8Array {
  return utf8(buildChallengeText(input));
}

/** Genesis link for an account's audit log (no previous event). */
export async function genesisHash(account: string): Promise<string> {
  return sha256Hex(`${AUTHORITY_DOMAIN}:genesis:${account}`);
}
