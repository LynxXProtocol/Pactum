import { publicEnv } from './publicEnv';
/**
 * Browser-local Trust Score threshold proofs (PACT-148).
 *
 * Unlike `fetchVerifiedReputation` (verifiedReputation.ts), which asks the backend for a
 * state proof *about* a public address, this generates a zero-knowledge proof *by* the
 * connected account. The address is a private witness here: it goes to a dedicated
 * worker and nowhere else. The backend only ever serves the address-free snapshot and
 * static artifacts.
 *
 * Callers must show `LOCAL_PROOF_CONSENT_DISCLOSURE`, then call `grantLocalProofConsent`
 * from the user's confirming click, and pass an `AbortSignal` wired to a cancel control.
 *
 * Configuration (both required; local proving fails with `ARTIFACT_UNAVAILABLE` without them):
 *   NEXT_PUBLIC_ZK_SNAPSHOT_URL           public snapshot, e.g. /api/zk/snapshot
 *   NEXT_PUBLIC_ZK_ARTIFACT_MANIFEST_URL  artifact-manifest.json from `npm run build:circuit` in zk/
 */
import {
  CONSENT_DISCLOSURE_VERSION,
  LocalProofClient,
  grantLocalProofConsent,
  isLocalProofError,
  type LocalProofErrorCode,
  type LocalProofResult,
  type LocalProofStage,
  type WorkerLike,
} from '@pactum/zk-reputation';

export {
  CONSENT_DISCLOSURE_VERSION,
  grantLocalProofConsent,
  isLocalProofError,
  type LocalProofErrorCode,
  type LocalProofResult,
  type LocalProofStage,
};

/** Text the user must see before consenting. Versioned by `CONSENT_DISCLOSURE_VERSION`. */
export const LOCAL_PROOF_CONSENT_DISCLOSURE =
  'Pactum will generate a zero-knowledge proof on this device that your Trust Score ' +
  'exceeds the requested threshold. Your address and score stay in this browser: only ' +
  'the public reputation snapshot and proving files are downloaded, and nothing about ' +
  'your account is uploaded. Proving can take a while and use significant memory; you ' +
  'can cancel at any time.';

/** User-facing guidance for each failure code. Contains no account data. */
export const LOCAL_PROOF_ERROR_GUIDANCE: Record<LocalProofErrorCode, string> = {
  CONSENT_REQUIRED: 'Confirm that you want to generate a proof on this device.',
  UNSUPPORTED_DEVICE:
    'This browser cannot generate proofs locally. Try an up-to-date desktop browser.',
  MISSING_CREDENTIALS: 'Connect a wallet that appears in the current reputation snapshot.',
  UNSUPPORTED_PROTOCOL: 'Reload the page to update the prover.',
  UNSUPPORTED_ARTIFACT_VERSION:
    'The proving files are a version this app does not support. Reload the page.',
  ARTIFACT_UNAVAILABLE:
    'Proving files could not be downloaded. Check your connection and try again.',
  ARTIFACT_INTEGRITY: 'Proving files failed an integrity check and were not used.',
  SNAPSHOT_INVALID: 'The reputation snapshot could not be verified. Try again later.',
  THRESHOLD_NOT_MET: 'Your Trust Score does not exceed this threshold, so no proof can be made.',
  NETWORK_POLICY_VIOLATION: 'The prover blocked a request that could have exposed private data.',
  CANCELLED: 'Proof generation was cancelled.',
  PROVER_FAILED: 'Proof generation failed. Try again.',
  WORKER_FAILED: 'The prover stopped unexpectedly, often from low memory on this device.',
};

function absoluteUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const base = typeof window !== 'undefined' ? window.location.href : undefined;
  try {
    return new URL(value, base).toString();
  } catch {
    return undefined;
  }
}

function createProverWorker(): WorkerLike {
  return new Worker(new URL('../workers/zkProver.worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as WorkerLike;
}

let client: LocalProofClient | null = null;

export function getLocalProofClient(): LocalProofClient {
  client ??= new LocalProofClient({
    createWorker: createProverWorker,
    snapshotUrl: absoluteUrl(publicEnv.NEXT_PUBLIC_ZK_SNAPSHOT_URL),
    manifestUrl: absoluteUrl(publicEnv.NEXT_PUBLIC_ZK_ARTIFACT_MANIFEST_URL),
  });
  return client;
}

export interface LocalTrustProofRequest {
  /** Connected wallet address, or null when none is connected. */
  address: string | null | undefined;
  threshold: number;
  contextId: bigint | string;
  consent: ReturnType<typeof grantLocalProofConsent> | null | undefined;
  signal?: AbortSignal;
  onProgress?: (stage: LocalProofStage) => void;
}

/** Generates a threshold proof in a worker. Rejects with a `LocalProofError`. */
export function proveTrustThresholdLocally(
  request: LocalTrustProofRequest,
): Promise<LocalProofResult> {
  return getLocalProofClient().prove(request);
}
