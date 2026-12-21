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
    // Wallets use SEP-53 message signatures. Retain raw Ed25519 verification
    // for existing clients that signed the original challenge bytes.
    return (
      keypair.verifyMessage(message, signatureBytes) ||
      keypair.verify(Buffer.from(message, 'utf8'), signatureBytes)
    );
  } catch {
    return false;
  }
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
