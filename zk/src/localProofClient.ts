/**
 * Page side of the local prover.
 *
 * `LocalProofClient` owns the user-facing guarantees of PACT-148:
 *
 *   - **Consent.** No worker is started without a `LocalProofConsent` produced by
 *     `grantLocalProofConsent` for exactly this threshold and verifier context. A
 *     grant is single-use, so one click cannot authorize repeated proofs.
 *   - **Cancellation.** Aborting the caller's `AbortSignal` asks the worker to stop
 *     and then terminates it outright, because Groth16 proving cannot be interrupted
 *     cooperatively. The promise rejects with `CANCELLED` immediately.
 *   - **Unsupported devices / missing credentials** fail before a worker is spawned,
 *     with `UNSUPPORTED_DEVICE` / `MISSING_CREDENTIALS`.
 *
 * Each job runs in a fresh worker that is terminated when the job settles, so the
 * address and the multi-megabyte proving key do not outlive the proof.
 */

import {
  CONSENT_DISCLOSURE_VERSION,
  LOCAL_PROVER_PROTOCOL,
  LocalProofError,
  assertConsent,
  assertProvingSupport,
  detectProvingSupport,
  type LocalProofConsent,
  type LocalProofResult,
  type LocalProofStage,
  type ProvingSupport,
} from './localProver.ts';
import type { ProverRequestMessage, ProverResponseMessage } from './proverWorker.ts';

/** The subset of `Worker` the client uses, so tests can supply an in-process fake. */
export interface WorkerLike {
  postMessage(message: ProverRequestMessage): void;
  terminate(): void;
  onmessage: ((event: { data: ProverResponseMessage }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

/**
 * Records the user's explicit decision to prove `threshold` for `contextId`.
 *
 * Call this only from a user gesture that followed showing the consent disclosure
 * (see docs/zk-reputation-proofs.md §3.1).
 */
export function grantLocalProofConsent(
  claim: { threshold: number; contextId: bigint | string },
  now: number = Date.now(),
): LocalProofConsent {
  return {
    disclosureVersion: CONSENT_DISCLOSURE_VERSION,
    grantedAt: now,
    threshold: claim.threshold,
    contextId: claim.contextId.toString(),
  };
}

export interface LocalProofClientOptions {
  createWorker: () => WorkerLike;
  /** Public, address-free reputation snapshot URL. */
  snapshotUrl: string | undefined;
  /** Versioned artifact manifest URL. */
  manifestUrl: string | undefined;
  /** Feature-detection override; defaults to the real global environment. */
  detectSupport?: () => ProvingSupport;
  now?: () => number;
}

export interface LocalProofRequest {
  /** Connected wallet address; `null`/`undefined` fails with `MISSING_CREDENTIALS`. */
  address: string | null | undefined;
  threshold: number;
  contextId: bigint | string;
  consent: LocalProofConsent | null | undefined;
  signal?: AbortSignal;
  onProgress?: (stage: LocalProofStage) => void;
}

/** Default detection: everything the worker needs, plus `Worker` itself on the page. */
export function detectPageProvingSupport(
  env: Record<string, unknown> = globalThis as never,
): ProvingSupport {
  const support = detectProvingSupport(env);
  if (typeof env.Worker !== 'function') {
    return { supported: false, missing: [...support.missing, 'Worker'] };
  }
  return support;
}

export class LocalProofClient {
  private readonly options: LocalProofClientOptions;
  private readonly usedConsents = new WeakSet<LocalProofConsent>();
  private jobCounter = 0;

  constructor(options: LocalProofClientOptions) {
    this.options = options;
  }

  prove(request: LocalProofRequest): Promise<LocalProofResult> {
    const now = this.options.now ?? Date.now;
    const contextId = request.contextId.toString();
    try {
      if (request.signal?.aborted) {
        throw new LocalProofError('CANCELLED', 'Local proof generation was cancelled');
      }
      assertConsent(request.consent, { threshold: request.threshold, contextId }, now());
      if (this.usedConsents.has(request.consent!)) {
        throw new LocalProofError(
          'CONSENT_REQUIRED',
          'This consent grant was already used; ask the user again',
        );
      }
      assertProvingSupport((this.options.detectSupport ?? detectPageProvingSupport)());
      if (!request.address) {
        throw new LocalProofError(
          'MISSING_CREDENTIALS',
          'Connect a Stellar wallet before generating a reputation proof',
        );
      }
      if (!this.options.snapshotUrl || !this.options.manifestUrl) {
        throw new LocalProofError(
          'ARTIFACT_UNAVAILABLE',
          'Local proving is not configured: snapshot or artifact manifest URL is missing',
        );
      }
    } catch (error) {
      return Promise.reject(error);
    }

    const consent = request.consent!;
    this.usedConsents.add(consent);

    let worker: WorkerLike;
    try {
      worker = this.options.createWorker();
    } catch {
      return Promise.reject(
        new LocalProofError('UNSUPPORTED_DEVICE', 'This browser could not start the prover worker'),
      );
    }

    const id = `local-proof-${++this.jobCounter}`;

    return new Promise<LocalProofResult>((resolve, reject) => {
      let settled = false;
      const finish = (outcome: () => void) => {
        if (settled) return;
        settled = true;
        request.signal?.removeEventListener('abort', onAbort);
        worker.onmessage = null;
        worker.onerror = null;
        worker.terminate();
        outcome();
      };

      const onAbort = () => {
        try {
          worker.postMessage({ type: 'cancel', id });
        } catch {
          // The worker is terminated next either way.
        }
        finish(() =>
          reject(new LocalProofError('CANCELLED', 'Local proof generation was cancelled')),
        );
      };
      request.signal?.addEventListener('abort', onAbort, { once: true });

      worker.onmessage = ({ data }) => {
        if (!data || data.id !== id) return;
        if (data.type === 'progress') {
          request.onProgress?.(data.stage);
        } else if (data.type === 'result') {
          finish(() => resolve(data.result));
        } else if (data.type === 'error') {
          finish(() => reject(new LocalProofError(data.code, data.message)));
        }
      };
      worker.onerror = () => {
        finish(() =>
          reject(
            new LocalProofError(
              'WORKER_FAILED',
              'The prover worker crashed (often out of memory on this device)',
            ),
          ),
        );
      };

      worker.postMessage({
        type: 'prove',
        id,
        job: {
          protocol: LOCAL_PROVER_PROTOCOL,
          consent,
          address: request.address!,
          threshold: request.threshold,
          contextId,
          snapshotUrl: this.options.snapshotUrl!,
          manifestUrl: this.options.manifestUrl!,
        },
      });
    });
  }
}
