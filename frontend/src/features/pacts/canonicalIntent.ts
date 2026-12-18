/**
 * Canonical intent construction, payout preview derivation, and deterministic
 * SHA-256 hashing for the Approval & Payment-Release Journey (#503).
 *
 * Security & Performance:
 * - Uses `bigint` arithmetic for all monetary calculations (zero floating-point drift).
 * - O(1) time and space for payout preview, warning derivation, and fixed-field canonical hashing.
 * - Never includes private terms plaintext or signing material.
 */
import type {
  ApprovalPactView,
  AssetRef,
  CanonicalReleaseIntent,
  ApprovalDeliveryRevision,
  PactSnapshot,
  PayoutPreview,
  PayoutWarning,
} from './types';

/** Canonical asset identifier matching `@pactum/settlement` `assetKey`. */
export function formatAssetKey(asset: AssetRef): string {
  if (asset.issuer === null || asset.issuer === '') {
    return asset.code === 'XLM' ? 'native' : asset.code;
  }
  return `${asset.code}:${asset.issuer}`;
}

/**
 * Formats a `bigint` base-unit amount into a human-readable decimal string
 * without floating-point precision loss. O(d) in digit count.
 */
export function formatTokenAmount(amount: bigint, decimals: number): string {
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  if (decimals <= 0) {
    return `${negative ? '-' : ''}${abs.toString()}`;
  }
  const factor = 10n ** BigInt(decimals);
  const whole = abs / factor;
  const frac = (abs % factor).toString().padStart(decimals, '0').replace(/0+$/, '');
  const prefix = negative ? '-' : '';
  return frac.length > 0 ? `${prefix}${whole.toString()}.${frac}` : `${prefix}${whole.toString()}`;
}

/**
 * Derives the exact payout preview and explicit user-facing warnings from a pact snapshot.
 * Runs in O(1) time and O(1) space.
 */
export function derivePayoutPreview(
  view: ApprovalPactView,
  nowSeconds: number,
): PayoutPreview {
  const { pact, approvalState } = view;
  const grossAmount = pact.amount;
  const feeAmount = pact.feeAmount;
  const netSellerPayout = grossAmount > feeAmount ? grossAmount - feeAmount : 0n;

  const warnings: PayoutWarning[] = [
    {
      code: 'IRREVERSIBLE_RELEASE',
      severity: 'critical',
      message:
        'Approving this revision permanently releases escrowed funds to the seller. This action cannot be reversed.',
    },
  ];

  if (approvalState.status === 'approval_stale') {
    warnings.push({
      code: 'STALE_APPROVAL_REPLACED',
      severity: 'warning',
      message:
        'A previous approval was invalidated because the seller submitted a newer revision. Review this revision carefully.',
    });
  }

  if (pact.asset.issuer !== null && pact.asset.issuer !== '') {
    warnings.push({
      code: 'NON_NATIVE_ASSET',
      severity: 'info',
      message: `Payout settles in ${pact.asset.code} (issuer ${pact.asset.issuer.slice(0, 8)}…${pact.asset.issuer.slice(-4)}).`,
    });
  }

  if (pact.network !== 'mainnet') {
    warnings.push({
      code: 'TESTNET_ENVIRONMENT',
      severity: 'info',
      message: `Connected to ${pact.network}. No mainnet funds will move.`,
    });
  }

  if (nowSeconds > pact.dueAt) {
    warnings.push({
      code: 'DEADLINE_PASSED',
      severity: 'warning',
      message: 'The canonical delivery deadline has passed. You may still approve or escalate under the accepted policy.',
    });
  }

  // Flag if fee exceeds 10% of gross amount
  if (grossAmount > 0n && feeAmount * 10n > grossAmount) {
    warnings.push({
      code: 'HIGH_FEE_RATIO',
      severity: 'warning',
      message: 'Protocol and network fees exceed 10% of the gross escrow amount.',
    });
  }

  return {
    asset: pact.asset,
    decimals: pact.decimals,
    grossAmount,
    feeAmount,
    netSellerPayout,
    escrowAddress: pact.escrowAddress,
    recipientAddress: pact.seller,
    warnings,
  };
}

/**
 * Deterministic key-sorted canonical JSON serialization for flat/nested primitives.
 */
export function canonicalSerialize(value: Record<string, unknown>): string {
  const keys = Object.keys(value).sort();
  const pairs = keys.map((k) => `${JSON.stringify(k)}:${JSON.stringify(value[k])}`);
  return `{${pairs.join(',')}}`;
}

/**
 * Computes SHA-256 hex digest using Web Crypto (`crypto.subtle`) when available,
 * with a deterministic pure-JS fallback for environments without `subtle`.
 */
export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle) {
    const hashBuffer = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return sha256FallbackHex(bytes);
}

/**
 * Builds a deterministic idempotency key scoped to (pactId, revision, contentDigest, buyer).
 * Retries for the same revision reuse this exact key, guaranteeing replay safety.
 */
export async function buildIdempotencyKey(
  pact: PactSnapshot,
  revision: ApprovalDeliveryRevision,
): Promise<string> {
  const material = `pactum:release:v1:${pact.network}:${pact.pactId}:${revision.revision}:${revision.contentDigest}:${pact.buyer}`;
  const digest = await sha256Hex(material);
  return `rel_${digest.slice(0, 32)}`;
}

/**
 * Builds the canonical, tamper-evident release intent bound to a specific revision
 * and exact payout figures.
 */
export async function buildCanonicalReleaseIntent(
  pact: PactSnapshot,
  revision: ApprovalDeliveryRevision,
  preview: PayoutPreview,
): Promise<CanonicalReleaseIntent> {
  const idempotencyKey = await buildIdempotencyKey(pact, revision);
  const assetKey = formatAssetKey(pact.asset);

  const unsignedPayload = {
    version: 1 as const,
    action: 'APPROVE_AND_RELEASE_PAYOUT' as const,
    pactId: pact.pactId,
    network: pact.network,
    escrowAddress: pact.escrowAddress,
    buyer: pact.buyer,
    seller: pact.seller,
    revision: revision.revision,
    contentDigest: revision.contentDigest,
    evidenceDigest: revision.evidenceDigest,
    assetKey,
    grossAmount: preview.grossAmount.toString(),
    feeAmount: preview.feeAmount.toString(),
    netSellerPayout: preview.netSellerPayout.toString(),
    idempotencyKey,
  };

  const intentDigest = await sha256Hex(canonicalSerialize(unsignedPayload));

  return {
    ...unsignedPayload,
    intentDigest,
  };
}

/**
 * Minimal, dependency-free SHA-256 implementation (FIPS 180-4) used only when
 * `crypto.subtle` is unavailable (e.g. non-secure HTTP contexts).
 */
function sha256FallbackHex(message: Uint8Array): string {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);

  const bitLen = message.length * 8;
  const paddedLen = Math.ceil((message.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(message);
  padded[message.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}
