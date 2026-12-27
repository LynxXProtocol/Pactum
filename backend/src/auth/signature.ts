import crypto from 'node:crypto';
import { createRequire } from 'node:module';

// The backend emits CommonJS. Load the SDK's CommonJS export explicitly.
const { Keypair } = createRequire(__filename)('@stellar/stellar-sdk') as {
  Keypair: {
    fromPublicKey(address: string): {
      verifyMessage(message: string, signature: Buffer): boolean;
      verify(message: Buffer, signature: Buffer): boolean;
    };
  };
};
import {
  ANY_STELLAR_ADDRESS_REGEX,
  AuthPurpose,
  AuthenticatedSubject,
  CONTRACT_ADDRESS_REGEX,
  STELLAR_ADDRESS_REGEX,
} from './types';

export function normalizeStellarAddress(address: string): string {
  return address.trim().toUpperCase();
}

export function isValidStellarAddress(address: string): boolean {
  return (
    typeof address === 'string' && STELLAR_ADDRESS_REGEX.test(normalizeStellarAddress(address))
  );
}

export function isContractAddress(address: string): boolean {
  return (
    typeof address === 'string' && CONTRACT_ADDRESS_REGEX.test(normalizeStellarAddress(address))
  );
}

export function isValidAnyStellarAddress(address: string): boolean {
  return (
    typeof address === 'string' && ANY_STELLAR_ADDRESS_REGEX.test(normalizeStellarAddress(address))
  );
}

export function generateHighEntropyToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function buildChallengeMessage(params: {
  challengeId: string;
  address: string;
  purpose: AuthPurpose;
  nonce: string;
  issuedAt: string;
  expiresAt: string;
  domain?: string;
  networkPassphrase?: string;
  context?: string;
}): string {
  const lines = [
    'Pactum Authorization Challenge',
    `Purpose: ${params.purpose}`,
    `Address: ${params.address}`,
    `ChallengeId: ${params.challengeId}`,
    `Nonce: ${params.nonce}`,
    `IssuedAt: ${params.issuedAt}`,
    `ExpiresAt: ${params.expiresAt}`,
  ];
  if (params.domain) {
    lines.push(`Domain: ${params.domain}`);
  }
  if (params.networkPassphrase) {
    lines.push(`Network: ${params.networkPassphrase}`);
  }
  if (params.context) {
    lines.push(`Context: ${params.context}`);
  }
  return lines.join('\n');
}

export function computeChallengeDigest(params: {
  challengeId: string;
  address: string;
  purpose: AuthPurpose;
  nonce: string;
  domain: string;
  networkPassphrase: string;
  issuedAt: string;
  expiresAt: string;
  context?: string;
}): string {
  const canonical = JSON.stringify({
    challengeId: params.challengeId,
    address: normalizeStellarAddress(params.address),
    purpose: params.purpose,
    nonce: params.nonce,
    domain: params.domain,
    networkPassphrase: params.networkPassphrase,
    issuedAt: params.issuedAt,
    expiresAt: params.expiresAt,
    context: params.context ?? null,
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Verifies a Stellar Ed25519 signature (base64-encoded) over a UTF-8 challenge message.
 * Never throws or logs key material; returns false on any malformed input.
 */
export function verifyStellarSignature(
  address: string,
  message: string,
  signatureBase64: string,
): boolean {
  try {
    const normalized = normalizeStellarAddress(address);
    if (!isValidStellarAddress(normalized)) {
      return false;
    }
    if (!message || !signatureBase64 || typeof signatureBase64 !== 'string') {
      return false;
    }

    const signatureBytes = Buffer.from(signatureBase64, 'base64');
    if (signatureBytes.length !== 64) {
      return false;
    }

    const keypair = Keypair.fromPublicKey(normalized);
    const albedoDigest = crypto.createHash('sha256').update(`${normalized}:${message}`, 'utf8').digest();
    // Wallets use SEP-53 message signatures. Retain raw Ed25519 verification
    // for existing clients that signed the original challenge bytes.
    return (
      keypair.verifyMessage(message, signatureBytes) ||
      keypair.verify(albedoDigest, signatureBytes) ||
      keypair.verify(Buffer.from(message, 'utf8'), signatureBytes)
    );
  } catch {
    return false;
  }
}

export interface StellarAccountSigner {
  key: string;
  weight: number;
  type: string;
}

export interface AccountThresholdsSnapshot {
  lowThreshold: number;
  medThreshold: number;
  highThreshold: number;
  signers: StellarAccountSigner[];
}

export type AccountThresholdResolver = (
  address: string,
) => Promise<AccountThresholdsSnapshot | null>;

interface ParsedSignatureEntry {
  publicKey?: string;
  signature: string;
}

function parseSignatureEntries(signatureOrJson: string): ParsedSignatureEntry[] {
  const trimmed = signatureOrJson.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (item): item is ParsedSignatureEntry =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as ParsedSignatureEntry).signature === 'string',
      );
    } catch {
      return [];
    }
  }
  return [{ signature: trimmed }];
}

/**
 * Fetches Stellar account thresholds and signers from Horizon.
 * Returns `null` when the account is unfunded (404) or Horizon is not configured.
 */
export async function fetchStellarAccountThresholds(
  address: string,
  horizonUrl = process.env.STELLAR_HORIZON_URL ?? 'https://horizon-testnet.stellar.org',
): Promise<AccountThresholdsSnapshot | null> {
  const normalized = normalizeStellarAddress(address);
  if (!isValidStellarAddress(normalized) || !horizonUrl) {
    return null;
  }
  try {
    const res = await fetch(`${horizonUrl.replace(/\/$/, '')}/accounts/${normalized}`);
    if (res.status === 404 || !res.ok) {
      return null;
    }
    const data = (await res.json()) as {
      thresholds?: { low_threshold?: number; med_threshold?: number; high_threshold?: number };
      signers?: Array<{ key?: string; weight?: number; type?: string }>;
    };
    return {
      lowThreshold: Number(data.thresholds?.low_threshold ?? 0),
      medThreshold: Number(data.thresholds?.med_threshold ?? 0),
      highThreshold: Number(data.thresholds?.high_threshold ?? 0),
      signers: Array.isArray(data.signers)
        ? data.signers
            .filter((s) => typeof s.key === 'string' && typeof s.weight === 'number')
            .map((s) => ({
              key: normalizeStellarAddress(s.key!),
              weight: s.weight!,
              type: String(s.type ?? 'ed25519_public_key'),
            }))
        : [],
    };
  } catch {
    return null;
  }
}

/**
 * Verifies a G-account challenge signature against Stellar account thresholds.
 *
 * - Rejects empty signatures or merely supplied addresses (requires at least one
 *   valid cryptographic signature and total verified weight >= max(1, medThreshold)).
 * - Supports both single-signer master-key signatures and multisig JSON signature sets.
 * - Falls back to direct Ed25519 master-key verification when the account is unfunded (null).
 */
export async function verifyStellarChallengeWithThresholds(
  address: string,
  message: string,
  signatureOrJson: string,
  thresholdResolver?: AccountThresholdResolver,
): Promise<{ valid: boolean; reason?: string }> {
  const normalized = normalizeStellarAddress(address);
  if (!isValidStellarAddress(normalized)) {
    return { valid: false, reason: 'Invalid G-account address' };
  }

  const entries = parseSignatureEntries(signatureOrJson);
  if (entries.length === 0) {
    return { valid: false, reason: 'Signed challenge proof is required' };
  }

  const account = thresholdResolver ? await thresholdResolver(normalized) : null;
  if (!account) {
    // Unfunded or offline fallback: require a valid master-key Ed25519 signature.
    const matched = entries.some((entry) => {
      const signerKey = entry.publicKey ? normalizeStellarAddress(entry.publicKey) : normalized;
      return signerKey === normalized && verifyStellarSignature(normalized, message, entry.signature);
    });
    return matched
      ? { valid: true }
      : { valid: false, reason: 'Signature verification failed' };
  }

  const requiredThreshold = Math.max(1, account.medThreshold);
  const signerWeights = new Map<string, number>();
  for (const signer of account.signers) {
    if (signer.type === 'ed25519_public_key' && signer.weight > 0) {
      signerWeights.set(normalizeStellarAddress(signer.key), signer.weight);
    }
  }

  const verifiedSigners = new Set<string>();
  let totalWeight = 0;

  for (const entry of entries) {
    const candidateKey = entry.publicKey ? normalizeStellarAddress(entry.publicKey) : normalized;
    if (verifiedSigners.has(candidateKey)) {
      continue;
    }
    const weight = signerWeights.get(candidateKey) ?? 0;
    if (weight <= 0) {
      continue;
    }
    if (verifyStellarSignature(candidateKey, message, entry.signature)) {
      verifiedSigners.add(candidateKey);
      totalWeight += weight;
    }
  }

  if (verifiedSigners.size === 0) {
    return { valid: false, reason: 'No valid signer signature matched account signers' };
  }
  if (totalWeight < requiredThreshold) {
    return {
      valid: false,
      reason: `Insufficient signer weight (${totalWeight}/${requiredThreshold})`,
    };
  }
  return { valid: true };
}

function encodeBase64Url(data: string | Buffer): string {
  return Buffer.from(data).toString('base64url');
}

function decodeBase64Url(tokenPart: string): string {
  return Buffer.from(tokenPart, 'base64url').toString('utf8');
}

const TOKEN_HEADER = encodeBase64Url(JSON.stringify({ alg: 'HS256', typ: 'PACT-AUTH' }));

export function signSessionToken(subject: AuthenticatedSubject, secret: string): string {
  if (!secret || secret.length < 16) {
    throw new Error('AUTH_SESSION_SECRET must be at least 16 characters');
  }
  const payload = encodeBase64Url(JSON.stringify(subject));
  const signingInput = `${TOKEN_HEADER}.${payload}`;
  const sig = crypto.createHmac('sha256', secret).update(signingInput).digest('base64url');
  return `${signingInput}.${sig}`;
}

export function verifySessionToken(
  token: string,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): AuthenticatedSubject | null {
  if (!token || !secret || typeof token !== 'string') {
    return null;
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    return null;
  }

  const [headerPart, payloadPart, sigPart] = parts;
  if (headerPart !== TOKEN_HEADER) {
    return null;
  }

  const signingInput = `${headerPart}.${payloadPart}`;
  const expectedSig = crypto.createHmac('sha256', secret).update(signingInput).digest();
  let actualSig: Buffer;
  try {
    actualSig = Buffer.from(sigPart, 'base64url');
  } catch {
    return null;
  }

  if (actualSig.length !== expectedSig.length) {
    return null;
  }

  if (!crypto.timingSafeEqual(actualSig, expectedSig)) {
    return null;
  }

  try {
    const parsed = JSON.parse(decodeBase64Url(payloadPart)) as Partial<AuthenticatedSubject>;
    if (
      !parsed ||
      typeof parsed.primaryAddress !== 'string' ||
      !isValidAnyStellarAddress(parsed.primaryAddress) ||
      !Array.isArray(parsed.linkedAddresses) ||
      typeof parsed.sessionId !== 'string' ||
      typeof parsed.issuedAt !== 'number' ||
      typeof parsed.expiresAt !== 'number'
    ) {
      return null;
    }

    if (parsed.expiresAt <= nowSeconds) {
      return null;
    }

    return {
      primaryAddress: normalizeStellarAddress(parsed.primaryAddress),
      linkedAddresses: parsed.linkedAddresses.map((addr) => normalizeStellarAddress(String(addr))),
      sessionId: parsed.sessionId,
      issuedAt: parsed.issuedAt,
      expiresAt: parsed.expiresAt,
    };
  } catch {
    return null;
  }
}
